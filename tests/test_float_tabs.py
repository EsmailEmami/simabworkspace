import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from gui import float_tabs, server


class FloatingTabs(unittest.TestCase):
    def test_pin_above_on_monitor_left_of_primary(self):
        window = Mock()
        window.get_geometry.return_value = (-1200, 0, 380, 500)
        area = SimpleNamespace(x=-1920, y=30, width=1920, height=1050)
        enums = SimpleNamespace(WindowGravity=SimpleNamespace(STATIC=10),
                                WindowMoveResizeMask=SimpleNamespace(X=1, Y=2))
        float_tabs.position(window, area, enums)
        window.pin.assert_called_once_with()
        window.make_above.assert_called_once_with()
        window.set_geometry.assert_called_once_with(10, 3, -392, 568, 380, 500)

    @patch.object(server.subprocess, "run")
    def test_only_local_generated_marker(self, run):
        handler = Mock()
        handler.app.web = True
        handler._body.return_value = {"marker": "a" * 32}
        def request():
            return server.Handler._api(handler, "POST", "/api/float-tabs", {})
        with self.assertRaises(server.ApiError):
            request()
        handler.app.web = False
        handler._body.return_value = {"marker": "Workspace"}
        with self.assertRaises(server.ApiError):
            request()
        run.assert_not_called()
        handler._body.return_value = {"marker": "a" * 32}
        run.return_value.returncode = 0
        with patch.dict(server.os.environ, DISPLAY=":0"), patch.object(server.sys, "platform", "linux"):
            self.assertTrue(request()["pinned"])
            run.return_value.returncode = 1
            self.assertFalse(request()["pinned"])
