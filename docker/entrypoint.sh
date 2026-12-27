#!/bin/sh
set -e

echo "Running migrations..."
bun run scripts/migrate.ts

echo "Starting application..."
exec "$@"
