#!/bin/bash
# Installs the site with setup.sh, then checks it from the outside: both ways of
# signing in, who is kept out, compiling a PDF, the editor connection, backups.
# Usage: sudo deploy/ci/smoke-test.sh IMAGE
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

export COMPOSE_FILE=docker-compose.yml:ci/docker-compose.ci.yml
owner=owner@example.com
password=correct-horse-battery-9
base=https://localhost
work=$(mktemp -d)

[[ ! -e .env ]] || { echo "refusing to overwrite deploy/.env" >&2; exit 1; }
cat >.env <<EOF
DOMAIN=localhost
ADMIN_EMAIL=$owner
DATA_DIR=$work/data
SOURCE_URL=https://github.com/example/overleaf
OVERLEAF_IMAGE=$1
GOOGLE_OAUTH_CLIENT_ID=smoke-test
GOOGLE_OAUTH_CLIENT_SECRET=smoke-test-secret
GOOGLE_LOGIN_ALLOWED_EMAILS=$owner,friend@example.com
SESSION_SECRET=smoke-test-session-secret
INVITE_TOKEN_SECRET=smoke-test-invite-secret
EOF

step() { echo "--- $*"; }
fail() {
  echo "FAILED: $*" >&2
  echo "Using ports 80 and 443:" >&2
  ss -Htulnp '( sport = :80 or sport = :443 )' >&2 || true
  docker compose exec -T overleaf tail -n 60 /var/log/overleaf/web.log >&2 || true
  exit 1
}
trap 'fail "line $LINENO: $BASH_COMMAND"' ERR
jar=$work/cookies
browse() { curl -sS -k -b "$jar" -c "$jar" -m 200 "$@"; }
new_browser() { rm -f "$jar"; }
final_url() { browse -L -o "$work/last-page.html" -w '%{url_effective}' "$1"; }
csrf_token() { browse "$base$1" | grep -oP 'name="ol-csrfToken" content="\K[^"]+'; }
google_login() { # google_login EMAIL -> prints the URL where the browser ends up
  curl -sS "http://localhost:9000/account?email=$1"
  final_url "$base/auth/google"
}

step "setup.sh installs the site"
./setup.sh | tee "$work/setup.log"
for _ in {1..30}; do
  if browse -f -o /dev/null $base/login; then break; fi
  sleep 2
done

step "visitors get the login page, with both options"
[[ $(final_url $base/project) == $base/login* ]] || fail "projects page is public"
browse $base/login >"$work/login.html"
grep -q 'href="/auth/google"' "$work/login.html" || fail "no Google button"
grep -q 'name="loginForm"' "$work/login.html" || fail "no password form"

step "visitors cannot create an admin account"
[[ $(browse -o /dev/null -w '%{http_code}' $base/launchpad) == 404 ]] || fail "launchpad is public"

step "a Google account that is not on the list is kept out"
[[ $(google_login stranger@example.com) == "$base/login" ]] || fail "stranger was not sent to the login page"
grep -q 'not allowed to use this site' "$work/last-page.html" || fail "no message for stranger"
[[ $(final_url $base/project) == $base/login* ]] || fail "stranger got in"

step "allowed Google accounts can sign in"
new_browser
[[ $(google_login friend@example.com) == "$base/project" ]] || fail "friend could not sign in"
new_browser
[[ $(google_login $owner) == "$base/project" ]] || fail "owner could not sign in"
[[ $(browse -o /dev/null -w '%{http_code}' $base/admin/register) == 200 ]] || fail "owner is not an admin"

step "a project compiles to a PDF"
token=$(csrf_token /project)
post() { browse -f -X POST -H "X-Csrf-Token: $token" -H 'Content-Type: application/json' -H 'Accept: application/json' -d "$2" "$base$1"; }
project=$(post /project/new '{"projectName":"Smoke test","template":"example"}' | jq -er .project_id)
post "/project/$project/compile" '{}' >"$work/compile.json"
jq -e '.status == "success"' "$work/compile.json" >/dev/null || fail "compile: $(cat "$work/compile.json")"
browse -f "$base$(jq -er '.outputFiles[] | select(.path == "output.pdf") | .url' "$work/compile.json")" >"$work/output.pdf"
[[ $(head -c 5 "$work/output.pdf") == %PDF- ]] || fail "output is not a PDF"

step "the editor can connect"
[[ $(browse -f "$base/socket.io/1/?projectId=$project") == *websocket* ]] || fail "no websocket transport"

step "common LaTeX packages are installed"
docker compose exec -T overleaf kpsewhich siunitx.sty biblatex.sty IEEEtran.cls tikz.sty minted.sty beamer.cls

step "the owner can set a password and sign in with it"
# The owner has signed in with Google by now, which must not break the link.
new_browser
final_url "$(grep -oP 'https://\S+passwordResetToken=\S+' "$work/setup.log")" >/dev/null
grep -q 'name="passwordResetForm"' "$work/last-page.html" || fail "the password link does not work"
token=$(grep -oP 'name="ol-csrfToken" content="\K[^"]+' "$work/last-page.html")
reset_token=$(grep -oP 'name="passwordResetToken"[^>]*value="\K[^"]+' "$work/last-page.html")
post /user/password/set "{\"passwordResetToken\":\"$reset_token\",\"email\":\"$owner\",\"password\":\"$password\"}" >/dev/null
new_browser
token=$(csrf_token /login)
[[ $(post /login "{\"email\":\"$owner\",\"password\":\"$password\"}" | jq -r .redir) == /project ]] || fail "password login"
new_browser
token=$(csrf_token /login)
if post /login "{\"email\":\"$owner\",\"password\":\"wrong\"}" 2>/dev/null; then fail "wrong password accepted"; fi
[[ $(./password-link.sh) == "$base/user/password/set?passwordResetToken="* ]] || fail "no new password link"

step "a backup can be restored"
./backup.sh
docker compose up -d --wait --wait-timeout 300 overleaf
new_browser
google_login $owner >/dev/null
token=$(csrf_token /project)
later=$(post /project/new '{"projectName":"Made after the backup"}' | jq -er .project_id)
./restore.sh "$work"/data/backups/*
new_browser
google_login $owner >/dev/null
status() { browse -o /dev/null -w '%{http_code}' "$base/project/$1"; }
[[ $(status "$project") == 200 ]] || fail "project is missing after restore"
[[ $(status "$later") != 200 ]] || fail "restore did not replace the data"

step "memory in use"
docker stats --no-stream --format '{{.Name}}: {{.MemUsage}}'

echo "All checks passed"
