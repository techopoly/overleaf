#!/bin/bash
# Writes a backup to $DATA_DIR/backups and keeps the last 7. Overleaf stores a
# project across mongo, redis and files, so it is stopped briefly to get a copy
# in which these agree. setup.sh schedules this every night.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

data_dir=$(sed -n 's/^DATA_DIR=//p' .env)
target=$data_dir/backups/$(date +%Y-%m-%d_%H%M%S)
mkdir -p "$data_dir/backups"
chmod 700 "$data_dir/backups"

trap 'rm -rf "$target.partial"; docker compose start overleaf' EXIT
docker compose stop overleaf

mkdir "$target.partial"
docker compose exec -T mongo mongodump --quiet --db=sharelatex --archive --gzip >"$target.partial/mongo.gz"
docker compose exec -T redis redis-cli save
tar -C "$data_dir" -czf "$target.partial/files.tar.gz" \
  --exclude=overleaf/data/compiles --exclude=overleaf/data/output \
  --exclude=overleaf/data/cache --exclude=overleaf/tmp \
  overleaf redis
cp .env "$target.partial/env"
mv "$target.partial" "$target"

find "$data_dir/backups" -mindepth 1 -maxdepth 1 -type d -name '20*' | sort | head -n -7 | xargs -r rm -r
echo "Backup written to $target"
