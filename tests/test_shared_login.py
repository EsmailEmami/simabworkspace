"""Shared Claude login on the web version: an admin saves a long-lived token (`claude setup-token`);
users without their own Claude login get it as CLAUDE_CODE_OAUTH_TOKEN when a chat starts."""
import json
import os
import shlex
import time
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "gui"))
sys.path.insert(0, str(ROOT / "tests"))
import server as sw  # noqa: E402
from test_chat_relay import wait_for  # noqa: E402

TOKEN = "sk-ant-oat01-" + "A" * 40

# a fake Claude that answers every message with the token it got from its environment
ENV_CLAUDE = r'''
import sys, json, os
def out(o):
    sys.stdout.write(json.dumps(o) + "\n"); sys.stdout.flush()
for line in sys.stdin:
    m = json.loads(line)
    if m.get("type") == "control_request" and m["request"]["subtype"] == "initialize":
        out({"type": "control_response", "response": {"subtype": "success", "request_id": m["request_id"], "response": {"commands": []}}})
    elif m.get("type") == "user":
        out({"type": "assistant", "message": {"id": "a", "content": [{"type": "text",
             "text": "tok=" + os.environ.get("CLAUDE_CODE_OAUTH_TOKEN", "")}]}})
        out({"type": "result", "subtype": "success"})
'''


class RelayGetsToken(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.server_file = self.home / "simab-claude-token"          # stands in for /etc/simab-claude-token
        env = mock.patch.dict(os.environ, {"HOME": str(self.home), "SIMAB_CLAUDE_TOKEN_FILE": str(self.server_file)})
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("CLAUDE_CODE_OAUTH_TOKEN", None)
        os.environ.pop("ANTHROPIC_API_KEY", None)

    def answer(self, token):
        script = f"exec {shlex.quote(sys.executable)} -c {shlex.quote(ENV_CLAUDE)}"

        def make_argv(mode, model, resume, effort="", relay=None, auth=False):
            return ["sh", "-c", sw.chat_relay_command(relay[0], relay[1], relay[2], script, relay[3] if len(relay) > 3 else "",
                                                      auth=auth)]
        built = {"make_argv": make_argv, "cwd": str(self.home), "title": "Claude · p", "resume": "", "mode": "default",
                 "model": "", "relay": "0123456789abcdef", "spec": {"kind": "chat", "project": "p", "where": "server"}}
        if token is not None:
            built["auth"] = lambda: token
        s = sw.ChatSession("c1", built)
        s.start()
        self.addCleanup(s.kill)
        self.assertTrue(wait_for(lambda: s.init is not None))
        s.handle({"t": "send", "content": "hi"})
        texts = lambda: [b["text"] for e in s.events if e.get("type") == "assistant" for b in e["message"]["content"]]
        self.assertTrue(wait_for(lambda: texts()))
        return texts()[0]

    def test_user_without_login_gets_shared_token(self):
        self.assertEqual(self.answer(TOKEN), "tok=" + TOKEN)

    def creds(self, expires):
        (self.home / ".claude").mkdir(exist_ok=True)
        (self.home / ".claude" / ".credentials.json").write_text(
            json.dumps({"claudeAiOauth": {"accessToken": "a", "expiresAt": int(expires * 1000)}}))

    def choose(self, use):
        (self.home / ".config" / "simabworkspace").mkdir(parents=True, exist_ok=True)
        (self.home / ".config" / "simabworkspace" / "claude-login").write_text(use)

    def test_own_login_wins(self):
        self.creds(time.time() + 3600)
        self.assertEqual(self.answer(TOKEN), "tok=")

    def test_auto_with_an_expired_own_login_uses_the_shared_one(self):
        self.server_file.write_text(TOKEN)
        self.creds(time.time() - 60)
        self.assertEqual(self.answer(None), "tok=" + TOKEN)

    def test_user_picks_shared_over_a_live_own_login(self):
        self.server_file.write_text(TOKEN)
        self.creds(time.time() + 3600)
        self.choose("shared")
        self.assertEqual(self.answer(None), "tok=" + TOKEN)

    def test_user_picks_own_even_without_a_live_one(self):
        self.server_file.write_text(TOKEN)
        self.choose("own")
        self.assertEqual(self.answer(TOKEN), "tok=")

    def test_installed_app_uses_the_servers_token_file(self):
        self.server_file.write_text(TOKEN + "\n")
        self.assertEqual(self.answer(None), "tok=" + TOKEN)

    def test_own_login_wins_over_the_servers_file(self):
        self.server_file.write_text(TOKEN)
        self.creds(time.time() + 3600)
        self.assertEqual(self.answer(None), "tok=")

    def test_no_shared_token_no_extra_line(self):
        self.assertEqual(self.answer(None), "tok=")
        self.assertEqual(self.answer(""), "tok=")

    def test_token_never_on_the_command_line(self):
        self.assertNotIn(TOKEN, sw.chat_relay_command("start", "a" * 16, 0, "x", auth=True))
        self.assertTrue(sw.chat_relay_command("start", "a" * 16, 0, "x", auth=True).startswith("SW_AUTH=1;"))
        self.assertFalse(sw.chat_relay_command("start", "a" * 16, 0, "x").startswith("SW_AUTH"))
        self.assertFalse(sw.chat_relay_command("attach", "a" * 16, 0, "x", auth=True).startswith("SW_AUTH"))
        self.assertTrue(sw.chat_relay_command("start", "a" * 16, 0, "x", installed=True, auth=True).startswith("SW_AUTH=1;"))


class SharedLoginSetting(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.gate = sw.WebGate(Path(self.tmp.name) / "web", ["127.0.0.1:22"], verify=lambda c, pw: None, start_loops=False)
        self.addCleanup(self.gate.shutdown)
        keygen = mock.patch.object(sw, "ensure_ssh_key", lambda p: None)
        keygen.start()
        self.addCleanup(keygen.stop)

    def app(self, user, admin):
        a = self.gate.app_for(self.gate.login("1.2.3.4", {"host": "127.0.0.1", "port": "22", "user": user, "password": "x"}))
        a.admin_usage = lambda: {"admin": admin}
        return a

    def test_admin_sets_others_use_it(self):
        esi, ali = self.app("esi", True), self.app("ali", False)
        self.assertEqual(ali.shared_login()["on"], False)
        self.assertEqual(ali.chat_auth(ali.conf)(), "")         # read when each chat starts
        with self.assertRaises(sw.ApiError) as e:
            ali.shared_login({"token": TOKEN})
        self.assertEqual(e.exception.status, 403)
        with self.assertRaises(sw.ApiError):
            esi.shared_login({"token": "not a token"})
        r = esi.shared_login({"token": TOKEN})
        self.assertTrue(r["on"] and r["admin"])
        self.assertEqual(r["by"], "esi")
        g = ali.shared_login()
        self.assertTrue(g["on"])
        self.assertFalse(g["admin"])
        self.assertNotIn(TOKEN, repr(g))                       # the token never goes back to a browser
        self.assertEqual(ali.chat_auth(ali.conf)(), TOKEN)
        other = ali.conf.with_endpoint("ali", "10.0.0.9", "22")
        self.assertIsNone(ali.chat_auth(other))                # never sent to another server
        esi.shared_login({"token": ""})                        # removed
        self.assertFalse(ali.shared_login()["on"])
        self.assertEqual(ali.chat_auth(ali.conf)(), "")

    def test_installed_app_sets_it_on_the_server_with_one_sudo_line(self):
        with tempfile.TemporaryDirectory() as t:
            app = sw.App(sw.Store(Path(t) / "simab.db"), sw.ServerConf("esi", "127.0.0.1", "22", ""))
            self.assertIsNone(app.chat_auth(app.conf))                 # the relay reads the server's file itself
            calls = []

            def rp(conf, code, args, multiplex=True, timeout=30, stdin=None):
                calls.append((args, stdin))
                return {"on": False, "staged": "/home/esi/.config/simabworkspace/claude-token"} if args == ["stage"] else {"on": False}
            app.admin_usage = lambda: {"admin": True}
            with mock.patch.object(sw, "remote_python", rp):
                g = app.shared_login()
                self.assertEqual((g["server"], g["on"], g["admin"]), (True, False, True))
                r = app.shared_login({"token": TOKEN})
                self.assertEqual(calls[-1], (["stage"], TOKEN.encode()))    # over stdin, never the command line
                self.assertNotIn(TOKEN, r["command"])
                self.assertIn("sudo install -o root -g root -m 644 /home/esi/.config/simabworkspace/claude-token /etc/simab-claude-token", r["command"])
                self.assertEqual(app.shared_login({"token": ""})["command"], "sudo rm -f /etc/simab-claude-token")
                with self.assertRaises(sw.ApiError):
                    app.shared_login({"token": "nope"})
                app.admin_usage = lambda: {"admin": False}
                with self.assertRaises(sw.ApiError) as e:
                    app.shared_login({"token": TOKEN})
                self.assertEqual(e.exception.status, 403)

    def test_script_reports_own_login_and_keeps_the_choice(self):
        import subprocess
        with tempfile.TemporaryDirectory() as t:
            env = {k: v for k, v in os.environ.items() if k not in ("ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN")}
            env["HOME"] = t
            run = lambda *a: json.loads(subprocess.run([sys.executable, "-c", sw.SERVER_TOKEN_PY, *a], env=env,
                                                       capture_output=True, check=True).stdout)
            self.assertEqual((run()["own"], run()["pref"]), ("", "auto"))
            os.makedirs(os.path.join(t, ".claude"))
            with open(os.path.join(t, ".claude", ".credentials.json"), "w") as f:
                json.dump({"claudeAiOauth": {"accessToken": "a", "expiresAt": int((time.time() - 60) * 1000)}}, f)
            self.assertEqual(run()["own"], "expired")
            self.assertEqual(run("use", "shared")["pref"], "shared")
            self.assertEqual(run()["pref"], "shared")
            self.assertEqual(run("use", "bogus")["pref"], "shared")

    def test_which_login_chats_use(self):
        with tempfile.TemporaryDirectory() as t:
            app = sw.App(sw.Store(Path(t) / "simab.db"), sw.ServerConf("esi", "127.0.0.1", "22", ""))
            u = lambda on, own, pref: app._login_use(False, r={"on": on, "own": own, "pref": pref})["using"]
            self.assertEqual(u(True, "live", "auto"), "own")
            self.assertEqual(u(True, "expired", "auto"), "shared")
            self.assertEqual(u(True, "live", "shared"), "shared")
            self.assertEqual(u(True, "expired", "own"), "own")
            self.assertEqual(u(False, "", "shared"), "none")
            self.assertEqual(u(False, "live", "shared"), "own")
            seen = []
            app.admin_usage = lambda: {"admin": False}
            with mock.patch.object(sw, "remote_python", lambda c, code, args, **k: seen.append(args) or {"on": True, "own": "live", "pref": "shared"}):
                r = app.shared_login({"use": "shared"})               # any user, not only admins
                self.assertEqual((seen[-1], r["using"]), (["use", "shared"], "shared"))
                with self.assertRaises(sw.ApiError):
                    app.shared_login({"use": "x"})

    def test_staging_script_writes_a_private_file(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"HOME": t}):
            import json
            import subprocess
            out = subprocess.run([sys.executable, "-c", sw.STDIN_PRELUDE + sw.SERVER_TOKEN_PY, "stage"],
                                 input=b"%d\n" % len(TOKEN) + TOKEN.encode(), capture_output=True, check=True).stdout
            st = json.loads(out)["staged"]
            self.assertEqual(Path(st).read_text(), TOKEN)
            self.assertEqual(os.stat(st).st_mode & 0o777, 0o600)


class CodexSharedLogin(unittest.TestCase):
    def test_api_checks_admin_before_every_action(self):
        app = mock.Mock(conf=sw.ServerConf("user", "server"))
        with mock.patch.object(sw, "remote_python", return_value={"state": "login"}) as run:
            app.admin_usage.return_value = {"admin": False}
            for action in ("status", "start", "poll"):
                with self.assertRaises(sw.ApiError) as err:
                    sw.App.codex_shared_login(app, action)
                self.assertEqual(err.exception.status, 403)
            run.assert_not_called()
            app.admin_usage.return_value = {"admin": True}
            app.store.settings = {}
            with self.assertRaises(sw.ApiError):
                sw.App.codex_shared_login(app, "logout")
            self.assertEqual(sw.App.codex_shared_login(app, "start"), {"state": "login"})
            self.assertEqual(run.call_args.args[2], ["start"])

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux SSH helper")
    def test_device_login_stages_credentials_and_preserves_old_on_failure(self):
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cli = root / "codex"
            auth = root / "auth.json"
            auth.write_text("old")
            script = sw.CODEX_SHARED_PY.replace("/var/lib/codex-login/shared", tmp).replace(
                "/usr/local/bin/codex", str(cli)).replace("os.path.ismount(root)", "True")
            def call(action):
                raw = subprocess.check_output([sys.executable, "-c", script, action],
                                              env=dict(os.environ, HOME=tmp), timeout=5)
                self.assertNotIn(b"secret", raw)
                return json.loads(raw)
            for success in (False, True):
                cli.write_text("""#!/usr/bin/env python3
import os, sys, json, time
from pathlib import Path
if sys.argv[1] == "app-server":
    for line in sys.stdin:
        msg = json.loads(line)
        if "id" in msg:
            print(json.dumps({"id":msg["id"], "result":{"account":{"type":"chatgpt"}}}), flush=True)
    sys.exit()
print("  ABCD-12345", flush=True)
time.sleep(0.6)
Path(os.environ["CODEX_HOME"], "auth.json").write_text(json.dumps({"auth_mode":"chatgpt","tokens":{"refresh_token":"secret"}}))
sys.exit(%d)
""" % (0 if success else 1))
                cli.chmod(0o700)
                self.assertEqual(call("start")["state"], "pending")
                time.sleep(.15)
                self.assertEqual(call("start").get("code"), "ABCD-12345")
                self.assertEqual(auth.read_text(), "old")
                for _ in range(30):
                    result = call("poll")
                    if result["state"] != "pending":
                        break
                    time.sleep(.08)
                self.assertEqual(result["state"], "connected" if success else "failed")
                if not success:
                    self.assertEqual(auth.read_text(), "old")
            self.assertIn("secret", auth.read_text())


class SharedLoginBoxInDialog(unittest.TestCase):
    def test_card_sits_in_settings_claude_tab(self):
        """both Settings bodies (web + installed app) carry the card right under the Claude tab; Claude usage no longer does"""
        js = open(os.path.join(os.path.dirname(__file__), "..", "gui", "static", "app.js"), encoding="utf-8").read()
        self.assertEqual(js.count("...sharedPages,"), 2)
        pages = js[js.index("var sharedPages ="):js.index("var sharing = page(")]
        self.assertLess(pages.index("page('Claude'"), pages.index("claudeLogin),"))
        self.assertLess(pages.index("claudeLogin),"), pages.index("page('Codex'"))
        self.assertIn("access: claudeLogin.admin", pages)
        usage = js[js.index("function usageDialog"):js.index("function codexAdminCard")]
        self.assertNotIn("shared-login", usage)


if __name__ == "__main__":
    unittest.main()
