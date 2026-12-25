#!/bin/bash
# Prints a link for setting the owner's password, and creates the owner's admin
# account first if there is none yet. The link works for a week, but only the
# first few times it is opened. Run this again for a new one.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

setting() { sed -n "s/^$1=//p" .env; }
email=$(setting ADMIN_EMAIL)

output=$(docker compose exec -T overleaf bash -ec '
  source /etc/container_environment.sh
  source /etc/overleaf/env.sh
  cd /overleaf/services/web
  node modules/server-ce-scripts/scripts/create-user.mjs --admin --email="$1"
' _ "$email")
token=$(sed -n 's/.*[?&]token=\([0-9a-f]*\).*/\1/p' <<<"$output")
if [[ -z $token ]]; then
  echo "$output" >&2
  exit 1
fi

# Overleaf itself prints an "activate" link, but that stops working once the
# account has signed in, for example with Google. The password reset page takes
# the same token and has no such limit.
echo "https://$(setting DOMAIN)/user/password/set?passwordResetToken=$token&email=${email//+/%2B}"
