import json
import os
import time
import urllib.error
import urllib.request

import psycopg
from psycopg.rows import dict_row

WEBHOOK = os.environ["DISCORD_WEBHOOK_URL"]
DASHBOARD = os.environ.get("DASHBOARD_URL", "").rstrip("/")
LEVELS = ["Low", "Medium", "High", "Critical"]
MIN_LEVEL = LEVELS.index(os.environ.get("MIN_SEVERITY", "Low").capitalize())
SUMMARY_SECONDS = float(os.environ.get("SUMMARY_MINUTES", "60")) * 60
POLL_SECONDS = float(os.environ.get("POLL_SECONDS", "5"))
REPEAT_SECONDS = 3600
MAX_PER_POLL = 10
COLORS = {"Low": 0x8B8F98, "Medium": 0xFAB219, "High": 0xEC835A, "Critical": 0xD03B3B}

RULES = [
    ("Critical", "Payload execution", r"(wget|curl|tftp|ftpget).*[;&|]\s*(sudo\s+|nohup\s+)?(sh|bash|perl|python[0-9.]*|chmod|\./)"),
    ("Critical", "Cryptomining", r"xmrig|minerd|cpuminer|stratum\+|kinsing|nicehash"),
    ("High", "Persistence", r"authorized_keys|crontab\M(?!\s+-l)|/etc/cron|systemctl\s+enable|rc\.local|useradd|adduser|chpasswd|(^|[;&| ])passwd\M"),
    ("High", "Credential access", r"/etc/shadow|id_rsa|id_ed25519|\.aws/|\.kube/|wallet\.dat"),
    ("High", "Reverse shell", r"/dev/tcp/|\mnc\M.*\s-e|mkfifo|socat.*exec"),
    ("Medium", "Defense evasion", r"history\s+-c|HISTFILE|HISTSIZE|iptables\s+-F|setenforce|ufw\s+disable|chattr|pkill|killall|rm\s+-rf\s+/(var/log|tmp)"),
    ("Medium", "Tool download", r"\m(wget|curl|tftp|ftpget|scp)\M"),
    ("Low", "Discovery", r"\m(uname|whoami|nproc|lscpu|ifconfig|dmidecode|lspci|hostname|uptime)\M|/proc/(cpuinfo|meminfo|version|mounts)|/etc/(passwd|issue|os-release)|busybox"),
]

SESSIONS = """
SELECT e.session, host(max(e.src_ip)) AS ip, max(e.country) AS country,
       max(e.country_code) AS code, max(e.city) AS city,
       max(e.asn) AS asn, max(e.as_org) AS as_org,
       max(e.raw->>'protocol') AS protocol,
       extract(epoch FROM max(e.ts) - min(e.ts))::float AS seconds, max(e.ts) AS ended,
       max(concat(e.username, ' / ', e.password))
         FILTER (WHERE e.eventid = 'cowrie.login.success') AS login,
       array_agg(e.input ORDER BY e.id)
         FILTER (WHERE e.eventid = 'cowrie.command.input') AS commands,
       (SELECT array_agg(DISTINCT r.severity || '|' || r.tactic)
          FROM unnest(%(sev)s::text[], %(tac)s::text[], %(pat)s::text[]) AS r(severity, tactic, pattern)
          JOIN events c ON c.session = e.session AND c.eventid = 'cowrie.command.input'
                       AND c.input ~* r.pattern) AS matches
FROM events e
WHERE e.session IN (
    SELECT session FROM events
    WHERE id > %(after)s AND id <= %(upto)s
      AND eventid = 'cowrie.session.closed'
      AND ts > now() - interval '1 hour')  -- skip old logs being imported
GROUP BY e.session
HAVING bool_or(e.eventid = 'cowrie.command.input')
ORDER BY max(e.ts)
"""

SUMMARY = """
SELECT count(*) FILTER (WHERE eventid = 'cowrie.session.connect') AS connections,
       count(DISTINCT src_ip) AS ips,
       count(*) FILTER (WHERE eventid LIKE 'cowrie.login.%%') AS logins,
       count(DISTINCT session) FILTER (WHERE eventid = 'cowrie.login.success') AS shells,
       count(*) FILTER (WHERE eventid = 'cowrie.command.input') AS commands,
       mode() WITHIN GROUP (ORDER BY country) AS country,
       mode() WITHIN GROUP (ORDER BY as_org) AS network,
       mode() WITHIN GROUP (ORDER BY password) AS password
FROM events WHERE ts > now() - make_interval(secs => %s)
"""


def code(value, limit=200, block=False):
    """Show attacker text as code, so it can't form links, mentions or markup."""
    value = "".join(c if c.isprintable() or c == "\n" else "?" for c in str(value))
    value = value.replace("`", "\u02cb")
    if not block:
        value = value.replace("\n", " ")
    if len(value) > limit:
        value = value[: limit - 1] + "\u2026"
    return f"```\n{value}\n```" if block else f"`{value or ' '}`"


def flag(cc):
    ok = cc and len(cc) == 2 and cc.isascii() and cc.isalpha()
    return "".join(chr(0x1F1E6 + ord(c) - 65) for c in cc.upper()) + " " if ok else ""


def post(embed):
    body = json.dumps({"embeds": [embed], "allowed_mentions": {"parse": []}}).encode()
    request = urllib.request.Request(
        WEBHOOK, body,
        {"Content-Type": "application/json", "User-Agent": "BelladonnaNotifier (honeypot, 1.0)"},
    )
    for attempt in range(6):
        try:
            urllib.request.urlopen(request, timeout=15).close()
            return
        except urllib.error.HTTPError as exc:
            if exc.code == 429:
                wait = float(exc.headers.get("Retry-After") or 5)
            elif exc.code >= 500:
                wait = 2 ** attempt
            else:
                print(f"Discord refused the message (HTTP {exc.code})", flush=True)
                return
        except OSError as exc:
            print(f"can't reach Discord: {exc}", flush=True)
            wait = 2 ** attempt
        time.sleep(min(wait, 60))
    print("gave up on one message", flush=True)


def session_embed(s, level, tactics):
    place = ", ".join(p for p in (s["city"], s["country"]) if p) or "Unknown"
    if s["asn"]:
        place += f"\n{code('AS%d %s' % (s['asn'], s['as_org'] or ''), 80)}"
    embed = {
        "title": f"{level}: {', '.join(tactics) or 'Shell activity'}"[:250],
        "color": COLORS[level],
        "description": code("\n".join(s["commands"]), 1800, block=True),
        "fields": [
            {"name": "Source", "value": f"{code(s['ip'])}\n{flag(s['code'])}{place}", "inline": True},
            {"name": "Credentials", "value": code(s["login"] or "unknown"), "inline": True},
            {"name": "Session", "value": f"{(s['protocol'] or '?').upper()}, {s['seconds']:.0f} s", "inline": True},
        ],
        "timestamp": s["ended"].isoformat(),
    }
    if DASHBOARD:
        embed["url"] = f"{DASHBOARD}/d/honeypot?var-ip={s['ip']}"
    return embed


def summary_embed(s, held_back):
    fields = [("Connections", s["connections"]), ("Source IPs", s["ips"]), ("Auth attempts", s["logins"]),
              ("Shell sessions", s["shells"]), ("Commands", s["commands"]), ("Repeats not posted", held_back),
              ("Top country", s["country"] or "Unknown"),
              ("Top network", code(s["network"] or "Unknown", 80))]
    if s["password"] is not None:
        fields.append(("Top password", code(s["password"], 100)))
    embed = {"title": f"Summary: last {SUMMARY_SECONDS / 60:.0f} minutes", "color": 0x3987E5,
             "fields": [{"name": n, "value": str(v), "inline": True} for n, v in fields]}
    if DASHBOARD:
        embed["url"] = f"{DASHBOARD}/d/honeypot"
    return embed


def main():
    sev, tac, pat = (list(x) for x in zip(*RULES))
    last_id, announced, held_back, seen = None, False, 0, {}
    next_summary = time.monotonic() + SUMMARY_SECONDS
    while True:
        try:
            with psycopg.connect(autocommit=True, row_factory=dict_row) as conn:
                print("connected to database", flush=True)
                while True:
                    newest = conn.execute("SELECT coalesce(max(id), 0) AS id FROM events").fetchone()["id"]
                    if last_id is None or newest < last_id:
                        # first start, or database was reset
                        last_id = newest
                    if not announced:
                        post({"title": "Belladonna is up and running!", "color": 0x3987E5})
                        announced = True

                    if newest > last_id:
                        rows = conn.execute(SESSIONS, {"sev": sev, "tac": tac, "pat": pat,
                                                       "after": last_id, "upto": newest}).fetchall()
                        last_id = newest
                        now = time.monotonic()
                        seen = {k: t for k, t in seen.items() if now - t < REPEAT_SECONDS}
                        sent = 0
                        for s in rows:
                            pairs = [m.split("|") for m in s["matches"] or []]
                            level = max((p[0] for p in pairs), key=LEVELS.index, default="Low")
                            if LEVELS.index(level) < MIN_LEVEL:
                                continue
                            key = tuple(s["commands"])
                            if key in seen or sent >= MAX_PER_POLL:
                                held_back += 1
                                continue
                            pairs.sort(key=lambda p: -LEVELS.index(p[0]))
                            post(session_embed(s, level, [p[1] for p in pairs]))
                            seen[key] = now
                            sent += 1

                    if SUMMARY_SECONDS and time.monotonic() >= next_summary:
                        stats = conn.execute(SUMMARY, (SUMMARY_SECONDS,)).fetchone()
                        if stats["connections"]:
                            post(summary_embed(stats, held_back))
                        held_back = 0
                        next_summary = time.monotonic() + SUMMARY_SECONDS
                    time.sleep(POLL_SECONDS)
        except psycopg.OperationalError as exc:
            print(f"database unavailable, retrying: {exc}", flush=True)
            time.sleep(5)


if __name__ == "__main__":
    main()
