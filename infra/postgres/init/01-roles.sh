#!/bin/sh
# Runs once, as superuser, when the database is created. See ADR-0009.
set -eu
psql -v ON_ERROR_STOP=1 -U postgres \
  -v owner="$APP_OWNER_PASSWORD" -v api="$APP_API_PASSWORD" \
  -v repl="$POWERSYNC_REPL_PASSWORD" -v storage="$POWERSYNC_STORAGE_PASSWORD" <<'SQL'
CREATE ROLE app_owner LOGIN PASSWORD :'owner' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE app_api LOGIN PASSWORD :'api' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE powersync_repl LOGIN PASSWORD :'repl' NOSUPERUSER REPLICATION BYPASSRLS;
CREATE ROLE powersync_storage LOGIN PASSWORD :'storage' NOSUPERUSER;
CREATE DATABASE aqsati OWNER app_owner;
CREATE DATABASE powersync_storage OWNER powersync_storage;
REVOKE ALL ON DATABASE aqsati, powersync_storage FROM PUBLIC;
GRANT CONNECT ON DATABASE aqsati TO app_api, powersync_repl;
SQL
