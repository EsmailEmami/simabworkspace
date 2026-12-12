"""Shared Claude login on the web version: an admin saves a long-lived token (`claude setup-token`);
users without their own Claude login get it as CLAUDE_CODE_OAUTH_TOKEN when a chat starts."""
import os
import shlex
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

    def test_own_login_wins(self):
        (self.home / ".claude").mkdir()
        (self.home / ".claude" / ".credentials.json").write_text("{}")
        self.assertEqual(self.answer(TOKEN), "tok=")

    def test_installed_app_uses_the_servers_token_file(self):
        self.server_file.write_text(TOKEN + "\n")
        self.assertEqual(self.answer(None), "tok=" + TOKEN)

    def test_own_login_wins_over_the_servers_file(self):
        self.server_file.write_text(TOKEN)
        (self.home / ".claude").mkdir()
        (self.home / ".claude" / ".credentials.json").write_text("{}")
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

    def test_staging_script_writes_a_private_file(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"HOME": t}):
            import json
            import subprocess
            out = subprocess.run([sys.executable, "-c", sw.STDIN_PRELUDE + sw.SERVER_TOKEN_PY, "stage"],
                                 input=b"%d\n" % len(TOKEN) + TOKEN.encode(), capture_output=True, check=True).stdout
            st = json.loads(out)["staged"]
            self.assertEqual(Path(st).read_text(), TOKEN)
            self.assertEqual(os.stat(st).st_mode & 0o777, 0o600)


class SharedLoginBoxInDialog(unittest.TestCase):
    def test_box_is_added_before_the_dialog_opens(self):
        """rows pushed after openModal never reach the page (1.93.0/1.93.1 bug)"""
        js = open(os.path.join(os.path.dirname(__file__), "..", "gui", "static", "app.js"), encoding="utf-8").read()
        opened = js.index("openModal({ title: 'Claude usage'")
        self.assertLess(js.index("rows.push(shared)"), opened)
        self.assertLess(opened, js.index("api('GET', 'shared-login')"))


if __name__ == "__main__":
    unittest.main()
