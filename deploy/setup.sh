#!/bin/bash
# Installs or updates this Overleaf server. Run as root on Ubuntu or Debian.
# Safe to run again: existing settings and data are kept.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

[[ $EUID -eq 0 ]] || fail "run this script with sudo"
case $(uname -m) in
  x86_64) grep -qw avx /proc/cpuinfo || fail "MongoDB needs a CPU with AVX support" ;;
  aarch64) grep -qw atomics /proc/cpuinfo || fail "MongoDB needs an ARMv8.2 CPU" ;;
  *) fail "this only runs on 64-bit x86 and ARM servers" ;;
esac

if ! docker compose version >/dev/null 2>&1; then
  echo "Installing Docker..."
  apt-get update -q
  apt-get install -yq ca-certificates curl
  curl -fsSL https://get.docker.com | sh
fi

if [[ ! -f .env ]]; then
  repo=$(git remote get-url origin | sed -E 's#^(https://|git@)github\.com[:/]##; s#\.git$##')

  read -rp "Domain of this site, e.g. tex.example.com: " domain
  [[ $domain =~ ^[A-Za-z0-9.-]+\.[A-Za-z]+$ ]] || fail "'$domain' is not a domain name"
  read -rp "Your Google email address: " email
  [[ $email == *@*.* ]] || fail "'$email' is not an email address"
  echo
  echo "Google OAuth client. Its redirect URI must be exactly:"
  echo "  https://$domain/auth/google/callback"
  read -rp "Client ID: " client_id
  read -rsp "Client secret (not shown): " client_secret
  echo

  (
    umask 077
    cat >.env.new <<EOF
DOMAIN=$domain
APP_NAME=Overleaf
ADMIN_EMAIL=$email
DATA_DIR=/srv/overleaf
SOURCE_URL=https://github.com/$repo
OVERLEAF_IMAGE=ghcr.io/${repo,,}:latest

GOOGLE_OAUTH_CLIENT_ID=$client_id
GOOGLE_OAUTH_CLIENT_SECRET=$client_secret
# Comma-separated. Only these Google accounts can sign in.
GOOGLE_LOGIN_ALLOWED_EMAILS=$email

# Keep these two unchanged for the lifetime of the server.
SESSION_SECRET=$(openssl rand -hex 32)
INVITE_TOKEN_SECRET=$(openssl rand -hex 32)
EOF
  )
  mv .env.new .env
fi

setting() { sed -n "s/^$1=//p" .env; }
data_dir=$(setting DATA_DIR)
mkdir -p "$data_dir"

echo "Downloading images (several GB the first time)..."
docker compose pull --quiet || fail "could not download the images.
If $(setting OVERLEAF_IMAGE) was denied: open your GitHub profile > Packages > the
package > Package settings, and change its visibility to public."

echo "Starting Overleaf..."
docker compose up -d --wait --wait-timeout 600 overleaf

# The first visitor of a site without an admin could claim it, so this comes
# before the site is reachable from outside.
if [[ ! -f $data_dir/.admin-created ]]; then
  docker compose exec -T overleaf bash -ec '
    source /etc/container_environment.sh
    source /etc/overleaf/env.sh
    cd /overleaf/services/web
    node modules/server-ce-scripts/scripts/create-user.mjs --admin --email="$1"
  ' _ "$(setting ADMIN_EMAIL)" | grep -A5 "Successfully created" ||
    fail "could not create the admin account"
  touch "$data_dir/.admin-created"
fi

docker compose up -d
docker image prune -f >/dev/null

cat >/etc/cron.d/overleaf-backup <<EOF
30 3 * * * root $PWD/backup.sh >/var/log/overleaf-backup.log 2>&1
EOF

echo
echo "Ready: https://$(setting DOMAIN)"
