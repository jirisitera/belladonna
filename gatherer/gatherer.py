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
WEBSITE_PASSWORD = os.environ.get("FOXGLOVE_DB_PASSWORD")

INSERT = """
INSERT INTO events (ts, eventid, session, src_ip, username, password, input,
                    url, shasum, country_code, country, city, lat, lon, asn, as_org, raw)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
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


def allow_website(conn):
    if not WEBSITE_PASSWORD:
        return
    exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = 'foxglove'").fetchone()
    conn.execute(sql.SQL("{} ROLE foxglove LOGIN PASSWORD {}").format(
        sql.SQL("ALTER" if exists else "CREATE"), sql.Literal(WEBSITE_PASSWORD)))
    conn.execute("ALTER ROLE foxglove SET statement_timeout = '15s'")
    conn.execute("GRANT SELECT (id, ts, eventid, session, src_ip, username, password, input, "
                 "country_code, country, lat, lon, asn, as_org) ON events TO foxglove")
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
        with conn.cursor() as cur:
            for row in rows:
                try:
                    with conn.transaction():
                        cur.execute(INSERT, row)
                except psycopg.DataError as exc:
                    print(f"skipped a bad event: {exc}", flush=True)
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
                allow_website(conn)
                while True:
                    if run_once(conn, geo, asn_db) == 0:
                        time.sleep(POLL_SECONDS)
        except psycopg.OperationalError as exc:
            print(f"database unavailable, retrying: {exc}", flush=True)
            time.sleep(5)


if __name__ == "__main__":
    main()
