"""Builds on the user's own computer: onpc on the server → ssh -R socket → the app → a shell here."""
import io
import json
import shutil
import os
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "gui"))
import server as sw  # noqa: E402


def wait_for(fn, t=10):
    end = time.time() + t
    while time.time() < end:
        if fn():
            return True
        time.sleep(0.05)
    return False


class Rules(unittest.TestCase):
    def cfg(self, **kw):
        c = dict(sw.PC_DEFAULT)
        c.update(kw)
        return c

    def test_dev_server_urls_one_per_port(self):
        out = ("API on https://localhost:6000/api/v1\nlistening http://0.0.0.0:6000\n"
               "panel: http://localhost:6001.\nsee http://127.0.0.1:6000/x and http://[::]:6002/")
        urls = sw.pc_urls(out)
        self.assertEqual(urls, ["https://localhost:6000/api/v1", "http://localhost:6001", "http://localhost:6002"])
        self.assertEqual(sw.pc_urls("again http://localhost:6001/ and http://localhost:7000", urls)[3:], ["http://localhost:7000"])
        self.assertEqual(len(sw.pc_urls(" ".join(f"http://localhost:{p}" for p in range(5000, 5020)))), 8)

    def test_segments_keep_redirects(self):
        self.assertEqual(sw.pc_segments("npm ci && npm run build 2>&1 | tail -5; echo ok"),
                         ["npm ci", "npm run build 2>&1", "tail -5", "echo ok"])

    def test_deny_list_always_asks(self):
        v, why = sw.pc_decide(self.cfg(mode="all"), "web", "npm run build && git push origin", {}, 0)
        self.assertEqual(v, "ask", "the user may allow it (2026-11-22)")
        self.assertIn("git push origin", why)
        v, why = sw.pc_decide(self.cfg(mode="new", always={"web": ["rm -rf /x"]}), "web", "rm -rf /x", {"web": 9e9}, 0)
        self.assertEqual((v, bool(why)), ("ask", True), "no Always / 1 hour skips the deny list")
        self.assertEqual(sw.pc_decide(self.cfg(mode="all"), "web", "rm -rf build", {}, 0)[0], "allow")

    def test_modes(self):
        self.assertEqual(sw.pc_decide(self.cfg(mode="all"), "web", "npm test", {}, 0)[0], "allow")
        self.assertEqual(sw.pc_decide(self.cfg(mode="new"), "web", "npm test", {}, 0)[0], "ask")
        self.assertEqual(sw.PC_DEFAULT["mode"], "chat", "like the chat by default")
        self.assertEqual(sw.pc_decide(self.cfg(mode="chat"), "web", "npm test", {}, 0)[0], "ask", "the window decides by the chat's mode")
        self.assertEqual(sw.pc_decide(self.cfg(mode="chat", always={"web": ["npm test"]}), "web", "npm test", {}, 0)[0], "allow")
        c = self.cfg(mode="new", allow=["npm run *", "ng build*"])
        self.assertEqual(sw.pc_decide(c, "web", "npm run lint && ng build --prod", {}, 0)[0], "allow")
        self.assertEqual(sw.pc_decide(c, "web", "npm run lint && rm x", {}, 0)[0], "ask", "every part must be allowed")
        c = self.cfg(mode="new", always={"web": ["npm test"]})
        self.assertEqual(sw.pc_decide(c, "web", "npm test", {}, 0)[0], "allow")
        self.assertEqual(sw.pc_decide(c, "api", "npm test", {}, 0)[0], "ask", "remembered per project")
        self.assertEqual(sw.pc_decide(self.cfg(mode="new"), "web", "x", {"web": 100}, 50)[0], "allow", "allowed for an hour")
        self.assertEqual(sw.pc_decide(self.cfg(mode="new"), "web", "x", {"web": 100}, 150)[0], "ask", "the hour is over")
        c = self.cfg(mode="every", allow=["*"], always={"web": ["x"]})
        self.assertEqual(sw.pc_decide(c, "web", "x", {"web": 9e9}, 0)[0], "ask", "every time means every time")

    def test_allowed_projects(self):
        v, why = sw.pc_decide(self.cfg(mode="all", projects=["web"]), "api", "go test", {}, 0)
        self.assertEqual(v, "deny")
        self.assertIn("api", why)

    def test_link_argv(self):
        a = sw.pc_link_argv(sw.ServerConf("esi", "h", 22), "/home/esi/.cache/simabworkspace/pc/abc.sock", 15550)
        self.assertIn("-R", a)
        self.assertEqual(a[a.index("-R") + 1], "/home/esi/.cache/simabworkspace/pc/abc.sock:127.0.0.1:15550")
        self.assertIn("StreamLocalBindUnlink=yes", a)
        self.assertNotIn("ExitOnForwardFailure=yes", a, "a failing RemoteForward of ~/.ssh/config must not end our link")
        self.assertNotIn("ClearAllForwardings=yes", a)


class ServerScripts(unittest.TestCase):
    """PC_SETUP_PY / PC_ADMIN_PY / onpc --hint run on the server: here with a fake HOME."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = self.tmp.name
        os.makedirs(os.path.join(self.home, "proj", "web"))
        self.env = dict(os.environ, HOME=self.home)

    def tearDown(self):
        self.tmp.cleanup()

    def py(self, code, args, stdin=b"", cwd=None):
        r = subprocess.run([sys.executable, "-c", code] + args, input=stdin, capture_output=True, env=self.env, cwd=cwd, timeout=20)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.decode()

    def test_check_requires_a_reply_from_the_computer(self):
        d = Path(self.home) / ".cache/simabworkspace/pc"
        d.mkdir(parents=True)
        (d / "abc.json").write_text(json.dumps({"port": 1234, "secret": "test-key"}))
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(str(d / "abc.sock"))
            listener.listen()
            requests = []
            def reply(body):
                with listener.accept()[0] as c:
                    requests.append(c.recv(4096))
                    if body:
                        c.sendall(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n" + body)
            for body, expected in [(b"", False), (b"{}", False), (b'{"open":[]}', True)]:
                thread = threading.Thread(target=reply, args=(body,), daemon=True)
                thread.start()
                result = json.loads(self.py(sw.PC_ADMIN_PY, ["check", "abc"]))
                thread.join(2)
                self.assertEqual(result["devices"], [{"id": "abc", "online": expected}])
                self.assertIn(b"X-PC: test-key", requests[-1])

    def test_setup_reuses_only_identical_helper(self):
        data = {"onpc_sha256": sw.hashlib.sha256(sw.ONPC_PY.encode()).hexdigest()}
        def run():
            return json.loads(self.py(sw.PC_SETUP_PY, [], json.dumps(data).encode()))
        self.assertTrue(run()["need_onpc"])
        data["onpc"] = sw.ONPC_PY
        self.assertIn("dir", run())
        del data["onpc"]
        self.assertIn("dir", run())
        (Path(self.home) / ".local/bin/onpc").write_text("older")
        self.assertTrue(run()["need_onpc"])

    def test_setup_does_not_probe_disconnected_mount(self):
        guard = """import os
original = os.path.realpath
def checked(path):
    assert ".simab-mnt" not in path, path
    return original(path)
os.path.realpath = checked
"""
        data = {"paths": {"local": "~/.simab-mnt/project", "normal": "~/proj"}}
        out = json.loads(self.py(guard + sw.PC_SETUP_PY, [], json.dumps(data).encode()))
        self.assertEqual(out["real"]["local"], os.path.join(self.home, ".simab-mnt/project"))
        self.assertEqual(out["real"]["normal"], os.path.realpath(os.path.join(self.home, "proj")))

        listing = json.loads(self.py(guard + sw.PC_ADMIN_PY, ["list"], json.dumps(data).encode()))
        self.assertIn("local", listing["builds"])

    def test_sftp_releases_stuck_channel_when_socket_is_replaced(self):
        d = Path(self.home) / ".cache/simabworkspace/pc"
        d.mkdir(parents=True)
        (d / "abc.json").write_text(json.dumps({"id": "abc", "port": 1234, "secret": "key"}))
        path = str(d / "abc.sock")
        with socket.socket(socket.AF_UNIX) as old, socket.socket(socket.AF_UNIX) as new:
            old.bind(path)
            old.listen()
            old.settimeout(4)
            with subprocess.Popen([sys.executable, "-c", sw.ONPC_PY, "--sftp", "abc", "proj"],
                                  stdin=subprocess.PIPE, env=self.env) as proc:
                try:
                    with old.accept()[0] as c:
                        c.settimeout(3)
                        self.assertIn(b"/pc/sftp", c.recv(4096))
                        c.sendall(b"HTTP/1.1 200 OK\r\n\r\n")
                        os.unlink(path)
                        new.bind(path)
                        new.listen()
                        self.assertEqual(proc.wait(timeout=9), 255)
                finally:
                    proc.kill()

    def test_sftp_reset_exits_with_stdin_open(self):
        code = """__name__ = 'test'
""" + sw.ONPC_PY + """
import io
class Broken:
    def settimeout(self, value): pass
    def sendall(self, data): pass
    def makefile(self, *args, **kwargs): return io.BytesIO(b'HTTP/1.1 200 OK\\r\\n\\r\\n')
    def recv(self, size): raise ConnectionResetError()
load = lambda *args: {}
reach = lambda d: Broken()
sftp('abc', 'project')
"""
        with subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, env=self.env) as proc:
            try:
                self.assertEqual(proc.wait(timeout=5), 255)
            finally:
                proc.kill()

    def test_setup_list_builds_remove(self):
        dev = {"id": "abcdef012345", "name": "laptop", "os": "windows", "port": 1, "secret": "s" * 40, "since": 5}
        stale = os.path.join(self.home, ".cache/simabworkspace/pc", dev["id"] + ".sock")
        os.makedirs(os.path.dirname(stale))
        socket.socket(socket.AF_UNIX).bind(stale)            # left by the last link: sshd would refuse to bind it again
        out = json.loads(self.py(sw.PC_SETUP_PY, [], json.dumps({"onpc": sw.ONPC_PY, "device": dev, "paths": {"p": "~/proj"}}).encode()))
        d = os.path.join(self.home, ".cache/simabworkspace/pc")
        self.assertEqual(out["dir"], d)
        self.assertEqual(out["real"], {"p": os.path.realpath(os.path.join(self.home, "proj"))})
        self.assertEqual(stat.S_IMODE(os.stat(d).st_mode), 0o700, "only this server user")
        self.assertFalse(os.path.exists(stale), "the old socket is removed before ssh -R binds it again")
        self.assertEqual(stat.S_IMODE(os.stat(os.path.join(d, dev["id"] + ".json")).st_mode), 0o600, "the secret is in it")
        onpc = os.path.join(self.home, ".local/bin/onpc")
        self.assertEqual(stat.S_IMODE(os.stat(onpc).st_mode), 0o755)
        lst = json.loads(self.py(sw.PC_ADMIN_PY, ["list"], json.dumps({"paths": {"p": "~/proj"}}).encode()))
        self.assertEqual(lst["devices"][0]["name"], "laptop")
        self.assertFalse(lst["devices"][0]["online"])
        self.assertNotIn("secret", lst["devices"][0])
        self.assertEqual(lst["builds"], {"p": "server"})
        # builds on the computers → onpc --hint says so inside the project, not elsewhere
        self.py(sw.PC_ADMIN_PY, ["builds", "~/proj", "computers"])
        lst = json.loads(self.py(sw.PC_ADMIN_PY, ["list"], json.dumps({"paths": {"p": "~/proj"}}).encode()))
        self.assertEqual(lst["builds"], {"p": "computers"})
        hint = subprocess.run([sys.executable, onpc, "--hint"], cwd=os.path.join(self.home, "proj", "web"),
                              env=self.env, capture_output=True, timeout=10).stdout.decode()
        self.assertEqual(hint, sw.PC_HINT)
        loc = subprocess.run([sys.executable, onpc, "--local"], cwd=os.path.join(self.home, "proj", "web"),
                             env=self.env, capture_output=True, timeout=10)
        self.assertEqual(loc.returncode, 0)
        self.assertIn("--hook", json.loads(loc.stdout)["hooks"]["PreToolUse"][0]["hooks"][0]["command"],
                      "My computers: every Bash command goes to the computer too (no mount needed)")
        self.assertEqual(subprocess.run([sys.executable, onpc, "--hint"], cwd=self.home, env=self.env,
                                        capture_output=True, timeout=10).stdout, b"")
        self.py(sw.PC_ADMIN_PY, ["builds", "~/proj", "computers", "abcdef012345"])
        self.assertEqual(json.loads(self.py(sw.PC_ADMIN_PY, ["list"], json.dumps({"paths": {"p": "~/proj"}}).encode()))["pins"],
                         {"p": "abcdef012345"}, "tied to one computer")
        self.py(sw.PC_ADMIN_PY, ["builds", "~/proj", "server"])
        self.assertEqual(json.loads(self.py(sw.PC_ADMIN_PY, ["list"], json.dumps({"paths": {"p": "~/proj"}}).encode()))["pins"], {})
        self.assertEqual(json.loads(self.py(sw.PC_ADMIN_PY, ["list"], b"{}"))["builds"], {})
        self.py(sw.PC_ADMIN_PY, ["remove", dev["id"]])
        self.assertEqual(json.loads(self.py(sw.PC_ADMIN_PY, ["list"], b"{}"))["devices"], [])

    def test_chat_gets_the_hint_only_with_onpc(self):
        fake = os.path.join(self.home, ".local/bin")
        os.makedirs(fake)
        script = sw.chat_remote_script(os.path.join(self.home, "proj"), "printf '[%s]'", ["--x"])
        env = dict(self.env, SHELL="/bin/sh")
        out = subprocess.run(["sh", "-c", script], env=env, capture_output=True, timeout=20).stdout.decode()
        self.assertEqual(out, "[--x]", "no onpc → no extra prompt")
        with open(os.path.join(fake, "onpc"), "w") as f:
            f.write("#!/bin/sh\n[ \"$1\" = --hint ] && printf 'use onpc'\n")
        os.chmod(os.path.join(fake, "onpc"), 0o755)
        out = subprocess.run(["sh", "-c", script], env=env, capture_output=True, timeout=20).stdout.decode()
        self.assertEqual(out, "[--x][--append-system-prompt][use onpc]")
        # the chat's relay key reaches the commands Claude runs (onpc sends it: the question goes to that chat)
        script = sw.chat_remote_script(os.path.join(self.home, "proj"), "printenv SIMAB_CHAT; true", [], "0123456789abcdef")
        out = subprocess.run(["sh", "-c", script], env=env, capture_output=True, timeout=20).stdout.decode()
        self.assertEqual(out, "0123456789abcdef\n")
        script = sw.chat_remote_script(os.path.join(self.home, "proj"), "printenv SIMAB_CHAT; true", [], "x; rm -rf ~")
        self.assertNotIn("rm -rf", script, "only a real relay key")

    def test_default_and_chat_computers_are_written_by_admin(self):
        self.py(sw.PC_ADMIN_PY, ["default", "abcdef012345"])
        self.assertEqual(json.loads(self.py(sw.PC_ADMIN_PY, ["list"], b"{}"))["default"], "abcdef012345")
        self.py(sw.PC_ADMIN_PY, ["default", ""])
        self.assertEqual(json.loads(self.py(sw.PC_ADMIN_PY, ["list"], b"{}"))["default"], "")
        self.py(sw.PC_ADMIN_PY, ["chatpin", "00112233445566aa", "abcdef012345"])
        self.py(sw.PC_ADMIN_PY, ["chatpin", "00112233445566bb", ""])
        self.assertEqual(json.loads(Path(self.home, ".cache/simabworkspace/pc/chatpins.json").read_text()),
                         {"00112233445566aa": "abcdef012345", "00112233445566bb": ""})
        self.py(sw.PC_ADMIN_PY, ["chatpin", "00112233445566bb", "server"])
        self.assertEqual(json.loads(self.py(sw.PC_ADMIN_PY, ["list"], b"{}"))["chats"],
                         {"00112233445566aa": "abcdef012345", "00112233445566bb": "server"}, "every device shows the same choice")
        self.assertIn("SIMAB_PC=server;", sw.chat_remote_script("/p", "claude", [], "", "server"))
        self.assertNotIn("rm -rf", sw.chat_remote_script("/p", "claude", [], "", "server; rm -rf ~"))

    def test_a_chat_choice_is_sent_again_on_a_weak_line(self):
        import types
        calls, logs = [], []

        def fake(conf, code, args, **kw):
            calls.append(args)
            if len(calls) < 3:
                raise sw.ApiError(502, "timed out")
        s = types.SimpleNamespace(spec={}, session_id="", relay_key="k", built={"conf": object()}, pc_n=0,
                                  pc_lock=threading.Lock(), on_change=None, _log=logs.append)
        with mock.patch.object(sw, "remote_python", fake), mock.patch.object(sw, "PC_TELL_WAITS", (0, 0, 0)):
            sw.ChatSession.set_pc(s, "server")
            self.assertTrue(wait_for(lambda: len(calls) == 3))
        self.assertEqual((s.spec["pc"], calls[-1]), ("server", ["chatpin", "k", "server"]))
        calls.clear()
        with mock.patch.object(sw, "remote_python", fake), mock.patch.object(sw, "PC_TELL_WAITS", (0, 0)):
            sw.ChatSession.set_pc(s, "")
            self.assertTrue(wait_for(lambda: any(e["type"] == "_error" for e in logs)), "never silently")

    def test_chat_prefers_the_computer_it_was_opened_on(self):
        s = sw.chat_remote_script("~/p", "claude", [], "00112233445566aa", "", "abcdef012345")
        self.assertIn("SIMAB_PREFER=abcdef012345; export SIMAB_PREFER;", s)
        self.assertNotIn("SIMAB_PC=", s, "a preference, not a choice: another one runs it while this one is off")
        self.assertNotIn("SIMAB_PREFER", sw.chat_remote_script("~/p", "claude", [], "", "", "bad;rm"))
        g = {}
        src = sw.ONPC_PY
        exec(src[src.index("def first_here"):src.index("CHOSEN = ")], dict(os=os), g)
        devs = [{"id": "a"}, {"id": "b"}, {"id": "c"}]
        with mock.patch.dict(os.environ, {"SIMAB_PREFER": "b"}):
            self.assertEqual([d["id"] for d in g["first_here"](devs)], ["b", "a", "c"])
        with mock.patch.dict(os.environ, {"SIMAB_PREFER": ""}):
            self.assertEqual(g["first_here"](devs), devs)

    def test_chat_passes_its_computer_to_claude(self):
        s = sw.chat_remote_script("~/p", "claude", [], "00112233445566aa", "abcdef012345")
        self.assertIn("SIMAB_PC=abcdef012345; export SIMAB_PC;", s)
        self.assertNotIn("SIMAB_PC", sw.chat_remote_script("~/p", "claude", [], "00112233445566aa", "bad;rm"))
        st = sw.Store(Path(self.home) / "gui.json")
        st.set_chat_pc("p", "c1", "abcdef012345")
        self.assertEqual(st.data["projects"]["p"]["chatPc"], {"c1": "abcdef012345"})
        st.set_chat_pc("p", "c1", "")
        self.assertEqual(st.data["projects"]["p"]["chatPc"], {})


class Forwarder(threading.Thread):
    """Stands in for `ssh -R`: unix socket on the "server" → the app's TCP port."""

    def __init__(self, path, port):
        super().__init__(daemon=True)
        self.path, self.port = path, port
        self.srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.srv.bind(path)
        self.srv.listen(8)

    def run(self):
        while True:
            try:
                a, _ = self.srv.accept()
            except OSError:
                return
            b = socket.create_connection(("127.0.0.1", self.port))
            for x, y in ((a, b), (b, a)):
                threading.Thread(target=self.pipe, args=(x, y), daemon=True).start()

    @staticmethod
    def pipe(x, y):
        try:
            while True:
                d = x.recv(65536)
                if not d:
                    break
                y.sendall(d)
        except OSError:
            pass
        for s in (y,):
            try:
                s.shutdown(socket.SHUT_WR)
            except OSError:
                pass

    def close(self):
        self.srv.close()
        os.unlink(self.path)


class EndToEnd(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = self.tmp.name
        self.envp = mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t, "SHELL": "/bin/sh"})
        self.envp.start()
        self.home = os.path.join(t, "server-home")             # the server user's home
        self.srv_dir = os.path.join(self.home, "proj")
        os.makedirs(os.path.join(self.srv_dir, "web"))
        self.local = os.path.join(t, "laptop", "proj")        # the synced copy on this computer
        os.makedirs(os.path.join(self.local, "web"))
        self.store = sw.Store(Path(t) / "gui.json")
        self.app = sw.App(self.store, sw.ServerConf("esi", "h"))
        self.httpd = sw.make_server(self.app, 0)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        proj = {"name": "proj", "remote": "~/proj", "local": self.local, "localExists": True, "source": "manual"}
        self.pp = mock.patch.object(self.app, "projects", return_value=[proj])
        self.pp.start()
        hub = self.hub = self.app.pc
        hub.home = self.home
        c = hub.cfg()
        self.store.db.put("pc", dict(c, on=True, mode="all"))
        # what the setup script puts on the server
        self.pcdir = os.path.join(self.home, ".cache/simabworkspace/pc")
        os.makedirs(self.pcdir)
        self.onpc_file = os.path.join(self.home, "onpc")
        Path(self.onpc_file).write_text(sw.ONPC_PY)
        Path(self.pcdir, c["id"] + ".json").write_text(json.dumps(
            {"id": c["id"], "name": "laptop", "os": "linux", "port": self.app.port, "secret": c["secret"], "since": 1}))
        self.fwd = Forwarder(os.path.join(self.pcdir, c["id"] + ".sock"), self.app.port)
        self.fwd.start()

    def tearDown(self):
        try:
            self.fwd.close()
        except OSError:
            pass
        self.pp.stop()
        self.httpd.shutdown()
        self.httpd.server_close()
        self.envp.stop()
        self.tmp.cleanup()

    def test_synced_codex_mcp_run(self):
        def call(device):
            messages = [{"id": 1, "method": "tools/list"}, {"id": 2, "method": "tools/call",
                         "params": {"name": "Run", "arguments": {"command": "pwd"}}}]
            result = subprocess.run([sys.executable, self.onpc_file, "--mcp-serve", "--codex", "--sync", device],
                                    cwd=self.srv_dir, env=dict(os.environ, HOME=self.home), text=True,
                                    input="".join(json.dumps(m) + "\n" for m in messages),
                                    capture_output=True, check=True, timeout=15)
            replies = {r["id"]: r["result"] for r in map(json.loads, result.stdout.splitlines())}
            self.assertEqual([t["name"] for t in replies[1]["tools"]], ["Run"])
            return replies[2]
        reply = call(self.hub.cfg()["id"])
        self.assertFalse(reply["isError"], reply)
        self.assertEqual(reply["content"][0]["text"].strip(), self.local)
        self.assertTrue(call("deadbeef0000")["isError"])

    def onpc_proc(self, *args, cwd=None, chat="", env=None):
        return subprocess.Popen([sys.executable, self.onpc_file] + list(args), cwd=cwd or os.path.join(self.srv_dir, "web"),
                                env=dict({k: v for k, v in os.environ.items() if k not in ("SIMAB_PREFER", "SIMAB_PC")},
                                         HOME=self.home, SIMAB_CHAT=chat, **(env or {})),   # never this session's own computer
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def onpc(self, *args, cwd=None, chat="", env=None):
        p = self.onpc_proc(*args, cwd=cwd, chat=chat, env=env)
        out, err = p.communicate(timeout=30)
        return p.returncode, out.decode(), err.decode()

    def setcfg(self, **kw):
        self.store.db.put("pc", dict(self.hub.cfg(), **kw))

    def bridge(self, *args, stdin=None):
        r = subprocess.run([sys.executable, "-c", sw.PC_BRIDGE_PY] + list(args), env=dict(os.environ, HOME=self.home),
                           input=stdin, capture_output=True, timeout=20)
        self.assertEqual(r.returncode, 0, r.stderr)
        return json.loads(r.stdout)

    def unlock(self):
        """Phone access on (this computer's own MFA key) + an unlock through the bridge → {dev: token}."""
        key = self.hub.mfa_setup("Phone")["secret"]
        step = int(time.time() // 30)
        self.hub.mfa_add(sw.totp_code(key, step - 1))
        dev = self.hub.cfg()["id"]
        r = self.bridge("call", dev, json.dumps({"op": "unlock", "code": sw.totp_code(key, step), "by": "Chrome on Android"}))
        self.assertIn("token", r, r)
        return {dev: r["token"]}

    def test_run_waits_for_authenticated_ready_before_sending_body(self):
        card = Path(self.pcdir, self.hub.cfg()["id"] + ".json")
        card.write_text(json.dumps(dict(json.loads(card.read_text()), runReady=True)))
        self.assertEqual(self.onpc("printf ready"), (0, "ready", ""))
        self.assertEqual(len(self.hub.runs), 1)
        card.write_text(json.dumps(dict(json.loads(card.read_text()), secret="wrong")))
        code, _, err = self.onpc("printf forbidden")
        self.assertEqual(code, 126, err)
        self.assertEqual(len(self.hub.runs), 1)

    def test_runs_in_the_synced_copy_with_output_and_exit_code(self):
        code, out, err = self.onpc("pwd; echo out; echo err >&2; exit 3")
        self.assertEqual(code, 3)
        self.assertEqual(out, os.path.realpath(os.path.join(self.local, "web")) + "\nout\n")
        self.assertEqual(err, "err\n")
        r = self.hub.pending()["runs"][0]
        self.assertEqual((r["state"], r["code"], r["project"]), ("done", 3, "proj"))
        self.assertIn("out", self.hub.run_info(r["id"])["out"])
        code, out, _ = self.onpc("printf", "%s|", "a b", "c")
        self.assertEqual((code, out), (0, "a b|c|"), "several words are quoted like the shell had them")

    def test_ask_then_always(self):
        self.setcfg(mode="new")
        import types
        self.app.sessions["tab7"] = types.SimpleNamespace(spec={"kind": "chat", "relay": "00112233445566ff"})
        p = self.onpc_proc("echo built", chat="00112233445566ff")
        self.assertTrue(wait_for(lambda: self.hub.pending()["asks"]))
        a = self.hub.pending()["asks"][0]
        self.assertEqual((a["project"], a["cmd"]), ("proj", "echo built"))
        self.assertEqual((a["chat"], a["session"]), ("00112233445566ff", "tab7"), "asked only in the chat that ran it")
        self.assertEqual(self.hub.pending()["runs"][0]["session"], "tab7", "its output shows in that chat")
        del self.app.sessions["tab7"]
        self.hub.answer(a["id"], "always")
        out, err = p.communicate(timeout=20)
        self.assertEqual((p.returncode, out), (0, b"built\n"))
        self.assertIn(b"waiting for the user", err)
        code, out, err = self.onpc("echo built")
        self.assertEqual((code, out, err), (0, "built\n", ""), "remembered: not asked again")
        self.assertEqual(self.hub.cfg()["always"], {"proj": ["echo built"]})

    def test_denied_by_the_user_or_the_list(self):
        self.setcfg(mode="every")
        p = self.onpc_proc("echo nope")
        self.assertTrue(wait_for(lambda: self.hub.pending()["asks"]))
        self.hub.answer(self.hub.pending()["asks"][0]["id"], "deny")
        out, err = p.communicate(timeout=20)
        self.assertEqual((p.returncode, out), (126, b""))
        self.assertIn(b"NOT run", err)
        self.setcfg(mode="all")
        p = self.onpc_proc("sudo rm x")
        self.assertTrue(wait_for(lambda: self.hub.pending()["asks"]), "deny list: asked even in mode all")
        a = self.hub.pending()["asks"][0]
        self.assertIn("deny list", a["warn"])
        self.hub.answer(a["id"], "always")
        p.communicate(timeout=20)
        self.assertNotIn("sudo rm x", self.hub.cfg()["always"].get("proj") or [], "never remembered")
        p = self.onpc_proc("sudo rm x")
        self.assertTrue(wait_for(lambda: self.hub.pending()["asks"]), "asked again next time")
        self.hub.answer(self.hub.pending()["asks"][0]["id"], "deny")
        self.assertEqual(p.wait(timeout=20), 126)

    def test_wrong_secret_or_turned_off(self):
        self.setcfg(on=False)
        code, _, err = self.onpc("echo x")
        self.assertEqual(code, 126)
        self.assertIn("turned off", err)

    def test_not_synced_folder_and_no_computer(self):
        code, _, err = self.onpc("echo x", cwd=self.home)
        self.assertEqual(code, 255)
        self.assertIn("not synced to laptop", err)
        self.fwd.close()
        code, out, err = self.onpc("echo x; exit 3")             # the folder is on the server: runs here
        self.assertEqual((code, out), (3, "x\n"))
        self.assertIn("ran on the server instead", err)
        mnt = os.path.join(self.home, ".simab-mnt", "lo")
        os.makedirs(mnt)
        code, out, err = self.onpc("echo x", cwd=mnt)           # a Local only project: never on the server
        self.assertEqual((code, out), (255, ""))
        self.assertIn("none of your computers is connected", err)
        self.assertIn("NOT run", err)
        _, out, _ = self.onpc("--list")
        self.assertIn("offline", out)

    def test_phone_runs_a_command_of_this_computer(self):
        cmd = {"id": "c1", "name": "web", "cmd": "echo started-here; sleep 30", "where": "local", "cwd": "web", "url": ""}
        bridge = self.bridge
        with mock.patch.object(self.app, "command", side_effect=lambda p, cid: dict(cmd) if (p, cid) == ("proj", "c1") else None):
            self.assertIn("not on", bridge("call", "", json.dumps({"op": "run", "project": "proj", "id": "nope"}))["error"])
            r = bridge("call", "", json.dumps({"op": "run", "project": "proj", "id": "c1"}))
            self.assertTrue(r.get("locked"), "nothing runs from the phone before its MFA unlock")
            self.assertNotIn("run-c1", self.hub.bg)
            toks = self.unlock()
            r = bridge("call", "", stdin=json.dumps({"op": "run", "project": "proj", "id": "c1", "toks": toks}).encode())
            self.assertEqual((r["name"], r["dev"]), ("run-c1", self.hub.cfg()["id"]))
            self.assertEqual(self.hub.remote_access()["runs"][0]["name"], "run-c1")
            self.assertIn("web — echo started-here", self.hub.remote_access()["log"][0]["text"])
            x = self.hub.bg["run-c1"]
            self.assertTrue(wait_for(lambda: "started-here" in x["out"], 5))
            self.assertEqual(x["_p"].args[-1], cmd["cmd"])
            self.assertIn("already running", bridge("call", "", json.dumps({"op": "run", "project": "proj", "id": "c1", "toks": toks}))["error"])
            listed = bridge("asks")["bg"]
            self.assertEqual((listed[0]["name"], listed[0]["state"], listed[0]["devName"]), ("run-c1", "running", "laptop"))
            log = bridge("call", r["dev"], json.dumps({"op": "log", "name": "run-c1"}))
            self.assertIn("started-here", log["out"])
            self.assertEqual(bridge("call", r["dev"], json.dumps({"op": "stop", "name": "run-c1"})), {"ok": True})
            self.assertTrue(wait_for(lambda: x["_p"].poll() is not None, 8), "stopped on the computer")

    def test_terminal_of_this_computer(self):
        import pty as _pty
        import select as _sel
        self.store.update_settings({"localShell": "/bin/sh"})
        env = dict(os.environ, HOME=self.home, SHELL="/bin/sh")
        r = subprocess.run([sys.executable, self.onpc_file, "--term", "proj"], env=env, capture_output=True, timeout=20)
        self.assertEqual(r.returncode, 255)
        self.assertIn(b"with your MFA code first", r.stderr, "no terminal without the phone's MFA unlock")
        dev = self.hub.cfg()["id"]
        self.assertTrue(self.bridge("call", dev, json.dumps({"op": "ticket", "project": "proj"})).get("locked"))
        toks = self.unlock()
        ticket = self.bridge("call", dev, stdin=json.dumps({"op": "ticket", "project": "proj", "toks": toks}).encode())["ticket"]
        master, slave = _pty.openpty()
        p = subprocess.Popen([sys.executable, self.onpc_file, "--term", "proj", "--ticket", ticket], stdin=slave, stdout=slave, stderr=slave,
                             env=env, start_new_session=True)
        os.close(slave)

        def until(text, t=10):
            buf, end = b"", time.time() + t
            while time.time() < end and text.encode() not in buf:
                r, _, _ = _sel.select([master], [], [], 0.3)
                if r:
                    try:
                        buf += os.read(master, 4096)
                    except OSError:
                        break
            return buf.decode("utf-8", "replace")
        self.store.update_settings({"localShell": "/bin/sh"})
        until("$ ")                                   # the prompt: the shell is there
        os.write(master, b"pwd; echo DONE-$((40+2))\n")
        out = until("DONE-42")
        self.assertIn("DONE-42", out, out)
        self.assertIn(os.path.realpath(self.local), out, "a shell in the project folder on the computer")
        self.assertEqual([t["by"] for t in self.hub.remote_access()["terms"]], ["Phone · Chrome on Android"])
        os.write(master, b"exit\n")
        self.assertEqual(p.wait(15), 0)
        os.close(master)
        r = subprocess.run([sys.executable, self.onpc_file, "--term", "proj", "--ticket", ticket], env=env, capture_output=True, timeout=20)
        self.assertEqual(r.returncode, 255, "a ticket works once")
        # Disconnect on the computer: the open terminal closes, the unlock is gone
        ticket = self.bridge("call", dev, stdin=json.dumps({"op": "ticket", "project": "proj", "toks": toks}).encode())["ticket"]
        master, slave = _pty.openpty()
        p = subprocess.Popen([sys.executable, self.onpc_file, "--term", "proj", "--ticket", ticket], stdin=slave, stdout=slave, stderr=slave,
                             env=env, start_new_session=True)
        os.close(slave)
        until("$ ")
        uid = self.hub.remote_access()["unlocks"][0]["id"]
        self.hub.lock_out(uid)
        self.assertIsNotNone(wait_for(lambda: p.poll() is not None, 10) and p.poll())
        os.close(master)
        self.assertEqual(self.hub.remote_access()["unlocks"], [])
        self.assertTrue(self.bridge("call", dev, stdin=json.dumps({"op": "ticket", "project": "proj", "toks": toks}).encode()).get("locked"))
        kinds = [x["kind"] for x in self.hub.remote_access()["log"]]
        for k in ("unlock", "term", "term-end", "lock", "term-refused"):
            self.assertIn(k, kinds)

    def test_a_project_can_be_tied_to_one_computer(self):
        Path(self.pcdir, "pins.json").write_text(json.dumps({os.path.realpath(self.srv_dir): "ffffffffffff"}))
        code, out, err = self.onpc("echo x")
        self.assertEqual((code, out), (0, "x\n"), "that computer is off and the folder is here: the server")
        self.assertIn("chosen for this project", err)
        self.assertIn("ran on the server instead", err)
        Path(self.pcdir, "pins.json").write_text(json.dumps({os.path.realpath(self.srv_dir): self.hub.cfg()["id"]}))
        self.assertEqual(self.onpc("echo x")[:2], (0, "x\n"))

    def test_a_chat_or_the_default_chooses_the_computer(self):
        """Order: this chat (chatpins.json by relay key, else SIMAB_PC) → the project → the default ("*")."""
        me, other, key = self.hub.cfg()["id"], "ffffffffffff", "00112233445566aa"
        real = os.path.realpath(self.srv_dir)
        Path(self.pcdir, "pins.json").write_text(json.dumps({"*": other}))
        code, _, err = self.onpc("echo x")
        self.assertEqual(code, 0)
        self.assertIn("your default computer", err)
        Path(self.pcdir, "pins.json").write_text(json.dumps({"*": other, real: me}))
        self.assertEqual(self.onpc("echo x")[:2], (0, "x\n"), "the project's choice beats the default")
        code, _, err = self.onpc("echo x", env={"SIMAB_PC": other})
        self.assertIn("chosen for this chat", err, "chosen in the chat before Claude started")
        Path(self.pcdir, "chatpins.json").write_text(json.dumps({key: ""}))
        self.assertEqual(self.onpc("echo x", chat=key, env={"SIMAB_PC": other})[:2], (0, "x\n"),
                         "changed back in the chat: the project's choice again")
        Path(self.pcdir, "pins.json").write_text(json.dumps({real: other}))
        Path(self.pcdir, "chatpins.json").write_text(json.dumps({key: me}))
        self.assertEqual(self.onpc("echo x", chat=key)[:2], (0, "x\n"), "the chat beats the project")
        self.assertIn("chosen for this project", self.onpc("echo x")[2], "another chat keeps the project's choice")

    def test_a_chat_set_to_the_server_runs_there(self):
        """Weak internet: the chat's ⚒ choice "server" — the connected computer is not asked."""
        me, key = self.hub.cfg()["id"], "00112233445566aa"
        real = os.path.realpath(self.srv_dir)
        Path(self.pcdir, "projects.json").write_text(json.dumps({real: "computers"}))
        Path(self.pcdir, "pins.json").write_text(json.dumps({real: me}))

        def hook(env=None, cwd=self.srv_dir):
            r = subprocess.run([sys.executable, self.onpc_file, "--hook"], capture_output=True, timeout=20,
                               input=json.dumps({"tool_input": {"command": "npm test"}, "cwd": cwd}).encode(),
                               env=dict(os.environ, HOME=self.home, SIMAB_CHAT=key, **(env or {})))
            return r.stdout.decode()
        Path(self.pcdir, "chatpins.json").write_text("{}")
        self.assertIn("updatedInput", hook(), "goes to the computer")
        self.assertEqual(hook({"SIMAB_PC": "server"}), "", "chosen before Claude started")
        Path(self.pcdir, "chatpins.json").write_text(json.dumps({key: "server"}))
        self.assertIn("updatedInput", hook(cwd=self.home + "/.simab-mnt/p"), "Local only: its files are not on the server")
        self.assertEqual(hook(), "", "switched while Claude works: left as it is, here")
        code, out, err = self.onpc("pwd", chat=key)
        self.assertEqual((code, out.strip()), (0, os.path.join(real, "web")))
        self.assertIn("this chat is set to run on the server", err)
        code, _, err = self.onpc("--bg", "web", "npm start", chat=key)
        self.assertEqual(code, 255)
        self.assertIn("run_in_background", err)
        Path(self.pcdir, "chatpins.json").write_text(json.dumps({key: ""}))
        self.assertIn("updatedInput", hook(), "and back")

    def test_a_chat_runs_only_on_the_computer_it_was_opened_on(self):
        """Two computers on: a chat opened on one never sends commands to the other (user 2026-11-27)."""
        me, other = self.hub.cfg()["id"], "ffffffffffff"
        Path(self.pcdir, other + ".json").write_text(json.dumps({"id": other, "name": "desk"}))   # known, not connected
        code, out, err = self.onpc("echo x", env={"SIMAB_PREFER": other})
        self.assertEqual((code, out), (0, "x\n"), "its computer is off, the folder is here: the server, not this one")
        self.assertIn("the computer this chat was opened on", err)
        self.assertEqual(self.onpc("echo x", env={"SIMAB_PREFER": me})[:2], (0, "x\n"))
        self.assertEqual(self.onpc("echo x", env={"SIMAB_PREFER": "0123456789ab"})[:2], (0, "x\n"),
                         "a computer removed since: any connected one")
        Path(self.pcdir, "pins.json").write_text(json.dumps({os.path.realpath(self.srv_dir): me}))
        self.assertEqual(self.onpc("echo x", env={"SIMAB_PREFER": other})[:2], (0, "x\n"), "a computer chosen by the user wins")

    def test_web_and_phone_see_and_answer_the_question(self):
        """PC_BRIDGE_PY (on the server as the user) asks the computer over its socket."""
        self.setcfg(mode="every")
        p = self.onpc_proc("echo from-web", chat="00112233445566ff")
        self.assertTrue(wait_for(lambda: self.hub.pending()["asks"]))
        bridge = self.bridge
        r = bridge("asks")
        self.assertEqual(r["online"], 1)
        a = r["asks"][0]
        self.assertEqual((a["cmd"], a["devName"], a["dev"], a["chat"]), ("echo from-web", "laptop", self.hub.cfg()["id"], "00112233445566ff"))
        # the web workspace ties it to its own chat tab
        import types
        web = sw.App(self.store, sw.ServerConf("esi", "h"), web=True)
        web.sessions["webtab"] = types.SimpleNamespace(spec={"relay": "00112233445566ff"})
        with mock.patch.object(sw, "remote_python", return_value=r):
            self.assertEqual(web.pc_remote_asks()["asks"][0]["session"], "webtab")
        once = {"op": "answer", "id": a["id"], "answer": "once"}
        self.assertTrue(bridge("call", a["dev"], json.dumps(once)).get("locked"), "allowing from the server needs the MFA unlock")
        self.assertEqual(bridge("call", a["dev"], stdin=json.dumps(dict(once, toks=self.unlock())).encode()), {"ok": True})
        out, _ = p.communicate(timeout=20)
        self.assertEqual((p.returncode, out), (0, b"from-web\n"))
        self.assertEqual(bridge("asks")["asks"], [])

    def test_my_computers_project_runs_every_command_without_our_question(self):
        # the server marks the folder "computers" → onpc says it comes from the hook: Claude's modes decided
        Path(self.pcdir, "projects.json").write_text(json.dumps({os.path.realpath(self.srv_dir): "computers"}))
        # only marked on the server (anyone there can write it): "hooked" is not trusted → our question
        self.setcfg(trusted=[], mode="chat")
        p = self.onpc_proc("echo not-yet")
        self.assertTrue(wait_for(lambda: self.hub.pending()["asks"]))
        self.hub.answer(self.hub.pending()["asks"][0]["id"], "deny")
        p.communicate(timeout=20)
        self.assertEqual(p.returncode, 126)
        self.hub.trust("proj", True)                  # chosen on this computer ("Commands run on" here)
        self.setcfg(deny=["echo nope*"])
        p = self.onpc_proc("echo nope")
        self.assertTrue(wait_for(lambda: self.hub.pending()["asks"]), "the deny list asks for hooked commands too")
        self.hub.answer(self.hub.pending()["asks"][0]["id"], "deny")
        self.assertEqual(p.wait(timeout=20), 126)
        self.setcfg(mode="every")
        p = self.onpc_proc("echo asks")
        self.assertTrue(wait_for(lambda: self.hub.pending()["asks"]), "ask = asks, also for hooked commands")
        self.hub.answer(self.hub.pending()["asks"][0]["id"], "deny")
        p.communicate(timeout=20)
        self.setcfg(mode="chat")
        code, out, err = self.onpc("pwd; echo " + os.path.join(os.path.realpath(self.srv_dir), "web", "x"))
        self.assertEqual(code, 0, err)
        self.assertEqual(out, os.path.realpath(os.path.join(self.srv_dir, "web")) + "\n"
                         + os.path.join(os.path.realpath(self.srv_dir), "web", "x") + "\n",
                         "ran in the synced copy; paths shown as the server's both ways")
        self.assertFalse(self.hub.pending()["asks"])
        self.assertIn("rewritten in the command, and back in the output", err, "the rewrite is never hidden")
        code, out, err = self.onpc("echo " + os.path.realpath(self.srv_dir), env={"SIMAB_NO_REWRITE": "1"})
        self.assertNotIn("rewritten", err)
        self.assertEqual(code, 0, err)

    def test_dev_server_in_the_background(self):
        srv = socket.socket()
        srv.bind(("127.0.0.1", 0))
        port = srv.getsockname()[1]
        srv.close()
        code, out, err = self.onpc("--bg", "web", sys.executable + " -u -m http.server " + str(port) + " --bind 127.0.0.1")
        self.assertEqual(code, 0, err)
        self.assertIn("started web on " + self.hub.cfg()["name"], out)
        self.assertIn("URL: http://127.0.0.1:%d" % port, out)
        x = self.hub.bg["web"]
        self.assertEqual((x["state"], x["project"]), ("running", "proj"))
        self.assertEqual(self.hub.pending()["bg"][0]["name"], "web")
        code, out, _ = self.onpc("--bg", "web", "sleep 1")
        self.assertEqual(code, 255)
        code, out, _ = self.onpc("--ps")
        self.assertIn("web  running", out)
        import urllib.request
        urllib.request.urlopen("http://127.0.0.1:%d/" % port, timeout=5).read()
        self.assertTrue(wait_for(lambda: "GET / " in self.hub.bg["web"]["out"], 5))
        code, out, _ = self.onpc("--logs", "web", "5")
        self.assertIn("GET /", out)
        code, out, _ = self.onpc("--stop", "web")
        self.assertIn("stopped web", out)
        self.assertTrue(wait_for(lambda: x["_p"].poll() is not None, 8), "the process is gone")
        code, _, err = self.onpc("--bg", "bad", "exit 3")
        self.assertEqual(code, 255)
        self.assertIn("stopped at once (exit 3)", err)

    def test_stopping_onpc_stops_the_command(self):
        mark = os.path.join(self.local, "web", "done")
        p = self.onpc_proc("sleep 5; touch done")
        self.assertTrue(wait_for(lambda: self.hub.pending()["runs"] and self.hub.pending()["runs"][0]["state"] == "running"))
        time.sleep(0.3)
        p.terminate()
        p.wait(10)
        self.assertTrue(wait_for(lambda: self.hub.pending()["runs"][0]["state"] == "stopped", 10))
        time.sleep(5.5)
        self.assertFalse(os.path.exists(mark), "the command was killed with onpc")


class Link(unittest.TestCase):
    def test_slow_line_is_not_killed_while_ssh_still_opens_the_socket(self):
        """The user's case: ssh by hand worked, the app stayed on connecting — the first check came
        before a slow ssh opened its -R, the link was killed and started again, over and over."""
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t}):
            app = sw.App(sw.Store(Path(t) / "gui.json"), sw.ServerConf("esi", "h"))
            app.port = 15999
            checks, argvs = [], []

            def remote(conf, code, args, **kw):
                if code == sw.PC_ADMIN_PY:
                    checks.append(1)
                    return {"devices": [{"id": hub.cfg()["id"], "online": len(checks) >= 3}]}
                return {"home": "/home/esi", "dir": "/d", "real": {}}

            class P:
                stderr = None
                def poll(self):
                    return None
                def terminate(self):
                    raise AssertionError("a link still opening was killed")
            hub = sw.PcHub(app, popen=lambda a: argvs.append(a) or P(), remote=remote)
            with mock.patch.object(app, "projects", return_value=[]), mock.patch.object(hub, "mount"):
                hub.update({"on": True, "name": "pc"})
                self.assertTrue(wait_for(lambda: hub.state == "connected", 12))
                self.assertEqual(len(argvs), 1, "one ssh, not started again")
                hub.wanted = False

    def test_drain_keeps_the_last_lines(self):
        class P:
            stderr = io.BytesIO(b"".join(b"line %d\n" % i for i in range(5000)) + b"Connection closed\n")
        tail = sw.pc_drain(P())
        self.assertTrue(wait_for(lambda: tail and tail[-1] == "Connection closed", 3))
        self.assertLessEqual(len(tail), 20)

    def test_setup_then_ssh_r_and_api(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t}):
            store = sw.Store(Path(t) / "gui.json")
            app = sw.App(store, sw.ServerConf("esi", "h"))
            app.port = 15999
            calls, argvs = [], []

            reach = {"ok": True}

            def remote(conf, code, args, **kw):
                calls.append((code, json.loads(kw["stdin"])))
                if code == sw.PC_ADMIN_PY:          # the check after connecting
                    return {"devices": [{"id": hub.cfg()["id"], "online": reach["ok"]}]}
                return {"home": "/home/esi", "dir": "/home/esi/.cache/simabworkspace/pc", "real": {}}

            class P:
                stderr = None
                def poll(self):
                    return None
                def terminate(self):
                    pass
            hub = sw.PcHub(app, popen=lambda a: argvs.append(a) or P(), remote=remote)
            app.pc = hub
            with mock.patch.object(app, "projects", return_value=[]):
                st = hub.update({"on": True, "name": "work-pc", "mode": "every", "allow": ["npm run *", " "], "output": "panel"})
                self.assertTrue(wait_for(lambda: hub.state == "connected", 6))
                self.assertEqual(calls[-1][0], sw.PC_ADMIN_PY, "connected only after the server reached us")
                hub.stop()
                # ssh is up but the socket did not open: an error, then it tries again
                reach["ok"] = False
                n = len(argvs)
                hub.update({"on": False})
                with mock.patch.object(sw, "PC_LINK_GRACE", 0):
                    hub.update({"on": True})
                    self.assertTrue(wait_for(lambda: hub.state == "error", 6))
                self.assertIn("cannot reach this computer", hub.error)
                reach["ok"] = True
                self.assertTrue(wait_for(lambda: hub.state == "connected" and len(argvs) > n + 1, 12), "reconnects")
                hub.stop()
            self.assertEqual(st["config"]["allow"], ["npm run *"])
            self.assertFalse(st["config"]["autoOpen"])
            self.assertTrue(hub.update({"autoOpen": 1})["config"]["autoOpen"])
            self.assertTrue(hub.pending()["autoOpen"])
            self.assertNotIn("secret", st["config"])
            self.assertEqual(calls[0][0], sw.PC_SETUP_PY)
            dev = calls[0][1]["device"]
            self.assertEqual((dev["name"], dev["port"], dev["id"]), ("work-pc", 15999, hub.cfg()["id"]))
            self.assertIn("/home/esi/.cache/simabworkspace/pc/" + dev["id"] + ".sock:127.0.0.1:15999", argvs[0])
            self.assertTrue(app.state()["pc"]["on"])
            for bad in ({"mode": "x"}, {"output": "x"}, {"allow": "npm"}, {"name": ""}):
                with self.assertRaises(sw.ApiError):
                    hub.update(bad)
            with self.assertRaises(sw.ApiError):
                hub.answer("nope", "once")
            with self.assertRaises(sw.ApiError):
                hub.answer("nope", "maybe")

    def test_web_version_has_no_computer(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t}):
            app = sw.App(sw.Store(Path(t) / "gui.json"), sw.ServerConf("esi", "h"), web=True)
            with self.assertRaises(sw.ApiError) as e:
                app.pc_api("GET", [], {})
            self.assertEqual(e.exception.status, 403)
            self.assertFalse(app.state()["pc"]["on"])


class LinkLog(unittest.TestCase):
    """Computers → This computer: a live log of the link, what to do about its error, Retry / Test / Copy."""

    def hub(self, t, remote, popen):
        app = sw.App(sw.Store(Path(t) / "gui.json"), sw.ServerConf("esi", "h"))
        app.port = 15999
        hub = sw.PcHub(app, popen=popen, remote=remote)
        app.pc = hub
        return app, hub

    def test_hints(self):
        cases = {
            "esi@h: Permission denied (publickey).": "key",
            "Enter passphrase for key '/Users/a/.ssh/id_ed25519':": "passphrase",
            "debug1: read_passphrase: can't open /dev/tty": "passphrase",
            "ssh: connect to host h port 22: Operation timed out": "firewall",
            "ssh: Could not resolve hostname h: nodename nor servname provided, or not known": "DNS",
            "ssh: connect to host h port 22: Connection refused": "port",
            "Host key verification failed.": "forget",
            "Error: remote port forwarding failed for listen path /x.sock": "AllowStreamLocalForwarding",
            "the server cannot reach this computer through the link (its socket was not opened)": "RemoteForward",
        }
        for text, word in cases.items():
            hint, fix = sw.pc_link_hint(text)
            self.assertIn(word.lower(), hint.lower(), text)
        for text in ("Timeout, server 1.2.3.4 not responding.", "server read failed: Connection reset by 1.2.3.4 port 225",
                     "cannot reach the server: no answer in 30s"):
            self.assertIn("hotspot", sw.pc_link_hint(text)[0], text)
        self.assertEqual(sw.pc_link_hint("Host key verification failed.")[1], "hostkey")
        self.assertEqual(sw.pc_link_hint("all fine"), ("", ""))

    def test_argv_verbose_and_noise_is_not_the_error(self):
        self.assertIn("-v", sw.pc_link_argv(sw.ServerConf("esi", "h", 22), "/s.sock", 1))
        for x in ("debug1: Exit status 255", "Transferred: sent 2848, received 2556 bytes, in 0.3 seconds",
                  "Bytes per second: sent 1.0, received 2.0", "OpenSSH_9.6p1, LibreSSL 3.3.6", "ssh: debug1: x"):
            self.assertTrue(sw.PC_SSH_NOISE.match(x), x)
        self.assertFalse(sw.PC_SSH_NOISE.match("esi@h: Permission denied (publickey)."))

    def test_failed_link_logs_ssh_and_keeps_last_error(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t}):
            def remote(conf, code, args, **kw):
                if code == sw.PC_ADMIN_PY:
                    return {"devices": []}
                return {"home": "/home/esi", "dir": "/d", "real": {}}

            class P:
                def __init__(self):
                    self.stderr = io.BytesIO(b"OpenSSH_9.6p1\ndebug1: Reading configuration data\n"
                                             b"esi@h: Permission denied (publickey).\n"
                                             b"debug1: Exit status 255\nTransferred: sent 1, received 2 bytes\n")
                def poll(self):
                    return 255
                def terminate(self):
                    pass
            app, hub = self.hub(t, remote, lambda a: P())
            with mock.patch.object(app, "projects", return_value=[]), mock.patch.object(sw, "PC_RETRY_MAX", 0.2):
                hub.update({"on": True})
                self.assertTrue(wait_for(lambda: "Permission denied" in (hub.error or hub.last_error), 6))
                self.assertTrue(wait_for(lambda: hub.state == "connecting" and hub.last_error, 6), "the last error stays while it tries again")
                pub = hub.public()
                hub.stop()
            self.assertNotIn("Transferred", hub.last_error, "ssh -v chatter is not the reason")
            self.assertIn("Permission denied (publickey)", pub["lastError"])
            self.assertIn("SSH key", pub["hint"])
            log = "\n".join(pub["log"])
            self.assertIn("setting up on the server esi@h", log)
            self.assertIn("ssh: esi@h: Permission denied (publickey).", log)
            self.assertIn("error: ", log)
            self.assertRegex(pub["log"][0], r"^\d\d:\d\d:\d\d ")
            self.assertNotIn("secret", json.dumps(pub["log"]).lower())

    def test_watchdog_requires_consecutive_tunnel_failures(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t}):
            checks, processes, uploads = [], [], []
            answers = iter([True, False, False, True, False, False, None, False, False, False])
            def remote(conf, code, args, **kw):
                if code == sw.PC_SETUP_PY:
                    uploads.append("onpc" in json.loads(kw["stdin"]))
                    return {"need_onpc": True} if len(uploads) == 1 else {"dir": "/d"}
                if code != sw.PC_ADMIN_PY or args[0] != "check":
                    return {}
                ok = next(answers, True)
                checks.append(ok)
                if ok is None:
                    raise sw.ApiError(504, "control connection unavailable")
                return {"devices": [{"id": hub.cfg()["id"], "online": ok}]}
            class P:
                stderr = None
                stopped_at = None
                def poll(self):
                    return 1 if self.stopped_at else None
                def terminate(self):
                    self.stopped_at = len(checks)
            def spawn(argv):
                processes.append(P())
                return processes[-1]
            app, hub = self.hub(t, remote, spawn)
            with mock.patch.object(app, "projects", return_value=[]), mock.patch.object(hub, "mount"), \
                    mock.patch.object(sw, "PC_CHECK_INTERVAL", 0), mock.patch.object(sw, "PC_CHECK_RETRY", 0):
                try:
                    hub.update({"on": True})
                    self.assertTrue(wait_for(lambda: len(processes) >= 2 and hub.state == "connected", 18))
                    self.assertEqual(processes[0].stopped_at, 10)
                    self.assertEqual(uploads, [False, True, False])
                finally:
                    hub.stop()

    def test_retry_starts_one_new_loop_and_test_logs_steps(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t}):
            argvs = []

            def remote(conf, code, args, **kw):
                if code == sw.PC_ADMIN_PY:
                    return {"devices": [{"id": hub.cfg()["id"], "online": True}]}
                return {"home": "/home/esi", "dir": "/d", "real": {}}

            class P:
                stderr = None
                def poll(self):
                    return None
                def terminate(self):
                    pass
            app, hub = self.hub(t, remote, lambda a: argvs.append(a) or P())
            with self.assertRaises(sw.ApiError):
                app.pc_api("POST", ["link"], {"op": "retry"})            # not on: Connect first
            with mock.patch.object(app, "projects", return_value=[]), mock.patch.object(hub, "mount"):
                hub.update({"on": True})
                self.assertTrue(wait_for(lambda: hub.state == "connected", 8))
                self.assertEqual(hub.public()["hint"], "")
                app.pc_api("POST", ["link"], {"op": "retry"})
                self.assertTrue(wait_for(lambda: hub.state == "connected" and len(argvs) == 2, 8))
                gen = hub.gen
                time.sleep(0.5)
                self.assertEqual((len(argvs), hub.gen), (2, gen), "the old loop does not start its own ssh again")
                with mock.patch.object(sw, "pc_rtt", return_value=42.0), \
                        mock.patch.object(sw.socket, "getaddrinfo", return_value=[(0, 0, 0, "", ("1.2.3.4", 0))]):
                    app.pc_api("POST", ["link"], {"op": "test"})
                    self.assertTrue(wait_for(lambda: any("link ok" in x for x in hub.log), 6))
                hub.stop()
            log = "\n".join(hub.log)
            for step in ("retry asked", "address ok → 1.2.3.4", "SSH port answers in 42 ms", "ssh login ok", "connected in"):
                self.assertIn(step, log)
            with self.assertRaises(sw.ApiError):
                app.pc_api("POST", ["link"], {"op": "nope"})
            with self.assertRaises(sw.ApiError):
                app.pc_api("POST", ["link"], {"op": "fix", "fix": "rm -rf"})

    def test_each_use_of_the_link_is_counted_not_listed(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t}):
            app, hub = self.hub(t, lambda *a, **k: {}, lambda a: None)
            one = ["client_input_channel_open: ctype forwarded-streamlocal@openssh.com rchan 10",
                   "client_request_forwarded_streamlocal: request: /home/a/.cache/simabworkspace/pc/x.sock",
                   "connect_next: start for host 127.0.0.1 ([127.0.0.1]:62721)",
                   "channel 9: new forwarded-streamlocal@openssh.com [forwarded-streamlocal]",
                   "confirm forwarded-streamlocal@openssh.com", "channel 9: connected to 127.0.0.1 port 62721",
                   "channel 9: free: forwarded-streamlocal, nchannels 10"]
            for _ in range(5):
                for x in one:
                    hub.note_ssh("ssh: debug1: " + x)
            hub.note_ssh("ssh: Timeout, server 1.2.3.4 not responding.")
            log = [x[9:] for x in hub.log]
            self.assertEqual(log, ["the server used the link 5× (ok)", "ssh: Timeout, server 1.2.3.4 not responding."])
            hub.note_ssh("ssh: debug1: channel 3: connected to 127.0.0.1 port 1")
            hub.public()
            self.assertEqual(len(hub.log), 2, "a count waits 30 s before it is written")
            hub.chan_at = 0
            hub.public()
            self.assertEqual(hub.log[-1][9:], "the server used the link 1× (ok)")

    def test_ui_has_log_and_actions(self):
        js = (Path(sw.__file__).parent / "static" / "computers.js").read_text()
        for x in ("'pc/link'", "Copy log", "Retry now", "Test connection", "How to fix: ", "Last try: ", "Forget old key"):
            self.assertIn(x, js)


if __name__ == "__main__":
    unittest.main()


SSHFS = shutil.which("sshfs") or os.path.expanduser("~/.local/lib/simabworkspace/sshfs/usr/bin/sshfs")


@unittest.skipUnless(os.path.isfile(SSHFS) and os.path.exists("/dev/fuse"), "sshfs / FUSE not here")
class LocalOnly(EndToEnd):
    """A Local only project: the server mounts the computer's folder (real sshfs through the link)."""
    test_run_waits_for_authenticated_ready_before_sending_body = None
    test_runs_in_the_synced_copy_with_output_and_exit_code = test_ask_then_always = None      # EndToEnd's own
    test_denied_by_the_user_or_the_list = test_wrong_secret_or_turned_off = None
    test_not_synced_folder_and_no_computer = test_stopping_onpc_stops_the_command = test_dev_server_in_the_background = None
    test_my_computers_project_runs_every_command_without_our_question = test_web_and_phone_see_and_answer_the_question = None
    test_synced_codex_mcp_run = None  # uses EndToEnd's synced mapping
    test_a_chat_set_to_the_server_runs_there = None
    test_a_project_can_be_tied_to_one_computer = test_phone_runs_a_command_of_this_computer = test_terminal_of_this_computer = None
    test_a_chat_or_the_default_chooses_the_computer = test_a_chat_runs_only_on_the_computer_it_was_opened_on = None   # synced folder

    def setUp(self):
        super().setUp()
        self.pp.stop()
        self.laptop = os.path.join(self.tmp.name, "laptop", "lo")             # the only copy of the files
        os.makedirs(os.path.join(self.laptop, "src"))
        Path(self.laptop, "src", "a.txt").write_text("hello\n")
        Path(self.tmp.name, "secret.txt").write_text("outside\n")
        os.symlink(os.path.join(self.tmp.name, "secret.txt"), os.path.join(self.laptop, "escape"))
        self.mnt = os.path.join(self.home, ".simab-mnt", "lo")
        c = self.hub.cfg()
        proj = {"name": "lo", "remote": "~/.simab-mnt/lo", "local": self.laptop, "localExists": True, "source": "manual",
                "localOnly": c["id"]}
        self.pp = mock.patch.object(self.app, "projects", return_value=[proj])
        self.pp.start()
        bindir = os.path.join(self.home, ".local", "bin")
        os.makedirs(bindir)
        shutil.copy(self.onpc_file, os.path.join(bindir, "onpc"))
        os.chmod(os.path.join(bindir, "onpc"), 0o755)
        lib = os.path.join(self.home, ".local/lib/simabworkspace/sshfs/usr/bin")
        os.makedirs(lib)
        os.symlink(SSHFS, os.path.join(lib, "sshfs"))
        self.env = dict(os.environ, HOME=self.home, PATH="/usr/bin:/bin")      # no system sshfs: our own copy
        self.server_py(sw.PC_ADMIN_PY, ["builds", "~/.simab-mnt/lo", "local"])
        self.dev = c["id"]

    def tearDown(self):
        subprocess.run(["fusermount3", "-u", "-z", self.mnt], capture_output=True)
        super().tearDown()

    def server_py(self, code, args, stdin=b"{}"):
        r = subprocess.run([sys.executable, "-c", code] + args, input=stdin, capture_output=True, env=self.env, timeout=120)
        self.assertEqual(r.returncode, 0, r.stderr)
        return json.loads(r.stdout or b"null")

    def mount(self):
        return self.server_py(sw.PC_MOUNT_PY, ["mount"], json.dumps({"dev": self.dev, "mounts": [{"name": "lo", "path": "~/.simab-mnt/lo"}]}).encode())

    def test_mounted_files_commands_hook_and_unmount(self):
        self.assertEqual(self.mount(), {"lo": "ok"})
        self.assertTrue(os.path.ismount(self.mnt))
        self.assertEqual(self.mount(), {"lo": "ok"}, "already mounted: left alone")
        # Claude's own tools on the server = plain files here
        self.assertEqual(Path(self.mnt, "src", "a.txt").read_text(), "hello\n")
        self.assertGreater(self.hub.meter[1], 0, "what the server read is counted (sidebar speed)")
        Path(self.mnt, "src", "b.txt").write_text("from claude\n")
        self.assertEqual(Path(self.laptop, "src", "b.txt").read_text(), "from claude\n", "written on the computer")
        Path(self.mnt, "src", "c.tmp").write_text("new")
        os.replace(os.path.join(self.mnt, "src", "c.tmp"), os.path.join(self.mnt, "src", "a.txt"))   # how editors save
        self.assertEqual(Path(self.laptop, "src", "a.txt").read_text(), "new")
        os.makedirs(os.path.join(self.mnt, "src", "d", "e"))
        self.assertTrue(os.path.isdir(os.path.join(self.laptop, "src", "d", "e")))
        self.assertEqual(os.stat(os.path.join(self.mnt, "src", "a.txt")).st_uid, os.getuid())
        with self.assertRaises(OSError):
            Path(self.mnt, "escape").read_text()                  # a link out of the project folder
        # the chat: hint + the Bash hook; every command runs on the computer, paths translated both ways
        hint = subprocess.run([sys.executable, os.path.join(self.home, ".local/bin/onpc"), "--hint"], cwd=self.mnt,
                              env=self.env, capture_output=True, timeout=10).stdout.decode()
        self.assertEqual(hint, sw.PC_LOCAL_HINT)
        r = subprocess.run([sys.executable, os.path.join(self.home, ".local/bin/onpc"), "--local"], cwd=self.mnt,
                           env=self.env, capture_output=True, timeout=10)
        hookcmd = json.loads(r.stdout)["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
        out = subprocess.run(hookcmd, shell=True, input=json.dumps({"tool_input": {"command": "ls src", "timeout": 5}}).encode(),
                             env=self.env, capture_output=True, timeout=10).stdout
        new = json.loads(out)["hookSpecificOutput"]["updatedInput"]
        self.assertEqual(new["timeout"], 5)
        self.assertIn("onpc", new["command"])
        res = subprocess.run(new["command"] + "; cat " + os.path.join(self.mnt, "src", "b.txt") + "; pwd", shell=True,
                             cwd=self.mnt, env=self.env, capture_output=True, timeout=30)
        res2 = subprocess.run([sys.executable, os.path.join(self.home, ".local/bin/onpc"),
                               "cat " + os.path.join(self.mnt, "src", "b.txt") + "; pwd; echo $0 >/dev/null"],
                              cwd=os.path.join(self.mnt, "src"), env=self.env, capture_output=True, timeout=30)
        self.assertEqual(res2.returncode, 0, res2.stderr)
        self.assertEqual(res2.stdout.decode(), "from claude\n" + os.path.realpath(os.path.join(self.mnt, "src")) + "\n",
                         "ran on the computer; its folder shown as the server's")
        self.assertIn(b"b.txt", res.stdout)
        self.assertFalse(self.hub.pending()["asks"], "no extra question: Claude's own modes decide")
        # Claude's own files (memory…) are on the server: such a command is not sent to the computer
        for c in ("ls ~/.claude/projects/x/memory/", "cat $HOME/.claude/plans/a.md", "ls " + os.path.join(self.home, ".claude", "x")):
            out = subprocess.run(hookcmd, shell=True, input=json.dumps({"tool_input": {"command": c}}).encode(),
                                 env=self.env, capture_output=True, timeout=10).stdout
            self.assertEqual(out, b"", c)
        # the hook leaves onpc itself alone
        out = subprocess.run(hookcmd, shell=True, input=json.dumps({"tool_input": {"command": new["command"]}}).encode(),
                             env=self.env, capture_output=True, timeout=10).stdout
        self.assertEqual(out, b"")
        # unmount: the folder leaves the server, files stay on the computer
        self.assertEqual(self.server_py(sw.PC_MOUNT_PY, ["umount"], json.dumps({"mounts": [{"name": "lo", "path": "~/.simab-mnt/lo"}]}).encode()), {"lo": "ok"})
        self.assertFalse(os.path.exists(self.mnt))
        self.assertTrue(os.path.isfile(os.path.join(self.laptop, "src", "b.txt")))

    def test_chat_refuses_when_not_mounted(self):
        os.makedirs(self.mnt)
        script = sw.chat_remote_script(self.mnt, "echo started", [])
        r = subprocess.run(["sh", "-c", script], env=dict(self.env, SHELL="/bin/sh"), capture_output=True, timeout=20)
        self.assertEqual(r.returncode, 98)
        self.assertIn(b"lives on your computer", r.stderr)
        self.assertEqual(r.stdout, b"", "Claude did not start in the empty folder")
        self.assertEqual(self.mount(), {"lo": "ok"})
        r = subprocess.run(["sh", "-c", sw.chat_remote_script(self.mnt, "printf '[%s]'", [])], env=dict(self.env, SHELL="/bin/sh"),
                           capture_output=True, timeout=20)
        self.assertIn(b"[--settings]", r.stdout, "mounted: Claude starts with the Bash hook")
        self.assertIn(b"[--append-system-prompt]", r.stdout)

    def test_not_empty_folder_is_not_covered(self):
        os.makedirs(self.mnt)
        Path(self.mnt, "x").write_text("server file")
        self.assertIn("not empty", self.mount()["lo"])


class LocalOnlyApp(unittest.TestCase):
    """Adding / removing a Local only project, and run commands of projects built on the computer."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.envp = mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": self.tmp.name})
        self.envp.start()
        self.store = sw.Store(Path(self.tmp.name) / "gui.json")
        self.app = sw.App(self.store, sw.ServerConf("esi", "h"))
        self.folder = os.path.join(self.tmp.name, "mine")
        os.makedirs(self.folder)
        self.mut = mock.patch.object(sw, "mutagen_sessions", return_value=[])
        self.mut.start()

    def tearDown(self):
        self.mut.stop()
        self.envp.stop()
        self.tmp.cleanup()

    def test_connect_existing_folder_without_sync(self):
        self.app._shared["mine"] = (time.time(), [])
        pc = self.app.pc
        self.store.db.put("pc", dict(pc.cfg(), on=True))
        self.store.add_manual({"name": "mine", "local": self.folder}, device_only=True)
        request = {"name": "mine", "local": self.folder, "connectExisting": True}
        with mock.patch.object(sw, "remote_python") as remote, mock.patch.object(pc, "mount", return_value={"mine": "ok"}):
            with self.assertRaises(sw.ApiError):
                self.app.pc_add_local(request)
            pc.state = "connected"
            with self.assertRaises(sw.ApiError):
                self.app.pc_add_local(dict(request, local=self.tmp.name))
            remote.assert_not_called()
            remote.return_value = {"error": "busy"}
            with self.assertRaises(sw.ApiError):
                self.app.pc_add_local(request)
            self.assertTrue(self.store.manual()[0]["deviceOnly"])
            remote.return_value = {}
            linked = self.app.pc_add_local(request)
            self.assertEqual(linked["mount"], "ok")
            p = pc.local_projects()[0]
            self.assertEqual((p["local"], p["remote"], p["sync"]), (self.folder, "~/.simab-mnt/mine", None))
            pc.home = "/home/test"
            self.assertEqual(pc.map_path("/home/test/.simab-mnt/mine")[1], self.folder)
            for provider in ("claude", "codex-server"):
                spec = {"project": "mine", "agent": provider}
                chat = sw.build_chat(spec, self.app.conf, self.store, [p])
                self.assertEqual(chat["rpath"], "~/.simab-mnt/mine")
                cmd = chat["make_argv"]("default", "", "", relay=("start", chat["relay"], 0))[-1]
                if provider == "codex-server":
                    self.assertIn("mountpoint -q", cmd)
                    self.assertIn("--mount yes", cmd)
                    absolute = dict(p, remote="/home/test/.simab-mnt/mine")
                    absolute.pop("localOnly", None)
                    resumed = sw.build_chat(dict(spec, resume="12345678-1234-4234-8234-123456789abc"),
                                            self.app.conf, self.store, [absolute])
                    argv = resumed["make_argv"]("default", "", "", relay=("start", resumed["relay"], 0))
                    self.assertIn("--mount yes", argv[-1])
                    self.assertIn("mountpoint -q", argv[-1])
                else:
                    self.assertIn("onpc", cmd)

    def test_detach_manual_without_a_mount(self):
        self.app._shared["mine"] = (time.time(), [])
        paths = {"local": self.folder, "remote": "/srv/mine"}
        self.store.add_manual(dict(paths, name="mine"))
        with mock.patch.object(sw, "remote_python") as remote:
            self.app.make_device_only("mine", paths)
            p = self.app.projects(max_age=0)[0]
            self.assertEqual((p["remote"], p["buildsOn"]), ("", "local"))
            self.assertEqual(self.app.pc.local_projects(), [])
            self.assertEqual(self.app._share_projects_mine(), [])
            remote.assert_not_called()

    def test_add_and_remove(self):
        # Keep the unrelated background command reader out of temporary HOME teardown.
        self.app._shared["mine"] = (time.time(), [])
        with self.assertRaises(sw.ApiError) as e:
            self.app.pc_add_local({"local": self.folder})
        self.assertIn("Connect this computer", e.exception.message)
        self.store.db.put("pc", dict(self.app.pc.cfg(), on=True))
        calls = []
        with mock.patch.object(sw, "remote_python", side_effect=lambda conf, code, args, **kw: calls.append(args) or {}), \
                mock.patch.object(self.app.pc, "unmount") as um:
            r = self.app.pc_add_local({"local": self.folder})
            self.assertEqual(r["project"]["remote"], "~/.simab-mnt/mine")
            self.assertEqual(calls[-1], ["builds", "~/.simab-mnt/mine", "local", self.app.pc.cfg()["id"]])
            p = next(x for x in self.app.projects(max_age=0) if x["name"] == "mine")
            self.assertEqual(p["localOnly"], self.app.pc.cfg()["id"])
            self.assertEqual(p["buildsOn"], "local")
            self.assertEqual(self.app.pc.local_projects()[0]["name"], "mine")
            with self.assertRaises(sw.ApiError) as e:
                self.app.pc_add_local({"local": self.folder})
            self.assertEqual(e.exception.status, 409)
            with self.assertRaises(sw.ApiError):
                self.app.pc_add_local({"local": os.path.join(self.tmp.name, "nope")})
            self.app.pc_forget_local("mine")
            self.assertEqual(um.call_args[0][0][0]["name"], "mine", "its mount leaves the server")
            self.assertEqual(calls[-1], ["builds", "~/.simab-mnt/mine", "server"])
            self.assertNotIn("localOnly", self.store.data["projects"].get("mine") or {})
        self.assertTrue(os.path.isdir(self.folder), "the files stay on the computer")

    def test_chat_mounts_the_folder_before_claude_starts(self):
        """A new Local only project: the chat's Claude ran `cd ~/.simab-mnt/x` before the mount. Every failure
        says whose problem it is (the link, the computer, the server), never a bare "folder not found"."""
        pc = self.app.pc
        mine = {"name": "mine", "remote": "~/.simab-mnt/mine", "localOnly": pc.cfg()["id"]}
        with mock.patch.object(pc, "local_projects", return_value=[mine]), \
                mock.patch.object(pc, "remote", return_value={"mine": "ok"}) as rem:
            pc.state = "connecting"
            self.assertIn("still connecting", pc.ensure_mount("mine"))
            pc.state, pc.error = "error", "Connection timed out — retrying in 8s"
            why = pc.ensure_mount("mine")
            self.assertIn("not connected", why)
            self.assertIn("Connection timed out", why)
            self.assertFalse(rem.called)
            pc.state = "connected"
            self.assertEqual(pc.ensure_mount("other"), "", "not my Local only project")
            self.assertEqual(pc.ensure_mount("mine"), "")
            self.assertEqual(rem.call_count, 1)
            pc.ensure_mount("mine")
            self.assertEqual(rem.call_count, 1, "already mounted: no ssh")
            pc.ensure_mount("mine", force=True)
            self.assertEqual(rem.call_count, 2, "Claude stopped with 96/97: mounted again")
            rem.return_value = {"mine": "read: Connection reset by peer"}
            why = pc.ensure_mount("mine", force=True)
            self.assertIn("link to your computer failed", why)
            self.assertIn("Connection reset by peer", why)
            rem.return_value = {"mine": "sshfs is not on the server — ask its admin"}
            self.assertIn("The server cannot open folders", pc.ensure_mount("mine", force=True))
        c = sw.ChatSession.__new__(sw.ChatSession)
        seen, logged = [], []
        c.built = {"prepare": lambda force: seen.append(force) or "the link dropped",
                   "make_argv": mock.Mock(side_effect=RuntimeError("stop"))}
        c.exit_code, c.relay_key = 96, ""
        c._pc_arg = lambda: {}
        c._log = logged.append
        c.mode = c.model = c.session_id = c.effort = ""
        with self.assertRaises(RuntimeError):
            c._connect("start")
        self.assertEqual(seen, [True], "the chat mounts before Claude starts (forced after exit 96)")
        self.assertEqual(logged, [{"type": "_error", "text": "the link dropped"}], "the reason is shown in the chat")
        lo = sw.chat_remote_script("~/.simab-mnt/mine", "claude", [])
        self.assertIn("exit 96", lo.split(";")[0] + lo)
        self.assertIn("not reachable from the server", lo)
        self.assertIn("|| exit 97;", sw.chat_remote_script("/srv/p", "claude", []))

    def test_terminal_tab_of_the_computer(self):
        proj = {"name": "p", "remote": "/srv/p", "local": "", "localExists": False, "source": "shared", "endpoint": {}}
        b = sw.build_spec({"kind": "pcterm", "project": "p"}, sw.ServerConf("esi", "h", "22"), self.store, [proj])
        self.assertIn("-tt", b["argv"])
        self.assertIn("--term p", b["argv"][-1])
        self.assertEqual((b["spec"]["kind"], b["title"]), ("pcterm", "p · your computer"))

    def test_run_commands_follow_where_the_project_builds(self):
        cmd = {"id": "c1", "name": "api", "cmd": "go run .", "where": "server", "url": "", "cwd": ""}
        proj = {"name": "p", "remote": "/srv/p", "local": self.folder, "localExists": True, "source": "manual", "endpoint": {}}
        spec = {"kind": "run", "project": "p", "_cmd": cmd}
        built = sw.build_spec(dict(spec), sw.ServerConf("esi", "h"), self.store, [dict(proj, buildsOn="server")])
        self.assertEqual(built["spec"]["where"], "server")
        for on in ("computers", "local"):
            built = sw.build_spec(dict(spec), sw.ServerConf("esi", "h"), self.store, [dict(proj, buildsOn=on)])
            self.assertEqual(built["spec"]["where"], "local", on)


class LinkQuality(unittest.TestCase):
    def test_rtt_bars_and_traffic(self):
        srv = socket.socket()
        srv.bind(("127.0.0.1", 0))
        srv.listen(5)
        port = srv.getsockname()[1]
        self.assertIsInstance(sw.pc_rtt("127.0.0.1", port), float)
        srv.close()
        self.assertIsNone(sw.pc_rtt("127.0.0.1", port), "nobody answers")
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t}):
            app = sw.App(sw.Store(Path(t) / "gui.json"), sw.ServerConf("esi", "127.0.0.1", 22))
            hub = app.pc
            hub.state, hub.wanted = "connected", True
            for rtt, bars in ((20, 5), (90, 4), (200, 3), (400, 2), (900, 1), (None, 0)):
                hub.net["rtt"] = rtt
                self.assertEqual(hub.net_info()["bars"], bars, rtt)
            with mock.patch.object(sw, "pc_rtt", return_value=33.0):
                th = threading.Thread(target=hub._net_loop, args=(0.2,), daemon=True)
                th.start()
                time.sleep(0.3)
                hub.meter[0] += 100000                    # Claude reads files: down from the server's view = to it
                hub.meter[1] += 50000
                self.assertTrue(wait_for(lambda: hub.net["down"] > 0 and hub.net["up"] > 0, 3))
                self.assertEqual(hub.net_info()["rtt"], 33.0)
                self.assertEqual(hub.net_info()["bars"], 5)
                hub.wanted = False
                hub.wake.set()
                th.join(3)
            self.assertEqual(hub.net["down"], 0.0, "reset when the link stops")
            hub.state = "error"
            self.assertEqual(hub.net_info()["bars"], 0)


class Pairing(unittest.TestCase):
    """Connect a computer from the web version with a one-time link."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = os.path.join(self.tmp.name, "home")
        os.makedirs(self.home)
        self.envp = mock.patch.dict(os.environ, {"HOME": self.home, "USERPROFILE": self.home,
                                                 "XDG_CONFIG_HOME": os.path.join(self.home, ".config")})
        self.envp.start()
        self.keygen = mock.patch.object(sw, "ensure_ssh_key", lambda p: None)
        self.keygen.start()
        self.gate = sw.WebGate(Path(self.tmp.name) / "web", ["127.0.0.1:2222"], verify=lambda c, pw: None, start_loops=False)
        tok = self.gate.login("1.2.3.4", {"host": "127.0.0.1", "port": "2222", "user": "sara", "password": "x"})
        self.app = self.gate.app_for(tok)
        httpd = sw.make_web_server(self.gate, "127.0.0.1", 0, "", "")
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        self.port = httpd.server_address[1]
        self.added = []
        self.rp = mock.patch.object(sw, "remote_python", side_effect=lambda conf, code, args, **kw: self.added.append((conf.target, code, kw.get("stdin"))) or {})
        self.rp.start()

    def tearDown(self):
        self.rp.stop()
        self.keygen.stop()
        self.gate.shutdown()
        self.envp.stop()
        self.tmp.cleanup()

    def test_one_line_connects_a_new_computer(self):
        r = self.app.pc_api("POST", ["pair"], {})
        url = f"http://127.0.0.1:{self.port}/pair/{r['code']}"
        self.assertAlmostEqual(r["until"] - time.time(), sw.PAIR_TTL, delta=5)
        with self.assertRaises(sw.ApiError):
            self.app.pc.app.web = False
            sw.App.pc_api(self.app, "POST", ["pair"], {})          # only the web version makes links
        self.app.web = True
        self.assertEqual(sw.pair_computer(url), 0)                  # what install.sh runs on the new computer
        target, code, key = self.added[-1]
        self.assertEqual((target, code), ("sara@127.0.0.1", sw.ADD_KEY_PY))
        self.assertTrue(key.decode().startswith("ssh-ed25519 "))
        self.assertEqual(key.decode().strip(), Path(self.home, ".ssh", "id_ed25519.pub").read_text().strip())
        conf = sw.load_server_conf()
        self.assertEqual((conf.user, conf.host, str(conf.port)), ("sara", "127.0.0.1", "2222"))
        self.assertTrue(sw.Store().db.get("pc")["on"], "Computers turned on")
        self.assertEqual(sw.pair_computer(url), 1, "the link works once")
        self.assertEqual(sw.pair_computer("https://x/notalink"), 1)

    def test_link_rules(self):
        import http.client
        code = sw.pair_new(self.app.conf)["code"]

        def req(method, body=None):
            c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
            c.request(method, "/pair/" + code, body=json.dumps(body).encode() if body is not None else None,
                      headers={"Content-Type": "application/json"} if body is not None else {})
            r = c.getresponse()
            out = r.status, json.loads(r.read() or b"{}")
            c.close()
            return out
        self.assertEqual(req("GET"), (200, {"user": "sara", "host": "127.0.0.1", "port": "2222"}))
        self.assertEqual(req("POST", {"pubkey": "ssh-ed25519 AAAA; rm -rf ~"})[0], 400)
        self.assertEqual(req("POST", {"pubkey": "not a key"})[0], 400)
        self.assertEqual(self.added, [])
        self.assertEqual(req("POST", {"pubkey": "ssh-ed25519 " + "A" * 68 + " me@pc"})[0], 200)
        self.assertEqual(req("GET")[0], 404, "used")
        old = sw.pair_new(self.app.conf)["code"]
        sw.PAIRS[old]["until"] = time.time() - 1
        self.assertIsNone(sw.pair_take(old), "older than 10 minutes")

    def test_add_key_script(self):
        key = "ssh-ed25519 " + "B" * 68 + " me@pc"
        for _ in range(2):
            r = subprocess.run([sys.executable, "-c", sw.ADD_KEY_PY], input=key.encode(), env=dict(os.environ, HOME=self.home),
                               capture_output=True, timeout=10)
            self.assertEqual(r.returncode, 0, r.stderr)
        f = Path(self.home, ".ssh", "authorized_keys")
        self.assertEqual(f.read_text().count(key), 1, "added once")
        self.assertEqual(stat.S_IMODE(f.stat().st_mode), 0o600)


class ClaudeFolderOfLocalOnly(unittest.TestCase):
    def test_history_of_a_tilde_project(self):
        """~/.simab-mnt/x: Claude names its folder after the FULL path (-home-u--simab-mnt-x)."""
        with tempfile.TemporaryDirectory() as home:
            conv = "406d87df-cd6a-4644-a57b-16d6052ae571"
            name = __import__("re").sub(r"[^A-Za-z0-9]", "-", os.path.join(home, ".simab-mnt", "x"))
            d = Path(home, ".claude", "projects", name)
            d.mkdir(parents=True)
            (d / (conv + ".jsonl")).write_text(json.dumps({"type": "user", "message": {"role": "user", "content": "hi"}, "uuid": "u1"}) + "\n")
            self.assertEqual(sw.claude_project_dir("~/.simab-mnt/x"), "~/.simab-mnt/x")
            self.assertEqual(sw.claude_project_dir("/home/esi/shop"), "-home-esi-shop")
            env = dict(os.environ, HOME=home)
            for code, args in ((sw.REMOTE_HISTORY_PY, [conv, "", "50"]), (sw.REMOTE_TAIL_PY, [conv, "-1"]), (sw.REMOTE_LIST_PY, [])):
                r = subprocess.run([sys.executable, "-c", code, sw.claude_project_dir("~/.simab-mnt/x")] + args, env=env,
                                   capture_output=True, timeout=20)
                self.assertEqual(r.returncode, 0, r.stderr)
                self.assertNotIn(b"No such file", r.stderr + r.stdout)
            r = subprocess.run([sys.executable, "-c", sw.REMOTE_LIST_PY, "~/.simab-mnt/x"], env=env, capture_output=True, timeout=20)
            self.assertIn(conv.encode(), r.stdout, "History lists the conversation")


class SetupCheck(unittest.TestCase):
    def test_server_script(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home, PATH="/usr/bin:/bin")
            env.pop("ANTHROPIC_API_KEY", None)
            run = lambda: json.loads(subprocess.run([sys.executable, "-c", sw.SERVER_CHECK_PY], env=env, capture_output=True, timeout=20).stdout)
            r = run()
            self.assertEqual((r["claude"], r["login"]), ("", False))
            os.makedirs(os.path.join(home, ".local", "bin"))
            Path(home, ".local", "bin", "claude").write_text("#!/bin/sh\n")
            os.chmod(os.path.join(home, ".local", "bin", "claude"), 0o755)
            os.makedirs(os.path.join(home, ".claude"))
            Path(home, ".claude", ".credentials.json").write_text("{}")
            r = run()
            self.assertEqual((r["claude"], r["login"]), (os.path.join(home, ".local", "bin", "claude"), True))
            self.assertIn(r["sshfs"], ("system", "own", "apt", ""))

    def test_items(self):
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": t}):
            app = sw.App(sw.Store(Path(t) / "gui.json"), sw.ServerConf("esi", "h"))
            with mock.patch.object(app, "status", return_value={"ssh": "ok"}), \
                    mock.patch.object(sw, "remote_python", return_value={"claude": "/x/claude", "login": False, "sshfs": "apt", "fuse": True}), \
                    mock.patch.object(app, "prereqs", return_value={"items": [{"name": "mutagen", "ok": False}, {"name": "git", "ok": True}]}):
                items = {i["id"]: i for i in app.setup_check()["items"]}
            self.assertTrue(items["server"]["ok"] and items["claude"]["ok"])
            self.assertFalse(items["login"]["ok"])
            self.assertEqual(items["login"]["fix"], "login")
            self.assertEqual(items["tools"]["detail"], "missing: mutagen")
            self.assertTrue(items["computer"]["optional"] and items["sshfs"]["optional"])
            self.assertEqual(items["sshfs"]["fix"], "sshfs")
            with mock.patch.object(app, "status", return_value={"ssh": "error", "sshError": "Permission denied"}), \
                    mock.patch.object(app, "prereqs", return_value={"items": []}):
                items = {i["id"]: i for i in app.setup_check()["items"]}
            self.assertEqual((items["server"]["ok"], items["server"]["detail"]), (False, "Permission denied"))
            self.assertFalse(items["claude"]["ok"], "unknown without the server")


class SavedPrompts(unittest.TestCase):
    def test_server_file_and_conflict(self):
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home)

            def run(op, body=None):
                r = subprocess.run([sys.executable, "-c", sw.PROMPTS_PY, op], input=json.dumps(body or {}).encode(), env=env,
                                   capture_output=True, timeout=20)
                return json.loads(r.stdout)
            self.assertEqual(run("get"), {"rev": 0, "prompts": []})
            p = [{"id": "abcd1234", "name": "تست", "text": "بنویس", "project": ""}]
            self.assertEqual(run("put", {"rev": 0, "prompts": p}), {"rev": 1, "prompts": p})
            self.assertTrue(run("put", {"rev": 0, "prompts": []})["conflict"], "changed on another device")
            self.assertEqual(run("get")["prompts"], p)

    def test_clean(self):
        out = sw.clean_prompts([{"name": "a", "text": "b"}, {"id": "abcd1234", "name": "c", "text": "d", "project": "shop"}])
        self.assertRegex(out[0]["id"], r"^[0-9a-f]{8}$")
        self.assertEqual(out[1], {"id": "abcd1234", "name": "c", "text": "d", "project": "shop"})
        for bad in ("x", [{"name": "", "text": "b"}], [{"name": "a"}], [{}] * 201):
            with self.assertRaises(sw.ApiError):
                sw.clean_prompts(bad)


class ChatSearch(unittest.TestCase):
    def test_finds_text_inside_conversations(self):
        with tempfile.TemporaryDirectory() as home:
            import re as _re
            mk = lambda path: _re.sub(r"[^A-Za-z0-9]", "-", path)
            d1 = Path(home, ".claude", "projects", mk("/srv/shop"))
            d2 = Path(home, ".claude", "projects", mk(os.path.join(home, ".simab-mnt", "lo")))
            d3 = Path(home, ".claude", "projects", "-elsewhere")
            for d in (d1, d2, d3):
                d.mkdir(parents=True)
            line = lambda typ, content: json.dumps({"type": typ, "message": {"role": typ, "content": content}})
            (d1 / "aaaa.jsonl").write_text("\n".join([line("user", "fix the payment page"), line("assistant", [{"type": "text", "text": "The Refund button was broken."}])]) + "\n")
            (d2 / "bbbb.jsonl").write_text(line("user", "add a refund report") + "\n")
            (d3 / "cccc.jsonl").write_text(line("user", "refund in another place") + "\n")
            (d1 / "dddd.jsonl").write_text(json.dumps({"type": "user", "isMeta": True, "message": {"content": "refund meta"}}) + "\n")
            env = dict(os.environ, HOME=home)

            def search(q, only=False):
                r = subprocess.run([sys.executable, "-c", sw.CHAT_SEARCH_PY], env=env, capture_output=True, timeout=20,
                                   input=json.dumps({"q": q, "dirs": {"shop": "/srv/shop", "lo": "~/.simab-mnt/lo"}, "only": only}).encode())
                return json.loads(r.stdout)["hits"]
            hits = {h["id"]: h for h in search("REFUND")}
            self.assertEqual(set(hits), {"aaaa", "bbbb", "cccc"}, "meta lines are not searched")
            self.assertEqual((hits["aaaa"]["project"], hits["aaaa"]["who"], hits["aaaa"]["title"]), ("shop", "assistant", "fix the payment page"))
            self.assertIn("Refund button", hits["aaaa"]["snippet"])
            self.assertEqual(hits["bbbb"]["project"], "lo", "a ~ project (Local only) is found too")
            self.assertEqual(hits["cccc"]["project"], "", "not one of the projects: shown, cannot be opened")
            self.assertEqual({h["id"] for h in search("refund", only=True)}, {"aaaa", "bbbb"})


class SpeedTest(unittest.TestCase):
    def test_measures_down_and_up_over_ssh(self):
        calls = []

        def run(argv, data=None):
            calls.append((argv[-1], len(data or b"")))
            time.sleep(0.05)
            out = b"\0" * (1 << 20) if argv[-1].startswith("head -c") else b""
            return subprocess.CompletedProcess(argv, 0, out, b"")
        with mock.patch.object(sw, "pc_rtt", return_value=42.0):
            r = sw.ssh_speed(sw.ServerConf("esi", "h", "22"), down_bytes=1 << 20, up_bytes=1 << 19, run=run)
        self.assertEqual([c[0] for c in calls], ["true", "head -c 1048576 /dev/zero", "cat >/dev/null"])
        self.assertEqual(calls[2][1], 1 << 19, "the upload is really sent")
        self.assertEqual(r["rtt"], 42.0)
        self.assertTrue(0 < r["down"] < 1000 and 0 < r["up"] < 1000)
        with mock.patch.object(sw, "pc_rtt", return_value=None), self.assertRaises(sw.ApiError):
            sw.ssh_speed(sw.ServerConf("esi", "h"), run=lambda a, d=None: subprocess.CompletedProcess(a, 255, b"", b""))


class PhoneAccess(unittest.TestCase):
    """MFA unlock: the key and the check on the computer; the web keeps only a token in memory."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.envp = mock.patch.dict(os.environ, {"XDG_CONFIG_HOME": self.tmp.name})
        self.envp.start()
        self.store = sw.Store(Path(self.tmp.name) / "gui.json")
        self.app = sw.App(self.store, sw.ServerConf("esi", "h"))
        self.hub = self.app.pc

    def tearDown(self):
        self.envp.stop()
        self.tmp.cleanup()

    def mfa_on(self):
        key = self.hub.mfa_setup("Phone")["secret"]
        self.hub.mfa_add(sw.totp_code(key, int(time.time() // 30) - 1))
        return key

    def test_key_stays_here_and_a_code_works_once(self):
        with self.assertRaises(sw.ApiError):
            self.hub.unlock("123456", "web")                     # phone access off
        key = self.mfa_on()
        pub = self.hub.public()["config"]
        self.assertNotIn("mfa", pub)
        self.assertNotIn("secret", pub)
        self.assertTrue(pub["mfaOn"])
        code = sw.totp_code(key, int(time.time() // 30))
        u = self.hub.unlock(code, "Chrome on Android")
        self.assertIsNotNone(self.hub.unlocked(u["token"]))
        self.assertIsNone(self.hub.unlocked("other"))
        with self.assertRaises(sw.ApiError):
            self.hub.unlock(code, "web")                         # the same code again
        self.assertEqual(self.hub.remote_access()["unlocks"][0]["by"], "Phone · Chrome on Android")
        self.hub.lock_out("all")
        self.assertIsNone(self.hub.unlocked(u["token"]))

    def test_wrong_codes_are_limited(self):
        self.mfa_on()
        for _ in range(sw.PC_MFA_FAILS):
            with self.assertRaises(sw.ApiError):
                self.hub.unlock("000000", "web")
        with self.assertRaises(sw.ApiError) as e:
            self.hub.unlock("000000", "web")
        self.assertEqual(e.exception.status, 429)
        self.assertEqual(self.hub.remote_access()["log"][0]["kind"], "unlock-failed")

    def test_unlock_ends_after_an_hour_and_mfa_off_locks_all(self):
        key = self.mfa_on()
        u = self.hub.unlock(sw.totp_code(key, int(time.time() // 30)), "web")
        self.hub.unlocks[u["id"]]["until"] = time.time() - 1
        self.assertIsNone(self.hub.unlocked(u["token"]))
        u = self.hub.unlock(sw.totp_code(key, int(time.time() // 30) + 1), "web")
        self.assertEqual(self.app.pc_api("POST", ["disconnect"], {"id": u["id"]})["unlocks"], [])
        a = self.app.pc_api("POST", ["mfa"], {"op": "off"})          # here: no code needed
        self.assertFalse(a["mfa"])
        self.assertEqual((a["unlocks"], a["devices"]), ([], []))

    def test_each_device_has_its_own_key(self):
        phone = self.mfa_on()
        self.assertEqual(self.app.pc_api("POST", ["mfa"], {"op": "setup", "name": "Tablet"})["uri"].count("Tablet"), 1)
        tab = self.hub.cfg()["mfaNew"]["key"]
        with self.assertRaises(sw.ApiError):
            self.hub.unlock(sw.totp_code(tab, int(time.time() // 30)), "web")      # not added until its first code
        a = self.app.pc_api("POST", ["mfa"], {"op": "on", "code": sw.totp_code(tab, int(time.time() // 30) - 1)})
        self.assertEqual([d["name"] for d in a["devices"]], ["Phone", "Tablet"])
        self.assertNotIn("key", a["devices"][0])
        self.assertNotIn("mfaDevs", self.hub.public()["config"])
        step = int(time.time() // 30)
        up = self.hub.unlock(sw.totp_code(phone, step), "Safari")
        ut = self.hub.unlock(sw.totp_code(tab, step), "Chrome")
        self.assertTrue(self.hub.remote_access()["unlocks"][1]["by"].startswith("Tablet"))
        tid = a["devices"][1]["id"]
        a = self.app.pc_api("POST", ["mfa"], {"op": "remove", "id": tid})
        self.assertEqual([d["name"] for d in a["devices"]], ["Phone"])
        self.assertIsNone(self.hub.unlocked(ut["token"]), "the removed device is disconnected")
        self.assertIsNotNone(self.hub.unlocked(up["token"]))
        with self.assertRaises(sw.ApiError):
            self.hub.unlock(sw.totp_code(tab, step + 1), "web")
        self.app.web = True
        with self.assertRaises(sw.ApiError) as e:
            self.app.pc_api("POST", ["mfa"], {"op": "off"})
        self.assertEqual(e.exception.status, 403)

    def test_the_old_single_key_becomes_a_device(self):
        key = "JBSWY3DPEHPK3PXP"
        self.app.store.db.put("pc", dict(self.hub.cfg(), mfa=key, mfaOn=True, mfaStep=0))
        self.assertEqual([d["name"] for d in self.hub.remote_access()["devices"]], ["Phone"])
        self.assertIn("token", self.hub.unlock(sw.totp_code(key, int(time.time() // 30)), "web"))

    def test_tickets_once_per_project(self):
        key = self.mfa_on()
        u = self.hub.unlocks[self.hub.unlock(sw.totp_code(key, int(time.time() // 30)), "web")["id"]]
        t = self.hub.ticket(u, "proj")
        self.assertIsNone(self.hub.take_ticket(t, "other"), "for that project only")
        t = self.hub.ticket(u, "proj")
        self.assertIs(self.hub.take_ticket(t, "proj"), u)
        self.assertIsNone(self.hub.take_ticket(t, "proj"), "once")

    def test_trust_comes_from_this_computer(self):
        self.assertIsNone(self.hub.cfg()["trusted"])
        with mock.patch.object(sw, "remote_python", return_value={"devices": [], "builds": {"a": "computers", "b": "server"}}):
            self.app.pc_devices(cached=False)                  # an older version: what was chosen is kept once
            self.assertEqual(self.hub.cfg()["trusted"], ["a"])
            self.hub.trust("a", False)
            self.app.pc_devices(cached=False)
        self.assertEqual(self.hub.cfg()["trusted"], [], "later the server's list never adds to it")

    def test_web_keeps_the_token_in_memory_and_sends_it_over_stdin(self):
        web = sw.App(self.store, sw.ServerConf("esi", "h"), web=True)
        calls = []

        def remote(conf, code, args, **kw):
            calls.append((args, json.loads(kw["stdin"]) if kw.get("stdin") else None))
            body = calls[-1][1] or {}
            if body.get("op") == "unlock":
                return {"token": "tok-1", "until": time.time() + 3600, "id": "aaaaaaaaaaaa"}
            if body.get("op") == "ticket":
                return {"ticket": "tick-1"}
            return {"asks": [], "online": 1}
        dev = "0123456789ab"
        with mock.patch.object(sw, "remote_python", side_effect=remote):
            with self.assertRaises(sw.ApiError):
                web.pc_api("POST", ["unlock"], {"dev": dev, "code": "12"})
            r = web.pc_api("POST", ["unlock"], {"dev": dev, "code": "123 456", "by": "Mozilla/5.0 (Linux; Android 14) Chrome/130"})
            self.assertIn(dev, r["unlocked"])
            self.assertEqual(calls[-1][1]["by"], "Chrome on Android")
            self.assertIn(dev, web.pc_remote_asks()["unlocked"])
            web.pc_api("POST", ["remote-answer"], {"dev": dev, "id": "aaaaaaaaaaaa", "answer": "once"})
            args, body = calls[-1]
            self.assertEqual(args, ["call", dev])
            self.assertEqual(body["toks"], {dev: "tok-1"})
            self.assertNotIn("tok-1", json.dumps(args), "never in a command line (ps shows it)")
            self.assertEqual(web.pc_ticket("proj"), "tick-1")
            self.assertEqual(web.pc_api("POST", ["lock"], {"dev": dev})["unlocked"], {})
            self.assertEqual(calls[-1][1]["op"], "lock")
            self.assertEqual(web.pc_ticket("proj"), "", "locked: no ticket")

    def test_terminal_tab_carries_the_ticket_not_the_spec(self):
        built = sw.build_spec({"kind": "pcterm", "project": "", "_ticket": "tick-1"}, sw.ServerConf("esi", "h"), self.store, [])
        self.assertIn("--ticket tick-1", built["argv"][-1])
        self.assertNotIn("_ticket", json.dumps(built["spec"]))


class GitStaysOnServer(unittest.TestCase):
    """The computer's synced copy may have no .git: git-only commands stay on the server."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.f = os.path.join(self.tmp.name, "onpc")
        Path(self.f).write_text(sw.ONPC_PY)
        self.repo = os.path.join(self.tmp.name, "repo")
        os.makedirs(os.path.join(self.repo, ".git"))
        os.makedirs(os.path.join(self.repo, "sub"))

    def hook(self, cmd, cwd):
        r = subprocess.run([sys.executable, self.f, "--hook"], input=json.dumps(
            {"tool_input": {"command": cmd}, "cwd": cwd}).encode(), capture_output=True, timeout=20)
        return r.stdout.decode()

    def test_git_only_stays(self):
        for c in ("git status", "cd sub && git log --oneline | head -5", "git add -A && git commit -m x; git push"):
            self.assertEqual(self.hook(c, os.path.join(self.repo, "sub")), "", c)

    def test_other_commands_go_to_the_computer(self):
        for c in ("npm test", "git pull && npm i", "ls"):
            self.assertIn("updatedInput", self.hook(c, self.repo), c)
        self.assertIn("updatedInput", self.hook("git status", self.tmp.name))      # no repo here

    def test_onserver_prefix_stays_here(self):
        out = json.loads(self.hook("onserver rm -rf .synctmp && ls", self.repo))
        self.assertEqual(out["hookSpecificOutput"]["updatedInput"]["command"], "rm -rf .synctmp && ls",
                         "prefix removed, nothing wrapped in onpc")
        self.assertIn("onserver", sw.PC_HINT)
        self.assertIn("onserver", sw.PC_LOCAL_HINT)


class ComputersModalNoSideScroll(unittest.TestCase):
    def test_css(self):
        css = (Path(sw.__file__).parent / "static" / "app.css").read_text()
        self.assertIn(".modal.pcm .set-pane { overflow-x: hidden; overflow-wrap: anywhere; }", css)
        self.assertIn(":where(.modal.pcm .set-pane *) { min-width: 0; max-width: 100%; }", css)


class DenyListAskNeverAuto(unittest.TestCase):
    """A deny-list command (ask with "warn") is never answered by the window on its own."""
    def test_js(self):
        st = Path(sw.__file__).parent / "static"
        js = (st / "computers.js").read_text()
        self.assertIn("if (!a.warn && mode === 'chat' && tabs.some", js, "auto chat skips only normal asks")
        self.assertIn("if (!a.warn && (v === 'all'", js, "changing the mode does not answer it")
        self.assertIn("a.warn ? null : b('Always allow this'", (st / "chat.js").read_text())


class LowPriority(unittest.TestCase):
    """Builds of the chats must not freeze the user's desktop: they run at a low priority."""

    @unittest.skipIf(sw.IS_WIN or not shutil.which("nice"), "posix with nice")
    def test_command_runs_niced(self):
        argv = sw.pc_shell_argv("cat /proc/self/stat")
        self.assertEqual(argv[:3], [shutil.which("nice"), "-n", "10"])
        out = subprocess.run(sw.pc_shell_argv("nice"), capture_output=True, text=True).stdout.strip()
        self.assertEqual(int(out), os.nice(0) + 10 if os.nice(0) + 10 <= 19 else 19)

    def test_windows_flags_below_normal(self):
        self.assertTrue(sw.PC_RUN_FLAGS & 0x00004000)
        self.assertTrue(sw.PC_RUN_FLAGS & 0x08000000)
