import json
import os
import time
from pathlib import Path

import maxminddb
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

LOG_DIR = Path(os.environ.get("LOG_DIR", "/logs"))
GEOIP_FILE = Path(os.environ.get("GEOIP_FILE", "/geoip/city.mmdb"))
ASN_FILE = Path(os.environ.get("ASN_FILE", "/geoip/asn.mmdb"))
POLL_SECONDS = float(os.environ.get("POLL_SECONDS", "2"))
BATCH_LINES = 1000
KEEP_EVENTS = "7 days"
KEEP_RARE_TEXTS = "30 days"
CLEANUP_SECONDS = 24 * 60 * 60
WEBSITE_PASSWORD = os.environ.get("FOXGLOVE_DB_PASSWORD")

INSERT = """
INSERT INTO events (ts, eventid, session, src_ip, username, password, input,
                    url, shasum, country_code, country, city, lat, lon, asn, as_org, raw)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
"""

CREATE_SUMMARY = """
CREATE TABLE sources (
    src_ip       inet PRIMARY KEY,
    country_code text,
    country      text,
    lat          double precision,
    lon          double precision,
    asn          bigint,
    as_org       text,
    connections  bigint NOT NULL,
    logins       bigint NOT NULL,
    shells       bigint NOT NULL,
    commands     bigint NOT NULL,
    first_seen   timestamptz NOT NULL
);
CREATE TABLE texts (
    kind      text NOT NULL,
    hash      bytea NOT NULL,
    src_ip    inet NOT NULL,
    label     text NOT NULL,
    count     bigint NOT NULL,
    last_seen timestamptz NOT NULL,
    PRIMARY KEY (kind, hash, src_ip)
);
"""

ADD_SOURCES = """
INSERT INTO sources AS old
SELECT new.src_ip, e.country_code, e.country, e.lat, e.lon, e.asn, e.as_org,
       new.connections, new.logins, new.shells, new.commands, new.first_seen
FROM (
    SELECT src_ip, max(id) AS last_id, min(ts) AS first_seen,
           count(*) FILTER (WHERE eventid = 'cowrie.session.connect') AS connections,
           count(*) FILTER (WHERE eventid IN ('cowrie.login.success', 'cowrie.login.failed')) AS logins,
           count(*) FILTER (WHERE eventid = 'cowrie.login.success') AS shells,
           count(*) FILTER (WHERE eventid = 'cowrie.command.input') AS commands
    FROM events WHERE id > %s AND src_ip IS NOT NULL GROUP BY src_ip
) new JOIN events e ON e.id = new.last_id
ON CONFLICT (src_ip) DO UPDATE SET
    country_code = coalesce(excluded.country_code, old.country_code),
    country = coalesce(excluded.country, old.country),
    lat = coalesce(excluded.lat, old.lat),
    lon = coalesce(excluded.lon, old.lon),
    asn = coalesce(excluded.asn, old.asn),
    as_org = coalesce(excluded.as_org, old.as_org),
    connections = old.connections + excluded.connections,
    logins = old.logins + excluded.logins,
    shells = old.shells + excluded.shells,
    commands = old.commands + excluded.commands,
    first_seen = least(old.first_seen, excluded.first_seen)
"""

# commands can be too long for an index, so the key uses their hash
ADD_TEXTS = """
INSERT INTO texts AS old
SELECT kind, sha256(convert_to(label, 'UTF8')), src_ip, label, count(*), max(ts)
FROM events CROSS JOIN LATERAL (VALUES
    ('username', username, eventid IN ('cowrie.login.success', 'cowrie.login.failed')),
    ('password', password, eventid IN ('cowrie.login.success', 'cowrie.login.failed')),
    ('command', input, eventid = 'cowrie.command.input')
) AS found (kind, label, counts)
WHERE id > %s AND src_ip IS NOT NULL AND counts AND label <> ''
GROUP BY kind, label, src_ip
ON CONFLICT (kind, hash, src_ip) DO UPDATE SET
    count = old.count + excluded.count,
    last_seen = greatest(old.last_seen, excluded.last_seen)
"""


def clean(value):
    if isinstance(value, str):
        value = value.replace("\x00", "\ufffd")
        return value.encode("utf-8", "replace").decode("utf-8")
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, dict):
        return {clean(k): clean(v) for k, v in value.items()}
    return value


def text(value):
    return None if value is None else str(value)


def locate(geo, ip):
    empty = (None, None, None, None, None)
    if geo is None or not ip:
        return empty
    try:
        hit = geo.get(ip)
    except ValueError:
        return empty
    if not hit:
        return empty
    country = hit.get("country", {})
    location = hit.get("location", {})
    return (
        country.get("iso_code"),
        country.get("names", {}).get("en"),
        hit.get("city", {}).get("names", {}).get("en"),
        location.get("latitude"),
        location.get("longitude"),
    )


def network(asn_db, ip):
    if asn_db is None or not ip:
        return None, None
    try:
        hit = asn_db.get(ip) or {}
    except ValueError:
        return None, None
    return hit.get("autonomous_system_number"), hit.get("autonomous_system_organization")


def prepare(conn, asn_db):
    conn.execute("ALTER TABLE events ADD COLUMN IF NOT EXISTS asn bigint, "
                 "ADD COLUMN IF NOT EXISTS as_org text")
    filled = 0
    if asn_db:
        ips = conn.execute("SELECT DISTINCT host(src_ip) FROM events "
                           "WHERE asn IS NULL AND src_ip IS NOT NULL").fetchall()
        for (ip,) in ips:
            asn, org = network(asn_db, ip)
            if asn:
                conn.execute("UPDATE events SET asn = %s, as_org = %s "
                             "WHERE src_ip = %s::inet AND asn IS NULL", (asn, org, ip))
                filled += 1
    conn.commit()
    if filled:
        print(f"added networks to older events from {filled} IPs", flush=True)


def summarize(conn, last_id):
    conn.execute(ADD_SOURCES, (last_id,))
    conn.execute(ADD_TEXTS, (last_id,))


def create_summary(conn):
    if conn.execute("SELECT to_regclass('sources')").fetchone()[0]:
        return
    # one transaction, since a summary without the older events would never get them back
    with conn.transaction():
        conn.execute(CREATE_SUMMARY)
        summarize(conn, 0)
    conn.commit()
    print("summarized all stored events", flush=True)


def clean_up(conn):
    events = conn.execute("DELETE FROM events WHERE ts < now() - %s::interval", (KEEP_EVENTS,)).rowcount
    # the website only shows texts used by several IPs
    texts = conn.execute(
        "DELETE FROM texts t WHERE last_seen < now() - %s::interval AND NOT EXISTS ("
        "SELECT 1 FROM texts o WHERE o.kind = t.kind AND o.hash = t.hash AND o.src_ip <> t.src_ip)",
        (KEEP_RARE_TEXTS,)).rowcount
    conn.commit()
    print(f"cleaned up {events} old events and {texts} rare texts", flush=True)


def allow_website(conn):
    if not WEBSITE_PASSWORD:
        return
    exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = 'foxglove'").fetchone()
    conn.execute(sql.SQL("{} ROLE foxglove LOGIN PASSWORD {}").format(
        sql.SQL("ALTER" if exists else "CREATE"), sql.Literal(WEBSITE_PASSWORD)))
    conn.execute("ALTER ROLE foxglove SET statement_timeout = '15s'")
    conn.execute("REVOKE ALL ON events, sources, texts FROM foxglove")
    conn.execute("GRANT SELECT (id, ts, eventid, country_code, country, lat, lon) ON events TO foxglove")
    conn.execute("GRANT SELECT (country_code, country, lat, lon, asn, as_org, connections, logins, "
                 "shells, commands, first_seen) ON sources TO foxglove")
    conn.execute("GRANT SELECT (kind, hash, label, count) ON texts TO foxglove")
    conn.commit()


def to_row(line, geo, asn_db):
    try:
        event = clean(json.loads(line))
        ts, eventid = event["timestamp"], event["eventid"]
    except (ValueError, KeyError, TypeError):
        return None
    ip = event.get("src_ip")
    return (
        ts, eventid, text(event.get("session")), ip,
        text(event.get("username")), text(event.get("password")),
        text(event.get("input")), text(event.get("url")),
        text(event.get("shasum")), *locate(geo, ip), *network(asn_db, ip), Jsonb(event),
    )


def read_file(conn, path, geo, asn_db):
    with path.open("rb") as f:
        stat = os.fstat(f.fileno())
        saved = conn.execute(
            "SELECT position FROM log_positions WHERE inode = %s", (stat.st_ino,)
        ).fetchone()
        position = saved[0] if saved else 0
        if position > stat.st_size:
            position = 0
        f.seek(position)

        rows, count = [], 0
        while count < BATCH_LINES:
            line = f.readline()
            if not line.endswith(b"\n"):
                # end of file, or a line still being written
                break
            position += len(line)
            count += 1
            row = to_row(line, geo, asn_db)
            if row:
                rows.append(row)

    if count:
        last_id = conn.execute("SELECT coalesce(max(id), 0) FROM events").fetchone()[0]
        with conn.cursor() as cur:
            for row in rows:
                try:
                    with conn.transaction():
                        cur.execute(INSERT, row)
                except psycopg.DataError as exc:
                    print(f"skipped a bad event: {exc}", flush=True)
            summarize(conn, last_id)
            cur.execute(
                "INSERT INTO log_positions (inode, position) VALUES (%s, %s) "
                "ON CONFLICT (inode) DO UPDATE SET position = EXCLUDED.position",
                (stat.st_ino, position),
            )
        print(f"{path.name}: stored {len(rows)} events", flush=True)
    conn.commit()
    return count


def run_once(conn, geo, asn_db):
    total, inodes = 0, []
    for path in sorted(LOG_DIR.glob("cowrie.json*")):
        try:
            inodes.append(path.stat().st_ino)
            total += read_file(conn, path, geo, asn_db)
        except FileNotFoundError:
            # renamed mid-scan, picked up next time
            continue
    # forget deleted files, since the system can reuse their inodes
    if inodes:
        conn.execute("DELETE FROM log_positions WHERE NOT inode = ANY(%s)", (inodes,))
        conn.commit()
    return total


def open_db(path):
    if not path.exists():
        return None
    try:
        return maxminddb.open_database(str(path))
    except maxminddb.InvalidDatabaseError as exc:
        print(f"ignoring damaged file: {exc}", flush=True)
        return None


def main():
    geo = open_db(GEOIP_FILE)
    print("GeoIP loaded" if geo else "No GeoIP file, map will be empty", flush=True)
    asn_db = open_db(ASN_FILE)
    print("ASN database loaded" if asn_db else "No ASN file, networks will be empty", flush=True)
    while True:
        try:
            with psycopg.connect() as conn:
                print("connected to database", flush=True)
                prepare(conn, asn_db)
                create_summary(conn)
                allow_website(conn)
                next_cleanup = 0
                while True:
                    if time.monotonic() >= next_cleanup:
                        clean_up(conn)
                        next_cleanup = time.monotonic() + CLEANUP_SECONDS
                    if run_once(conn, geo, asn_db) == 0:
                        time.sleep(POLL_SECONDS)
        except psycopg.OperationalError as exc:
            print(f"database unavailable, retrying: {exc}", flush=True)
            time.sleep(5)


if __name__ == "__main__":
    main()
