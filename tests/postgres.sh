#!/usr/bin/env bash
set -euo pipefail

# Never connects to a configured project or existing database.
test_root=$(mktemp -d "${TMPDIR:-/tmp}/intentos-postgres.XXXXXX")
test_port=55497
initdb --no-locale -E UTF8 -A trust -U postgres -D "$test_root/data" >/dev/null
pg_ctl -D "$test_root/data" -l "$test_root/postgres.log" -o "-k $test_root -h '' -p $test_port" -w start >/dev/null
trap 'pg_ctl -D "$test_root/data" -m fast -w stop >/dev/null' EXIT

psql -X -h "$test_root" -p "$test_port" -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -f tests/postgres-bootstrap.sql \
  -f supabase/migrations/202612070001_workspace.sql \
  -f supabase/migrations/202612070002_execution.sql \
  -f supabase/migrations/202612070003_approval_cancellation.sql \
  -f supabase/seed.synthetic.sql \
  -f tests/postgres-workflows.sql \
  -f tests/demo-legacy-fixtures.sql \
  -f supabase/migrations/202612080004_demo_workspaces.sql \
  -f tests/demo-workspaces.sql \
  -f supabase/migrations/202612080005_demo_access_requests.sql \
  -f tests/demo-access-requests.sql
