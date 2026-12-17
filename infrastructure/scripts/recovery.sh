#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
: "${BACKUP_KEY_FILE:?provide a passphrase file outside Git}"
tmp=$(mktemp -d)
project=botly-restore-$(openssl rand -hex 12)
dc(){ docker compose "$@"; }
cleanup(){ rm -rf "$tmp"; }
trap cleanup EXIT
crypt(){ gpg --batch --pinentry-mode loopback --passphrase-file "$BACKUP_KEY_FILE" "$@"; }
snapshot(){ dc run --rm --no-deps -T api node --input-type=module -e "$(cat infrastructure/scripts/snapshot.mjs)" "$1"; }
case "$1" in
backup)
 : "${BACKUP_DIR:?mount independent storage}"
 snapshot manifest > "$tmp/counts"
 dc exec -T mongo sh -ec 'mongodump --username botly --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin -d botly --archive --gzip' > "$tmp/mongo"
 snapshot save > "$tmp/vectors"
 dc run --rm --no-deps -T api tar -C /app/.data/ingestion -cf - . > "$tmp/ingestion.tar"
 dc exec -T queue sh -ec 'redis-cli --rdb /tmp/jobs.rdb >&2; cat /tmp/jobs.rdb' > "$tmp/jobs"
 (date -u; git rev-parse HEAD; dc config --images) > "$tmp/version"
 (cd "$tmp"; sha256sum mongo vectors jobs version counts ingestion.tar > SHA256SUMS)
 dest="$BACKUP_DIR/botly-$(date -u +%F).gpg"
 tar -C "$tmp" -cf - . | crypt --symmetric --cipher-algo AES256 > "$dest.part"
 mv "$dest.part" "$dest"
 find "$BACKUP_DIR" -maxdepth 1 -type f -name 'botly-????-??-??.gpg' -mtime +6 -delete
 ;;
verify|restore)
 crypt --decrypt "$2" > "$tmp/pack"
 tar -C "$tmp" -xf "$tmp/pack"
 (cd "$tmp"; sha256sum -c SHA256SUMS)
 if [[ $1 == verify ]]; then exit 0; fi
 dc(){ docker compose -f compose.yaml -p "$project" "$@"; }
 trap 'dc down -v; cleanup' EXIT
 dc up -d --wait --wait-timeout 30 mongo qdrant
 dc exec -T mongo sh -ec 'mongorestore --username botly --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --archive --gzip' < "$tmp/mongo"
 snapshot load < "$tmp/vectors"
 if [[ -f "$tmp/ingestion.tar" ]]; then
   dc run --rm --no-deps -T api tar -C /app/.data/ingestion -xf - < "$tmp/ingestion.tar"
   dc run --rm --no-deps -T api tar --compare -C /app/.data/ingestion -f - < "$tmp/ingestion.tar"
 fi
 dc run --rm -T --no-deps queue sh -ec 'cat > /data/dump.rdb; redis-server --daemonize yes --dir /data --port 6381 --requirepass "$REDISCLI_AUTH"; redis-cli -p 6381 config set appendonly yes; until redis-cli -p 6381 info persistence | grep -q aof_rewrite_in_progress:0; do sleep 1; done; redis-cli -p 6381 shutdown nosave' < "$tmp/jobs"
 dc up -d --wait --wait-timeout 30 queue
 snapshot manifest > "$tmp/after"
 if ! grep -q '"queueIds"' "$tmp/counts"; then
   node -e 'const fs=require("node:fs");const p=process.argv[1];const data=JSON.parse(fs.readFileSync(p));delete data.queueIds;fs.writeFileSync(p,JSON.stringify(data)+"\n")' "$tmp/after"
 fi
 if ! cmp -s "$tmp/counts" "$tmp/after"; then echo "Restored manifest differs from backup" >&2; exit 1; fi
 echo 'Verified isolated recovery'
 ;;
*) exit 2;;
esac
