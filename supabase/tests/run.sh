#!/usr/bin/env bash
# Runs the Supabase migration and security tests against a local PostgreSQL.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
DB=aurum_sql_test
PSQL="psql -v ON_ERROR_STOP=1 -q"
su postgres -c "dropdb --if-exists $DB && createdb $DB"
su postgres -c "$PSQL -d $DB -f $DIR/00_supabase_shim.sql"
su postgres -c "$PSQL -d $DB -f $DIR/../migrations/0001_aurum_sync.sql"
su postgres -c "$PSQL -d $DB -f $DIR/../migrations/0001_aurum_sync.sql" # idempotent re-run
su postgres -c "$PSQL -d $DB -f $DIR/10_sync_tests.sql"
su postgres -c "$PSQL -d $DB -f $DIR/../migrations/0002_revision_1_1.sql"
su postgres -c "$PSQL -d $DB -f $DIR/../migrations/0002_revision_1_1.sql" # idempotent re-run
su postgres -c "$PSQL -d $DB -f $DIR/20_revision_1_1_tests.sql"
