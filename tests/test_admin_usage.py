"""Every user's Claude use for the server's admins (gui/admin_usage.py + server.py admin-usage)."""
import getpass, json, os, subprocess, sys, tempfile, time, unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "gui"))
import admin_usage as au  # noqa: E402
import server  # noqa: E402


def line(mid, ts, cwd, model="claude-opus-5-5", **u):
    usage = {"input_tokens": 0, "output_tokens": 0, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0, **u}
    return json.dumps({"type": "assistant", "timestamp": ts, "cwd": cwd, "requestId": "r" + mid,
                       "message": {"id": mid, "model": model, "usage": usage}}) + "\n"


class Prices(unittest.TestCase):
    def test_model_prices(self):
        self.assertEqual(au.price("claude-opus-5-5"), (4, 20, 0.20))
        self.assertEqual(au.price("claude-opus-5"), (5, 25, 0.50))
        self.assertEqual(au.price("claude-sonnet-5-5"), (2, 10, 0.10))
        self.assertEqual(au.price("claude-fable-5-2"), (8, 40, 0.20))
        self.assertEqual(au.price("claude-haiku-4-5-x"), (1, 5, 0.10))
        self.assertEqual(au.price("something-new"), (4, 20, 0.20))

    def test_cost_counts_cache_writes_per_duration(self):
        u = {"input_tokens": 1_000_000, "output_tokens": 1_000_000, "cache_read_input_tokens": 1_000_000,
             "cache_creation_input_tokens": 2_000_000, "cache_creation": {"ephemeral_1h_input_tokens": 1_000_000}}
        # 4 + 20 + 0.2 + 1M*4*1.25 + 1M*4*2
        self.assertAlmostEqual(au.message_cost("claude-opus-5-5", u), 4 + 20 + 0.2 + 5 + 8)


class Transcripts(unittest.TestCase):
    def test_codex(self):
        with tempfile.TemporaryDirectory() as home:
            path = Path(home, ".codex/sessions/test.jsonl")
            path.parent.mkdir(parents=True)
            context = dict(type="turn_context", payload=dict(model="gpt-5.4", cwd=home))
            info = dict(total_token_usage=dict(total_tokens=120),
                        last_token_usage=dict(input_tokens=100, cached_input_tokens=40, output_tokens=20))
            event = dict(timestamp="2026-12-19T01:00:00Z", type="event_msg",
                         payload=dict(type="token_count", info=info))
            path.write_text("\n".join(map(json.dumps, [context, event, event])))
            buckets = au.scan_user(home, {}, time.time(), True)
            row, = buckets.values()
            self.assertEqual(row[1:6], [60, 20, 0, 40, 1])
            self.assertAlmostEqual(row[0], .00046)
            self.assertEqual(row[7], [1])
            self.assertFalse(au.scan_user(home, {}, time.time()))

    def test_codex_old_session_files_still_contribute_daily_project_usage(self):
        with tempfile.TemporaryDirectory() as home:
            path = Path(home, ".codex/sessions/2026/01/01/old.jsonl")
            path.parent.mkdir(parents=True)
            context = dict(type="turn_context", payload=dict(model="gpt-5.4", cwd=home + "/shop"))
            info = dict(total_token_usage=dict(total_tokens=120),
                        last_token_usage=dict(input_tokens=100, cached_input_tokens=40, output_tokens=20))
            event = dict(timestamp="2026-01-01T01:00:00Z", type="event_msg",
                         payload=dict(type="token_count", info=info))
            path.write_text("\n".join(map(json.dumps, [context, event])))
            old = time.time() - (au.KEEP_DAYS + 10) * 86400
            os.utime(path, (old, old))
            buckets = au.scan_user(home, {}, time.time(), True)
            self.assertIn("2026-01-01|~/shop", buckets)
            self.assertEqual(buckets["2026-01-01|~/shop"][1:6], [60, 20, 0, 40, 1])

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = self.tmp.name
        self.dir = Path(self.home, ".claude", "projects", "-x")
        self.dir.mkdir(parents=True)

    def tearDown(self):
        self.tmp.cleanup()

    def test_one_reply_on_several_lines_counts_once(self):
        f = self.dir / "s.jsonl"
        ts = "2026-12-09T08:00:00Z"
        f.write_text(line("a", ts, self.home + "/shop", output_tokens=1000) * 3 + line("b", ts, self.home + "/shop", output_tokens=1000)
                     + json.dumps({"type": "user", "message": {"content": "hi"}}) + "\n" + "not json usage\n"
                     + line("c", ts, self.home, model="<synthetic>", output_tokens=99))
        b = au.parse_transcript(str(f), self.home)
        day = au.local_day(ts)
        self.assertEqual(list(b), [day + "|~/shop"])
        self.assertEqual(b[day + "|~/shop"][2], 2000)
        self.assertEqual(b[day + "|~/shop"][5], 2)

    def test_scan_reuses_unchanged_files(self):
        f = self.dir / "s.jsonl"
        f.write_text(line("a", "2026-12-09T08:00:00Z", "/srv/app", output_tokens=10))
        cache = {}
        b1 = au.scan_user(self.home, cache, time.time())
        with mock.patch.object(au, "parse_transcript") as p:
            b2 = au.scan_user(self.home, cache, time.time())
            p.assert_not_called()
        self.assertEqual(b1, b2)
        old = time.time() - (au.KEEP_DAYS + 1) * 86400
        os.utime(f, (old, old))
        self.assertEqual(au.scan_user(self.home, {}, time.time()), {})


class Summary(unittest.TestCase):
    def test_heavy_user_and_order(self):
        now = time.time()
        day = time.strftime("%Y-%m-%d", time.localtime(now))
        old = time.strftime("%Y-%m-%d", time.localtime(now - 40 * 86400))
        users = [
            {"user": "a", "home": "/home/a", "online": [], "running": {}, "buckets": {day + "|~/p": [30.0, 1, 2, 3, 4, 5, "t2"]}},
            {"user": "b", "home": "/home/b", "online": [{"from": "1.2.3.4"}], "running": {"/home/b/q": 1},
             "buckets": {day + "|~/q": [4.0, 1, 1, 0, 0, 1, "t1"], old + "|~/gone": [99.0, 0, 0, 0, 0, 1, "t0"]}},
            {"user": "c", "home": "/home/c", "online": [], "running": {}, "buckets": {day + "|~/r": [3.0, 0, 0, 0, 0, 1, "t"]}},
            {"user": "idle", "home": "/home/idle", "online": [], "running": {}, "buckets": {}},
        ]
        r = au.summarize(users, now)
        self.assertEqual([u["user"] for u in r["users"]], ["a", "b", "c"])
        a, b, c = r["users"]
        self.assertTrue(a["high"])
        self.assertFalse(b["high"])
        self.assertFalse(c["high"])                    # under $5
        self.assertEqual(a["today"], {"usd": 30.0, "tokens": 10})
        self.assertEqual([p["path"] for p in b["projects"]], ["~/q"])   # older than 30 days left out
        self.assertEqual(b["running"], [{"path": "~/q", "n": 1}])
        self.assertEqual(b["series"]["~/gone"][old], [99.0, 0, 0, 1])          # the chart keeps all 60 days
        self.assertEqual(a["series"]["~/p"][day], [30.0, 10, 2, 5])
        self.assertEqual(r["total"]["week"], 37.0)
        text = au.report_text(r, now)
        self.assertIn("a !", text)
        self.assertIn("working now: ~/q", text)

    def test_who_and_running_claude(self):
        out = "esi      pts/0        2026-12-09 07:01 (10.0.0.5)\nbob      tty1         2026-12-08 22:10\n"
        with mock.patch.object(au.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, out, "")):
            w = au.who_online()
        self.assertEqual(w["esi"], [{"tty": "pts/0", "since": "2026-12-09 07:01", "from": "10.0.0.5"}])
        self.assertEqual(w["bob"][0]["from"], "")
        with tempfile.TemporaryDirectory() as proc:
            for pid, argv in (("1", b"node\0/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js\0"),
                              ("2", b"/home/x/.local/bin/claude\0--resume\0"), ("3", b"bash\0")):
                os.mkdir(os.path.join(proc, pid))
                Path(proc, pid, "cmdline").write_bytes(argv)
                os.symlink("/srv/app", os.path.join(proc, pid, "cwd"))
            r = au.claude_running(proc)
        self.assertEqual(r, {os.getuid(): {"/srv/app": 2}})


class ServerSide(unittest.TestCase):
    def run_reader(self, conf, data, sudo=False):
        """conf: /etc/simab-admin.json (None = not installed); data: this user's file (None = none)."""
        with tempfile.TemporaryDirectory() as d:
            if conf is not None:
                Path(d, "conf.json").write_text(json.dumps(conf))
            if data is not None:
                Path(d, getpass.getuser() + ".json").write_text(json.dumps(data))
            code = server.ADMIN_USAGE_PY.replace("/etc/simab-admin.json", d + "/conf.json").replace("/var/lib/simab-admin/", d + "/")
            code = code.replace("def sudoer(me):", "def sudoer(me):\n    return %r\ndef _old(me):" % sudo)
            return json.loads(subprocess.run([sys.executable, "-c", code], capture_output=True, text=True).stdout)

    def test_only_listed_admins_see_it(self):
        me = getpass.getuser()
        r = self.run_reader({"admins": [me]}, {"users": [{"user": "x"}], "generated": 1})
        self.assertTrue(r["admin"] and r["installed"])
        self.assertEqual(r["users"], [{"user": "x"}])
        self.assertEqual(self.run_reader({"admins": ["someone-else"]}, {"users": []}, sudo=True), {"admin": False})

    def test_admin_without_a_file_yet_gets_the_setup_line(self):
        r = self.run_reader({"admins": [getpass.getuser()]}, None)
        self.assertEqual((r["admin"], r["installed"]), (True, False))

    def test_not_installed_yet_only_sudoers_see_the_setup(self):
        self.assertEqual(self.run_reader(None, None, sudo=True)["installed"], False)
        self.assertEqual(self.run_reader(None, None, sudo=False), {"admin": False})

    def test_each_admin_gets_a_file_only_they_can_read(self):
        me = getpass.getuser()
        with tempfile.TemporaryDirectory() as d, mock.patch.object(au.os, "chown") as ch:
            au.write_for(me, {"users": []}, d)
            p = Path(d, me + ".json")
            self.assertEqual(oct(p.stat().st_mode & 0o777), "0o400")
            self.assertEqual(json.loads(p.read_text()), {"users": []})
            self.assertEqual(ch.call_args[0][1], os.getuid())

    def test_route_asks_the_server(self):
        app = mock.Mock()
        app.conf.configured = True
        app.store.settings = {}
        with mock.patch.object(server, "remote_python", return_value={"admin": False}) as rp:
            self.assertEqual(server.App.admin_usage(app), {"admin": False})
        self.assertIs(rp.call_args[0][1], server.ADMIN_USAGE_PY)


if __name__ == "__main__":
    unittest.main()
