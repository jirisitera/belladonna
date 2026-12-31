import pg from "pg";
import type { Country, EventKind, LiveEvent, Origin, Ranked, Stats } from "../types";
import { redact } from "./redact";

const LIST_LENGTH = 8;
const MIN_SOURCES = 4;
const LIVE_LENGTH = 40;
const RECENT = "ts > now() - interval '24 hours' AND ts <= now()";
const CONNECT = "eventid = 'cowrie.session.connect'";

const KINDS: Record<string, EventKind> = {
  "cowrie.session.connect": "connect",
  "cowrie.login.failed": "failed",
  "cowrie.login.success": "success",
  "cowrie.command.input": "command",
  "cowrie.session.file_download": "download",
};

pg.types.setTypeParser(pg.types.builtins.INT8, Number);

const pool = new pg.Pool({
  max: 4,
  connectionTimeoutMillis: 5000,
});
pool.on("error", (error) => console.error("lost a database connection:", error.message));

async function query<T extends pg.QueryResultRow>(text: string, ...values: unknown[]) {
  const { rows } = await pool.query<T>(text, values);
  return rows;
}
async function topTexts(column: "username" | "password" | "input", events: string) {
  const rows = await query<Ranked>(
    `SELECT ${column} AS label, count(*) AS count FROM events
     WHERE ${RECENT} AND ${events} AND ${column} <> ''
     GROUP BY 1 HAVING count(DISTINCT src_ip) >= $1
     ORDER BY 2 DESC, 1 LIMIT 100`,
    MIN_SOURCES
  );

  const merged = new Map<string, number>();
  for (const { label, count } of rows) {
    const text = redact(label);
    if (text) {
      merged.set(text, (merged.get(text) ?? 0) + count);
    }
  }
  return [...merged]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, LIST_LENGTH);
}
export async function loadStats(): Promise<Stats> {
  const [totals, hours, countries, origins, networks, usernames, passwords, commands] = await Promise.all([
    query<Stats["totals"]>(
      `SELECT count(*) FILTER (WHERE ${CONNECT}) AS connections,
              count(DISTINCT src_ip) AS sources,
              count(DISTINCT country_code) AS countries,
              count(*) FILTER (WHERE eventid IN ('cowrie.login.success', 'cowrie.login.failed')) AS logins,
              count(DISTINCT session) FILTER (WHERE eventid = 'cowrie.login.success') AS shells,
              count(*) FILTER (WHERE eventid = 'cowrie.command.input') AS commands
       FROM events WHERE ${RECENT}`
    ),
    query<{ age: number; count: number }>(
      `SELECT floor(extract(epoch FROM now() - ts) / 3600)::int AS age, count(*) AS count
       FROM events WHERE ${RECENT} AND ${CONNECT} GROUP BY 1`
    ),
    query<Country>(
      `SELECT country_code AS code, coalesce(max(country), 'Unknown') AS label, count(*) AS count
       FROM events WHERE ${RECENT} AND ${CONNECT} GROUP BY 1 ORDER BY 3 DESC, 2`
    ),
    query<Origin>(
      `SELECT round(lat)::int AS lat, round(lon)::int AS lon, count(*) AS count
       FROM events WHERE ${RECENT} AND ${CONNECT} AND lat IS NOT NULL AND lon IS NOT NULL
       GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 300`
    ),
    query<Ranked>(
      `SELECT coalesce(max(as_org), 'AS' || asn) AS label, count(*) AS count
       FROM events WHERE ${RECENT} AND ${CONNECT} AND asn IS NOT NULL
       GROUP BY asn ORDER BY 2 DESC, 1 LIMIT ${LIST_LENGTH}`
    ),
    topTexts("username", "eventid IN ('cowrie.login.success', 'cowrie.login.failed')"),
    topTexts("password", "eventid IN ('cowrie.login.success', 'cowrie.login.failed')"),
    topTexts("input", "eventid = 'cowrie.command.input'"),
  ]);
  const perHour = new Array<number>(24).fill(0);
  for (const { age, count } of hours) {
    perHour[23 - Math.min(age, 23)] += count;
  }
  return { totals: totals[0], hours: perHour, countries, origins, networks, usernames, passwords, commands };
}
export async function loadLive(): Promise<LiveEvent[]> {
  const rows = await query<Omit<LiveEvent, "kind"> & { eventid: string }>(
    `SELECT id, eventid, country_code AS code, coalesce(country, 'Unknown') AS country,
            round(lat)::int AS lat, round(lon)::int AS lon
     FROM events WHERE ${RECENT} AND eventid = ANY($1)
     ORDER BY ts DESC, id DESC LIMIT ${LIVE_LENGTH}`,
    Object.keys(KINDS)
  );
  return rows.map(({ eventid, ...row }) => ({ ...row, kind: KINDS[eventid] }));
}
