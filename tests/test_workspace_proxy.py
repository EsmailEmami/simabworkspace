import os
from pathlib import Path
import socket
import sys
import threading
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gui"))
import server as sw
import workspace_proxy as proxy


class ProxyTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = sw.Store(self.root / "gui.json")
        self.conf = sw.ServerConf("user", "sample.example", "2200")
        self.ai = dict(aiProxyOn=True, aiProxyMode="socks5", aiProxyAddress="localhost:1080")
        self.ssh = dict(sshProxyOn=True, sshProxyMode="http", sshProxyAddress="localhost:8080")

    def test_scopes_and_chat_launch(self):
        s = self.store.update_settings(self.ai)
        self.assertFalse(s["sshProxyOn"])
        self.assertEqual(sw.chat_proxy(s)[-2:], ["socks5", "localhost:1080"])
        for agent in ("claude", "codex-server"):
            built = sw.build_chat({"kind": "chat", "agent": agent}, self.conf, self.store, [])
            cmd = built["make_argv"]("default", "", "")[-1]
            self.assertIn("chat socks5 localhost:1080", cmd)
        s = self.store.update_settings(dict(self.ssh, aiProxyOn=False))
        self.assertTrue(s["sshProxyOn"])
        self.assertEqual(sw.chat_proxy(s, remote=True), [])
        self.assertEqual(s["aiProxyAddress"], "localhost:1080")

    def test_validation(self):
        for addr in ("user:pw@host:80", "host:0", "host:65536", "x:80;id", "x:22\nHost *", ""):
            with self.assertRaises(sw.ApiError):
                self.store.update_settings(dict(self.ssh, sshProxyAddress=addr))
        self.assertFalse(self.store.settings["sshProxyOn"])

    def test_config_preserves_existing_content(self):
        path = self.root / "config"
        old = b"Host work\r\n  User steve\r\n"
        path.write_bytes(old)
        with mock.patch.object(sw, "home_path", return_value=path):
            for _ in range(2):
                sw.ssh_proxy_config(self.conf, self.ssh)
            self.assertEqual(path.read_text().count("ProxyCommand"), 1)
            self.assertIn("ssh http localhost:8080 sample.example %p", path.read_text())
            self.assertNotIn("ControlMaster=auto", sw.ssh_base(self.conf))
            sw.ssh_proxy_config(self.conf, {})
            self.assertEqual(path.read_bytes(), old)

    @mock.patch.object(proxy.urllib.request, "proxy_bypass", return_value=False)
    def test_system(self, bypass):
        with mock.patch.object(proxy.urllib.request, "getproxies", return_value={"all": "socks5h://localhost:9000"}):
            self.assertEqual(proxy.endpoint("system", "-", "example.org"), ("socks5", "localhost", 9000))
        with mock.patch.object(proxy, "desktop_proxies", return_value={}):
            with self.assertRaises(ValueError):
                proxy.endpoint("system", "-", "example.org")

    def test_tunnel_and_banner(self):
        for scheme in ("http", "socks5"):
            left, right = socket.socketpair()
            with left, right, mock.patch.object(socket, "create_connection", return_value=left):
                if scheme == "http":
                    right.sendall(b"HTTP/1.1 200 OK\r\nX: y\r\n\r\n")
                else:
                    right.sendall(bytes([5, 0, 5, 0, 0, 1]) + bytes(6))
                right.sendall(b"SSH-2.0-Test\r\n")
                result = proxy.probe(scheme, "localhost:8080", "sample.example", 2200, ssh=True)
                self.assertEqual(result["protocol"], scheme.upper())
                self.assertIn(b"sample.example", right.recv(1024))

    def test_rejection(self):
        left, right = socket.socketpair()
        with left, right, mock.patch.object(socket, "create_connection", return_value=left):
            right.sendall(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")
            with self.assertRaisesRegex(OSError, "CONNECT rejected"):
                proxy.probe("http", "localhost:8080", "example.org", 443)

    def test_remote_probe(self):
        app = mock.Mock(web=False, conf=self.conf)
        with mock.patch.object(sw, "remote_python", return_value={"ms": 10}) as run:
            sw.test_workspace_proxy(app, dict(self.ai, target="claude"))
            self.assertEqual(run.call_args.args[2], ["test", "socks5", "localhost:1080", "api.anthropic.com"])
            self.assertFalse(self.store.settings["aiProxyOn"])

    def test_http_child_environment(self):
        with mock.patch.dict(os.environ, {}, clear=True), mock.patch.object(os, "execvp", side_effect=SystemExit):
            with self.assertRaises(SystemExit):
                proxy.launch("http", "localhost:8888", ["codex"])
            self.assertEqual(os.environ["HTTPS_PROXY"], "http://localhost:8888")
            self.assertEqual(os.environ["http_proxy"], os.environ["HTTPS_PROXY"])
            with self.assertRaises(SystemExit):
                proxy.launch("off", "-", ["codex"])
            self.assertNotIn("HTTPS_PROXY", os.environ)

    def test_socks_adapter(self):
        client, adapter = socket.socketpair()
        upstream, peer = socket.socketpair()
        with client, adapter, upstream, peer, mock.patch.object(socket, "create_connection", return_value=upstream):
            client.settimeout(3)
            peer.settimeout(3)
            server = mock.Mock(proxy=("socks5", "localhost", 1080))
            thread = threading.Thread(target=proxy.Connect, args=(adapter, None, server), daemon=True)
            thread.start()
            client.sendall(b"CONNECT example.org:443 HTTP/1.1\r\nHost: example.org\r\n\r\n")
            self.assertEqual(proxy.read_exact(peer, 3), bytes([5, 1, 0]))
            peer.sendall(bytes([5, 0]))
            self.assertEqual(proxy.read_exact(peer, 18), bytes([5, 1, 0, 3, 11]) + b"example.org\x01\xbb")
            peer.sendall(bytes([5, 0, 0, 1]) + bytes(6))
            response = b"HTTP/1.1 200 OK\r\n\r\n"
            self.assertEqual(proxy.read_exact(client, len(response)), response)
            client.sendall(b"ping")
            self.assertEqual(proxy.read_exact(peer, 4), b"ping")
            peer.sendall(b"pong")
            self.assertEqual(proxy.read_exact(client, 4), b"pong")
            client.shutdown(socket.SHUT_WR)
            peer.shutdown(socket.SHUT_WR)
            thread.join(3)
            self.assertFalse(thread.is_alive())

    @mock.patch.object(sys, "platform", "linux")
    @mock.patch.object(proxy.urllib.request, "getproxies", return_value={})
    @mock.patch.object(proxy.subprocess, "check_output", side_effect=["'manual'", "''", "'localhost'", "8080"])
    def test_linux_desktop(self, command, proxies):
        self.assertEqual(proxy.desktop_proxies(), {"http": "localhost:8080"})
