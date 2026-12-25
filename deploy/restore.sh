#!/bin/bash
# Replaces everything on this server with a backup made by backup.sh:
#   sudo ./restore.sh /srv/overleaf/backups/2026-01-31_033000
# On a new server, first copy the "env" file of the backup to deploy/.env and
# run setup.sh, then run this script.
set -euo pipefail
backup=$(realpath "${1:?usage: restore.sh BACKUP_DIRECTORY}")
[[ -f $backup/mongo.gz && -f $backup/files.tar.gz ]] || {
  echo "ERROR: $backup is not a backup" >&2
  exit 1
}
cd "$(dirname "${BASH_SOURCE[0]}")"
data_dir=$(sed -n 's/^DATA_DIR=//p' .env)

docker compose stop overleaf redis

replaced=$data_dir/replaced-$(date +%Y-%m-%d_%H%M%S)
mkdir "$replaced"
mv "$data_dir/overleaf" "$data_dir/redis" "$replaced"
tar -C "$data_dir" -xzf "$backup/files.tar.gz"
docker compose exec -T mongo mongorestore --quiet --drop --archive --gzip <"$backup/mongo.gz"

docker compose up -d --wait --wait-timeout 600 overleaf
echo "Restored $backup"
echo "The files that were replaced are in $replaced; delete them once all is well."
