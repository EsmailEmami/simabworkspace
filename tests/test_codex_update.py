import io
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gui"))
import codex_update as update
import server


class CodexUpdate(unittest.TestCase):
    def test_api_permissions_and_pinned_version(self):
        app = Mock(conf=server.ServerConf("user", "host"))
        app.store.settings = {}
        with patch.object(server, "remote_python") as run:
            app.admin_usage.return_value = {"admin": False}
            for action in ("version", "check", "update"):
                with self.assertRaises(server.ApiError) as err:
                    server.App.codex_version(app, action, "0.177.4")
                self.assertEqual(err.exception.status, 403)
            app.admin_usage.return_value = {"admin": True}
            for invalid in ("latest", "1.2.3;exit", None, "1.2.3-alpha"):
                with self.assertRaises(server.ApiError):
                    server.App.codex_version(app, "update", invalid)
            run.assert_not_called()
            server.App.codex_version(app, "update", "0.177.4")
            self.assertEqual(run.call_args.args[2], ["update", "0.177.4"])

    def test_version_check_does_not_install(self):
        with patch.object(update, "version", return_value="0.99.0"), patch.object(update, "latest") as latest:
            self.assertEqual(update.request("version")["version"], "0.99.0")
            latest.assert_not_called()
            for v, available in [("0.100.0", True), ("0.99.0", False), ("0.98.0", False)]:
                latest.return_value = v
                self.assertEqual(update.request("check")["available"], available)

    def test_reject_unsafe_archive(self):
        for name in ("../outside", "/absolute", "bin/../../escape"):
            with tempfile.TemporaryDirectory() as tmp:
                f = io.BytesIO()
                with tarfile.open(fileobj=f, mode="w:gz") as tar:
                    tar.addfile(tarfile.TarInfo("package/vendor/test/" + name))
                f.seek(0)
                with self.assertRaises(ValueError):
                    update.unpack(f, Path(tmp), "test")

    def test_switch_and_rollback(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(update, "ROOT", Path(tmp)):
            current = Path(tmp) / "current"
            current.symlink_to("old")
            with patch.object(update, "download"), patch.object(update, "version") as version:
                version.side_effect = ["1.2.3", "wrong"]
                with self.assertRaises(ValueError):
                    update.activate("1.2.3")
                self.assertEqual(str(current.readlink()), "old")
                version.side_effect = ["1.2.3", "1.2.3"]
                update.activate("1.2.3")
                self.assertEqual(current.resolve().name, "codex-1.2.3")
