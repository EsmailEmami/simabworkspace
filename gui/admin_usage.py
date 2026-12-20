#!/usr/bin/env python3
"""Claude use of every user on this server, for its admins.

Runs as root (a systemd timer, every 10 min): reads each user's Claude Code transcripts
(~/.claude/projects/**/*.jsonl), who is signed in over SSH and which Claude runs where, and
writes the summary once per admin, owned by that admin (/var/lib/simab-admin/<admin>.json,
mode 0400) — works at once, no new sign-in or group needed.

  sudo python3 admin_usage.py install --admins alice,bob   # once
  python3 admin_usage.py report                                  # as an admin
  sudo python3 admin_usage.py collect                            # what the timer runs

Cost = what the same tokens would cost on the Claude API (subscriptions do not pay it;
it shows who uses the most). Standard library only.
"""
import argparse, datetime, json, os, re, shutil, subprocess, sys, time
if os.name == "posix":
    import pwd

OUT_DIR = "/var/lib/simab-admin"
CACHE = OUT_DIR + "/cache.json"
CONF = "/etc/simab-admin.json"
OLD_GROUP = "simab-admins"                       # 1.89.0 used a group; removed on install
LIB = "/usr/local/lib/simabworkspace/admin_usage.py"
UNIT = "simab-admin-usage"
KEEP_DAYS = 60

# $ per million tokens: input, output, cache read (cache write = 1.25x input for 5 min, 2x for 1 h).
# First match wins, so longer names come first.
PRICES = (
    ("fable-5-2", 8, 40, 0.20), ("mythos-5-2", 8, 40, 0.20), ("fable", 10, 50, 1.0), ("mythos", 10, 50, 1.0),
    ("opus-5-5", 4, 20, 0.20), ("opus-5", 5, 25, 0.50), ("opus-4-8", 5, 25, 0.50), ("opus-4-7", 5, 25, 0.50),
    ("opus-4-6", 5, 25, 0.50), ("opus-4-5", 5, 25, 0.50), ("opus", 15, 75, 1.50),
    ("sonnet-5-5", 2, 10, 0.10), ("sonnet-5", 2, 10, 0.20), ("sonnet", 3, 15, 0.30),
    ("haiku-5-5", 0.10, 0.50, 0.01), ("haiku-4-5", 1, 5, 0.10), ("haiku", 0.80, 4, 0.08),
)


def price(model: str):
    m = (model or "").lower()
    for key, i, o, r in PRICES:
        if key in m:
            return i, o, r
    return 4, 20, 0.20                                # unknown: the current default model


def message_cost(model: str, u: dict) -> float:
    i, o, r = price(model)
    inp, out, cr = (int(u.get(k) or 0) for k in ("input_tokens", "output_tokens", "cache_read_input_tokens"))
    cw = int(u.get("cache_creation_input_tokens") or 0)
    split = u.get("cache_creation") if isinstance(u.get("cache_creation"), dict) else {}
    w1h = int(split.get("ephemeral_1h_input_tokens") or 0)
    w5m = max(0, cw - w1h)
    return (inp * i + out * o + cr * r + w5m * i * 1.25 + w1h * i * 2) / 1e6


def local_day(ts: str) -> str:
    try:
        return datetime.datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone().strftime("%Y-%m-%d")
    except (ValueError, AttributeError):
        return ""


def short_path(cwd: str, home: str) -> str:
    if cwd == home:
        return "~"
    if home and cwd.startswith(home.rstrip("/") + "/"):
        return "~/" + cwd[len(home.rstrip("/")) + 1:]
    return cwd or "?"


def parse_transcript(path: str, home: str) -> dict:
    """{'day|project': [usd, input, output, cache write, cache read, messages, last ts]} for one file."""
    out, seen = {}, set()
    try:
        f = open(path, "r", encoding="utf-8", errors="replace")
    except OSError:
        return out
    with f:
        for line in f:
            if '"usage"' not in line:
                continue
            try:
                d = json.loads(line)
            except ValueError:
                continue
            m = d.get("message") if isinstance(d, dict) else None
            if d.get("type") != "assistant" or not isinstance(m, dict) or not isinstance(m.get("usage"), dict):
                continue
            model = m.get("model") or ""
            if model.startswith("<"):                 # <synthetic>: no real call
                continue
            key = (m.get("id") or "") + "|" + (d.get("requestId") or "")
            if key != "|":
                if key in seen:                       # one reply is written as several lines
                    continue
                seen.add(key)
            day = local_day(d.get("timestamp") or "")
            if not day:
                continue
            u = m["usage"]
            b = out.setdefault(day + "|" + short_path(d.get("cwd") or "", home), [0.0, 0, 0, 0, 0, 0, ""])
            b[0] += message_cost(model, u)
            b[1] += int(u.get("input_tokens") or 0)
            b[2] += int(u.get("output_tokens") or 0)
            b[3] += int(u.get("cache_creation_input_tokens") or 0)
            b[4] += int(u.get("cache_read_input_tokens") or 0)
            b[5] += 1
            b[6] = max(b[6], d.get("timestamp") or "")
    return out


def server_users(min_uid=1000):
    for p in pwd.getpwall():
        if p.pw_uid < min_uid or p.pw_uid == 65534 or p.pw_shell.endswith(("nologin", "false")):
            continue
        if os.path.isdir(p.pw_dir):
            yield p


# Standard API estimate per million tokens. Keep both standalone scripts in sync.
def codex_usd(model, inputs, cached, outputs):
    rates = {
        "gpt-5.2": (1.75, .175, 14), "gpt-5.2-codex": (1.75, .175, 14),
        "gpt-5.3-codex": (1.75, .175, 14), "gpt-5.4-mini": (.75, .075, 4.5),
        "gpt-5.4": (2.5, .25, 15), "gpt-5.5": (5, .5, 30),
        "gpt-6.3-astra": (8, .4, 40), "gpt-6.2-sol": (2, .1, 10),
        "gpt-6.1-terra": (1, .05, 5), "gpt-6-luna": (.1, .01, .5),
    }.get(model)
    if not rates:
        return None
    i, c, o = rates
    long = inputs > 272000 and (model.startswith("gpt-6") or model in ("gpt-5.4", "gpt-5.5"))
    return (((inputs - cached) * i + cached * c) * (2 if long else 1)
            + outputs * o * (1.5 if long else 1)) / 1e6


def parse_codex(path, home):
    buckets, cwd, model, previous = {}, "", "", None
    try:
        with open(path, encoding="utf8", errors="replace") as f:
            for line in f:
                if not any(key in line for key in ('"session_meta"', '"turn_context"', '"token_count"')):
                    continue
                try:
                    row = json.loads(line)
                    data = row["payload"]
                    if row["type"] in ("session_meta", "turn_context"):
                        cwd = data.get("cwd") or cwd
                        model = data.get("model") or model
                        continue
                    if row["type"] != "event_msg" or data.get("type") != "token_count":
                        continue
                    info = data["info"]
                    marker = (info.get("total_token_usage") or {}).get("total_tokens")
                    if marker is not None and previous == marker:
                        continue
                    last = info["last_token_usage"]
                    i, o = int(last["input_tokens"]), int(last["output_tokens"])
                    c = int(last.get("cached_input_tokens") or 0)
                    ts = row["timestamp"]
                    day = local_day(ts)
                    if not day or not 0 <= c <= i or o < 0:
                        continue
                    cost = codex_usd(model, i, c, o)
                    key = day + "|" + short_path(cwd, home)
                    previous = marker
                    b = buckets.setdefault(key, [0., 0, 0, 0, 0, 0, ""])
                    b[0] += cost or 0
                    b[1] += i - c
                    b[2] += o
                    b[4] += c
                    b[5] += 1
                    b[6] = max(b[6], ts)
                except (KeyError, ValueError, TypeError, AttributeError, OverflowError):
                    continue
    except OSError:
        pass
    return buckets


def scan_user(home: str, cache: dict, now: float, codex=False) -> dict:
    """Buckets of every transcript changed in the last KEEP_DAYS; unchanged files come from cache."""
    root = os.path.join(home, ".codex", "sessions") if codex else os.path.join(home, ".claude", "projects")
    parse = parse_codex if codex else parse_transcript
    buckets = {}
    session = 0
    for dirpath, _dirs, files in os.walk(root):
        for n in files:
            if not n.endswith(".jsonl"):
                continue
            p = os.path.join(dirpath, n)
            try:
                st = os.stat(p)
            except OSError:
                continue
            # Codex session files are append-only and may remain untouched after
            # they were created. Their dated directories are not a reliable
            # reason to exclude usage; older turns still belong in the report.
            if not codex and now - st.st_mtime > KEEP_DAYS * 86400:
                continue
            c = cache.get(p)
            if not c or c.get("size") != st.st_size or c.get("mtime") != st.st_mtime:
                c = cache[p] = {"size": st.st_size, "mtime": st.st_mtime, "b": parse(p, home)}
            c["used"] = True
            session += 1
            for k, v in c["b"].items():
                t = buckets.setdefault(k, [0.0, 0, 0, 0, 0, 0, ""])
                for i in range(6):
                    t[i] += v[i]
                t[6] = max(t[6], v[6])
                if codex:
                    if len(t) == 7:
                        t.append([])
                    t[7].append(session)  # opaque index, deduplicate across days without sharing paths
    return buckets


def who_online():
    """{user: [{from, since, tty}]} of everyone signed in (who)."""
    out = {}
    try:
        text = subprocess.run(["who"], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return out
    for line in text.splitlines():
        m = re.match(r"(\S+)\s+(\S+)\s+(\d{4}-\d\d-\d\d \d\d:\d\d)\s*(?:\((.*)\))?", line)
        if m:
            out.setdefault(m.group(1), []).append({"tty": m.group(2), "since": m.group(3), "from": m.group(4) or ""})
    return out


def claude_running(proc="/proc"):
    """{uid: {cwd: count}} of running Claude Code processes."""
    out = {}
    try:
        pids = [p for p in os.listdir(proc) if p.isdigit()]
    except OSError:
        return out
    for pid in pids:
        try:
            with open(f"{proc}/{pid}/cmdline", "rb") as f:
                argv = [a.decode("utf-8", "replace") for a in f.read().split(b"\0") if a]
            if not argv:
                continue
            names = [os.path.basename(a) for a in argv[:2]]
            if "claude" not in names and not any("claude-code" in a for a in argv[:2]):
                continue
            uid = os.stat(f"{proc}/{pid}").st_uid
            cwd = os.readlink(f"{proc}/{pid}/cwd")
        except OSError:
            continue
        d = out.setdefault(uid, {})
        d[cwd] = d.get(cwd, 0) + 1
    return out


def summarize(users: list, now: float) -> dict:
    """users: [{user, home, buckets, online, running}] → the report."""
    today = time.strftime("%Y-%m-%d", time.localtime(now))
    week = {time.strftime("%Y-%m-%d", time.localtime(now - i * 86400)) for i in range(7)}
    month = {time.strftime("%Y-%m-%d", time.localtime(now - i * 86400)) for i in range(30)}
    rows = []
    for u in users:
        tot = {"today": [0.0, 0], "week": [0.0, 0], "month": [0.0, 0]}
        projs, days, series = {}, {}, {}
        for k, b in u["buckets"].items():
            day, proj = k.split("|", 1)
            tok = b[1] + b[2] + b[3] + b[4]
            series.setdefault(proj, {})[day] = [round(b[0], 4), tok, b[2], b[5], *b[7:]]   # optional session indices
            for name, span in (("today", {today}), ("week", week), ("month", month)):
                if day in span:
                    tot[name][0] += b[0]
                    tot[name][1] += tok
            if day not in month:
                continue
            days[day] = days.get(day, 0) + b[0]
            p = projs.setdefault(proj, {"path": proj, "usd": 0.0, "week": 0.0, "tokens": 0, "output": 0, "messages": 0, "last": ""})
            p["usd"] += b[0]
            p["week"] += b[0] if day in week else 0
            p["tokens"] += tok
            p["output"] += b[2]
            p["messages"] += b[5]
            p["last"] = max(p["last"], b[6])
        running = [{"path": short_path(c, u["home"]), "n": n} for c, n in sorted(u["running"].items())]
        if not (projs or u["online"] or running):
            continue
        for p in projs.values():
            p["usd"], p["week"] = round(p["usd"], 4), round(p["week"], 4)
        rows.append({"user": u["user"], "online": u["online"], "running": running,
                     **{k: {"usd": round(v[0], 4), "tokens": v[1]} for k, v in tot.items()},
                     "last": max([p["last"] for p in projs.values()] or [""]),
                     "projects": sorted(projs.values(), key=lambda p: -p["usd"]),
                     "days": {d: round(v, 4) for d, v in sorted(days.items())}, "series": series})
    for r in rows:                                    # heavy: ≥ 2x the average of the others this week, and ≥ $5
        others = [x["week"]["usd"] for x in rows if x is not r and x["week"]["usd"] > 0]
        avg = sum(others) / len(others) if others else 0
        r["high"] = r["week"]["usd"] >= 5 and r["week"]["usd"] >= 2 * avg
    rows.sort(key=lambda r: (-r["week"]["usd"], -r["month"]["usd"], r["user"]))
    return {"generated": now, "users": rows, "total": {k: round(sum(r[k]["usd"] for r in rows), 4) for k in ("today", "week", "month")}}


def load_json(path, default):
    try:
        with open(path) as f:
            d = json.load(f)
        return d if isinstance(d, type(default)) else default
    except (OSError, ValueError):
        return default


def out_path(user: str) -> str:
    return f"{OUT_DIR}/{user}.json"


def write_for(user: str, data: dict, out_dir: str = None):
    """The report as a file only `user` (and root) can read."""
    p = pwd.getpwnam(user)
    path = os.path.join(out_dir or OUT_DIR, user + ".json")
    tmp = path + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, separators=(",", ":"))
    os.chown(tmp, p.pw_uid, p.pw_gid)
    os.chmod(tmp, 0o400)
    os.replace(tmp, path)


def collect():
    if os.geteuid() != 0:
        sys.exit("collect needs root (sudo): it reads every user's ~/.claude")
    now = time.time()
    admins = load_json(CONF, {}).get("admins") or []
    os.makedirs(OUT_DIR, exist_ok=True)
    os.chown(OUT_DIR, 0, 0)
    os.chmod(OUT_DIR, 0o711)                          # nobody can list it; each admin opens only their file
    cache = load_json(CACHE, {})
    online, running = who_online(), claude_running()
    users = [{"user": p.pw_name, "home": p.pw_dir, "buckets": scan_user(p.pw_dir, cache, now),
              "online": online.get(p.pw_name, []), "running": running.get(p.pw_uid, {})} for p in server_users()]
    report = summarize(users, now)
    report["codex"] = summarize([dict(u, running={}, buckets=scan_user(u["home"], cache, now, True))
                                 for u in users], now)
    report["admins"] = admins
    for n in os.listdir(OUT_DIR):                     # admins no longer in the list lose their copy
        if n.endswith(".json") and n != "cache.json" and n[:-5] not in admins:
            os.remove(os.path.join(OUT_DIR, n))
    for a in admins:
        try:
            write_for(a, report)
        except KeyError:                              # user removed from the server
            pass
    cache = {k: {"size": v["size"], "mtime": v["mtime"], "b": v["b"]} for k, v in cache.items() if v.get("used")}
    fd = os.open(CACHE + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(cache, f, separators=(",", ":"))
    os.replace(CACHE + ".tmp", CACHE)


def install(admins: list):
    if os.geteuid() != 0:
        sys.exit("run it with sudo")
    for a in admins:
        pwd.getpwnam(a)                               # KeyError: no such user
    subprocess.run(["groupdel", OLD_GROUP], capture_output=True)   # gone if 1.89.0 made it
    with open(CONF, "w") as f:                        # the list in the command is the whole list
        json.dump({"admins": admins}, f)
    os.chmod(CONF, 0o644)
    os.makedirs(os.path.dirname(LIB), exist_ok=True)
    shutil.copyfile(os.path.abspath(__file__), LIB)   # root runs its own copy, not one a user can edit
    os.chmod(LIB, 0o755)
    with open(f"/etc/systemd/system/{UNIT}.service", "w") as f:
        f.write(f"[Unit]\nDescription=Claude use of every user (for admins)\n\n[Service]\nType=oneshot\n"
                f"Nice=10\nIOSchedulingClass=idle\nExecStart=/usr/bin/python3 {LIB} collect\n")
    with open(f"/etc/systemd/system/{UNIT}.timer", "w") as f:
        f.write("[Unit]\nDescription=Claude use of every user, every 10 minutes\n\n[Timer]\n"
                "OnBootSec=2min\nOnUnitActiveSec=10min\n\n[Install]\nWantedBy=timers.target\n")
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    subprocess.run(["systemctl", "enable", "--now", UNIT + ".timer"], check=True)
    collect()
    print(f"Installed. Admins: {', '.join(admins)}. Updated every 10 minutes.")


def money(x):
    return "$%.2f" % x if x < 1000 else "$%.0f" % x


def human(n):
    return next(("%.1f%s" % (n / d, s) for d, s in ((1e9, "B"), (1e6, "M"), (1e3, "k")) if n >= d), str(n))


def report_text(r: dict, now: float = None) -> str:
    now = time.time() if now is None else now
    lines = [f"Claude use per user — API prices · updated {int((now - r.get('generated', now)) // 60)} min ago",
             f"{'user':<16}{'online':<8}{'today':>10}{'7 days':>10}{'30 days':>10}{'tokens 7d':>11}  projects (30 days)"]
    for u in r.get("users") or []:
        on = "yes" if u["online"] else ("claude" if u["running"] else "")
        ps = ", ".join(f"{p['path']} {money(p['usd'])}" for p in u["projects"][:3])
        lines.append(f"{u['user'] + (' !' if u.get('high') else ''):<16}{on:<8}{money(u['today']['usd']):>10}"
                     f"{money(u['week']['usd']):>10}{money(u['month']['usd']):>10}{human(u['week']['tokens']):>11}  {ps}")
        for x in u["running"]:
            lines.append(f"{'':<16}  working now: {x['path']}")
    t = r.get("total") or {}
    lines.append(f"{'all':<24}{money(t.get('today', 0)):>10}{money(t.get('week', 0)):>10}{money(t.get('month', 0)):>10}")
    lines.append("! = heavy use: this week at least twice the average of the others")
    return "\n".join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("collect")
    i = sub.add_parser("install")
    i.add_argument("--admins", required=True, help="comma-separated user names")
    rp = sub.add_parser("report")
    rp.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    if a.cmd == "collect":
        collect()
    elif a.cmd == "install":
        install([x.strip() for x in a.admins.split(",") if x.strip()])
    else:
        me = pwd.getpwuid(os.getuid()).pw_name
        if me not in (load_json(CONF, {}).get("admins") or []) and os.path.exists(CONF):
            sys.exit("only the admins can see it")
        try:
            with open(out_path(me)) as f:
                r = json.load(f)
        except (OSError, ValueError):
            sys.exit("not installed yet: sudo python3 admin_usage.py install --admins alice,bob")
        print(json.dumps(r, indent=1) if a.json else report_text(r))


def personal_codex():
    home = os.path.expanduser("~")
    now = time.time()
    return summarize([dict(user="Me", home=home, online=[], running={},
                           buckets=scan_user(home, {}, now, True))], now)


if __name__ == "__main__":
    if sys.argv[1:] == ["personal-codex"]:
        print(json.dumps(personal_codex()))
    else:
        main()
