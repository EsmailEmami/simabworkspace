import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gui"))
import server


@unittest.skipUnless(sys.platform.startswith("linux") and sys.version_info >= (3, 11), "Linux SSH helper")
class ProjectTrust(unittest.TestCase):
    def setUp(self):
        import codex_trust
        self.configure = codex_trust.configure
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.path = self.home / ".simab-mnt" / "demo"
        self.path.mkdir(parents=True)
        self.registry = self.home / ".cache/simabworkspace/pc/projects.json"
        self.registry.parent.mkdir(parents=True)
        self.registry.write_text(json.dumps({str(self.path): "local", str(self.home): "local",
                                             str(self.path.parent / "other"): "computers"}))
        self.config = self.home / ".codex/config.toml"
        self.config.parent.mkdir()
        self.config.write_text('model = "old"\n[features]\nfoo = true\n')

    def test_quiet_without_project_trust(self):
        import tomllib
        with patch.object(Path, "is_mount", return_value=True):
            for initial in ["", "suppress_unstable_features_warning = false # keep\n"]:
                self.config.write_text(initial + "[features]\nfoo = true\n")
                self.configure(self.home, "demo", suppress=True)
                self.assertEqual(tomllib.loads(self.config.read_text()),
                                 {"features": {"foo": True}, "suppress_unstable_features_warning": True})

    def test_scoped_backup_idempotent(self):
        import tomllib
        old = self.config.read_bytes()
        with patch.object(Path, "is_mount", return_value=True):
            self.assertEqual(self.configure(self.home, "demo")["added"], 1)
            self.assertEqual(self.configure(self.home, "demo")["added"], 0)
        data = tomllib.loads(self.config.read_text())
        self.assertEqual(data["projects"], {str(self.path): {"trust_level": "trusted"}})
        self.assertEqual(data["features"], {"foo": True})
        self.assertEqual(self.config.stat().st_mode & 0o777, 0o600)
        self.assertEqual([x.read_bytes() for x in self.config.parent.glob("config.backup-*")], [old])

    def test_trust_exact_server_project_path(self):
        import tomllib
        project = self.home / "workspace" / "sanammarket"
        project.mkdir(parents=True)
        self.configure(self.home, "sanammarket", path=str(project))
        self.assertEqual(tomllib.loads(self.config.read_text())["projects"],
                         {str(project): {"trust_level": "trusted"}})

    def test_no_blanket_trust_or_unmounted_folder(self):
        for name in ["other", "../demo", "demo", "missing"]:
            with self.assertRaises(ValueError):
                self.configure(self.home, name)
        self.assertNotIn("trust_level", self.config.read_text())

    def test_only_account_project(self):
        app = Mock()
        app.store.settings = {}
        app._project_conf.return_value = server.ServerConf("user", "host")
        with patch.object(server, "remote_python") as run:
            app._project.return_value = {"remote": "/tmp/demo"}
            for name in ("../demo", None):
                with self.assertRaises(server.ApiError):
                    server.App.trust_codex_mount(app, name)
            server.App.trust_codex_mount(app, "demo")
            self.assertEqual(run.call_args.args[2], ["demo", "--path", "/tmp/demo"])
            app._project.return_value = {"remote": "~/.simab-mnt/demo"}
            server.App.trust_codex_mount(app, "demo")
            self.assertEqual(run.call_args.args[2], ["demo", "--path", "~/.simab-mnt/demo"])
