#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
umask 077
set -C
{
 for key in MONGO_PASSWORD CACHE_PASSWORD QUEUE_PASSWORD QDRANT_API_KEY JWT_SECRET OPERATOR_TOKEN GRAFANA_PASSWORD; do
   value=$(openssl rand -hex 32)
   printf '%s=%s\n' "$key" "$value"
 done
 echo CORS_ORIGIN=http://localhost:3000
} > .env
