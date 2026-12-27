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
        window.set_geometry.assert_called_once_with(10, 3, -434, 305, 380, 500)

    def test_small_borderless_edge_on_all_desktops(self):
        gtk, gdk, monitor, screen, target = [Mock() for _ in range(5)]
        edge = gtk.Window.return_value
        edge.get_size.return_value = (44, 48)
        monitor.get_workarea.return_value = SimpleNamespace(x=1920, y=30, width=1920, height=1050)
        float_tabs.dock(target, screen, monitor, gtk, gdk, Mock())
        edge.set_decorated.assert_called_once_with(False)
        edge.stick.assert_called_once_with()
        edge.set_keep_above.assert_called_once_with(True)
        edge.move.assert_called_with(3796, 531)
        screen.connect.call_args.args[1](screen, target)
        edge.destroy.assert_called_once_with()

    def test_edge_button_toggles_panel(self):
        window = Mock()
        window.is_minimized.return_value = True
        float_tabs.toggle(window, 123)
        window.unminimize.assert_called_once_with(123)
        window.activate.assert_called_once_with(123)
        window.is_minimized.return_value = False
        float_tabs.toggle(window, 456)
        window.minimize.assert_called_once_with()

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
