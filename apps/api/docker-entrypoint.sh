#!/bin/sh
# Container start: apply migrations, seed demo data if the database is empty, then run the api.
# Migration and seed take an advisory lock, so several replicas starting together are safe.
set -eu

node dist/db/migrate.js up
node dist/db/seed.js
exec node dist/main.js
