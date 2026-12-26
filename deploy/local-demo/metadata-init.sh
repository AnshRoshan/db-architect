#!/bin/sh
set -eu
# The official Postgres entrypoint invokes this only on empty PGDATA. The
# application role can own/boot its metadata schema but is not a superuser.
# psql reads the password through its environment; do not echo it or use
# shell interpolation inside SQL. Both passwords were generated independently.
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=ON_ERROR_STOP=1 <<'SQL'
\getenv app_password DEMO_DB_APP_PASSWORD
CREATE ROLE dbarchitect LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'app_password';
ALTER DATABASE db_architect OWNER TO dbarchitect;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
SQL
