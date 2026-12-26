#!/bin/sh
psql -v ON_ERROR_STOP=1 -v grafana_pw="$GRAFANA_DB_PASSWORD" \
     -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
CREATE TABLE events (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ts           timestamptz NOT NULL,
    eventid      text NOT NULL,
    session      text,
    src_ip       inet,
    username     text,
    password     text,
    input        text,
    url          text,
    shasum       text,
    country_code text,
    country      text,
    city         text,
    lat          double precision,
    lon          double precision,
    raw          jsonb NOT NULL
);
CREATE INDEX events_ts ON events (ts);
CREATE INDEX events_eventid_ts ON events (eventid, ts);
CREATE INDEX events_src_ip ON events (src_ip);
CREATE INDEX events_session ON events (session);

CREATE TABLE log_positions (
    inode    bigint PRIMARY KEY,
    position bigint NOT NULL
);

CREATE ROLE grafana LOGIN PASSWORD :'grafana_pw';
GRANT SELECT ON events TO grafana;
SQL
