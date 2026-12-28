import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from gui import float_tabs, server


class FloatingTabs(unittest.TestCase):
    def test_question_preview_sizes_to_persian_text(self):
        try:
            import gi
            gi.require_version("Pango", "1.0")
            gi.require_version("PangoCairo", "1.0")
            from gi.repository import Pango, PangoCairo
        except (ImportError, ValueError):
            self.skipTest("optional Linux desktop renderer")
        context = PangoCairo.FontMap.get_default().create_context()

        def measure(note):
            return float_tabs.preview_layout(context, Pango, "cheshmeh · CLAUDE.md",
                                             "Attention", {"question": True, "note": note}, 320)
        short = measure("ادامه بدهیم؟")
        long = measure("برای تایید درخواست کدام روش را انتخاب کنیم؟ " * 15)
        self.assertEqual(short[0].get_text(), "cheshmeh")
        self.assertEqual(short[2].get_text(), "Reply  ↗")
        self.assertLess(short[-1], long[-1])
        self.assertLessEqual(long[1].get_line_count(), 4)
        self.assertEqual(long[-1] - long[4] - long[2].get_pixel_size()[1], 14)
        self.assertTrue(long[1].is_ellipsized())

    def test_pin_above_on_monitor_left_of_primary(self):
        window = Mock()
        window.get_geometry.return_value = (-1200, 0, 380, 500)
        area = SimpleNamespace(x=-1920, y=30, width=1920, height=1050)
        enums = SimpleNamespace(WindowGravity=SimpleNamespace(STATIC=10),
                                WindowMoveResizeMask=SimpleNamespace(X=1, Y=2))
        float_tabs.position(window, area, enums)
        window.pin.assert_called_once_with()
        window.make_above.assert_called_once_with()
        window.set_geometry.assert_called_once_with(10, 3, -450, 305, 380, 500)

    def test_small_borderless_edge_on_all_desktops(self):
        gtk, gdk, monitor, screen, target = [Mock() for _ in range(5)]
        edge = gtk.Window.return_value
        edge.get_size.return_value = (44, 48)
        monitor.get_workarea.return_value = SimpleNamespace(x=1920, y=30, width=1920, height=1050)
        gtk.Box.return_value.get_children.return_value = []
        gdk.EventMask.BUTTON_PRESS_MASK = 1
        gdk.EventMask.BUTTON_RELEASE_MASK = 2
        gdk.EventMask.BUTTON1_MOTION_MASK = 4
        picked = Mock()
        update = float_tabs.dock(target, screen, monitor, gtk, gdk, picked)
        update([[1, "A", "Working", True], [2, "B", "Attention", False]])
        self.assertEqual(gtk.Button.call_count, 3)
        gtk.EventBox.return_value.set_size_request.assert_called_once_with(52, 38)
        gtk.Button.return_value.set_size_request.assert_called_once_with(52, 38)
        gtk.ScrolledWindow.return_value.set_size_request.assert_called_with(52, 110)
        edge.resize.assert_called_with(52, 110 + 2 * (38 + 6))
        gtk.Button.return_value.set_has_tooltip.assert_called_with(True)
        button = gtk.Button.return_value
        target.is_minimized.return_value = False
        button.connect.call_args.args[1](button, 2)
        picked.assert_called_once_with(2)
        target.activate.assert_called_once()
        target.minimize.assert_not_called()
        button.connect.call_args.args[1](button, 2)
        target.minimize.assert_called_once()
        update([[2, "B", "Done", True, {"unread": 3, "face": 5}]])
        self.assertEqual((button.face, button.unread), (5, 3))
        self.assertEqual(gtk.Button.call_count, 3)
        self.assertEqual(button.status, "Done")
        edge.set_decorated.assert_called_once_with(False)
        edge.stick.assert_called_once_with()
        edge.set_keep_above.assert_called_once_with(True)
        edge.move.assert_called_with(3796, 531)
        screen.connect.call_args.args[1](screen, target)
        edge.destroy.assert_called_once_with()

    def test_control_symbols_share_the_same_visual_center(self):
        try:
            import cairo
        except ImportError:
            self.skipTest("optional Linux desktop renderer")
        gtk, gdk = Mock(), Mock()
        gdk.EventMask = SimpleNamespace(BUTTON_PRESS_MASK=1, BUTTON_RELEASE_MASK=2, BUTTON1_MOTION_MASK=4)
        float_tabs.dock(Mock(), Mock(), Mock(), gtk, gdk, Mock())
        for widget in (gtk.DrawingArea.return_value, gtk.Button.return_value):
            _, draw, plus = next(c.args for c in widget.connect.call_args_list if c.args[0] == "draw")
            widget.get_allocated_width.return_value = 52
            widget.get_allocated_height.return_value = 38
            surface = cairo.RecordingSurface(cairo.CONTENT_COLOR_ALPHA, None)
            draw(widget, cairo.Context(surface), plus)
            x, y, w, h = surface.ink_extents()
            self.assertEqual((x + w / 2, y + h / 2), (26, 19))

    def test_live_drag_and_compact_overview(self):
        gtk, gdk, monitor, screen, target = [Mock() for _ in range(5)]
        gdk.EventMask = SimpleNamespace(BUTTON_PRESS_MASK=1, BUTTON_RELEASE_MASK=2, BUTTON1_MOTION_MASK=4)
        area = SimpleNamespace(x=0, y=0, width=1920, height=1080)
        monitor.get_workarea.return_value = area
        edge = gtk.Window.return_value
        edge.get_position.return_value = (1868, 470)
        edge.get_size.return_value = (52, 140)
        edge.get_window.return_value = None
        target.get_geometry.return_value = (1450, 259, 405, 562)
        target.is_minimized.return_value = False
        picked = Mock()
        update = float_tabs.dock(target, screen, monitor, gtk, gdk, picked)
        callbacks = dict(c.args for c in gtk.EventBox.return_value.connect.call_args_list)
        wnck = SimpleNamespace(WindowGravity=SimpleNamespace(STATIC=0),
                               WindowMoveResizeMask=SimpleNamespace(X=1, Y=2, HEIGHT=4))
        def pointer(x, y):
            return SimpleNamespace(x_root=x, y_root=y, button=1)
        with patch.dict("sys.modules", {"gi.repository": SimpleNamespace(Wnck=wnck)}):
            update([[1, "A", "Working", True, {"panelHeight": 174}]])
            self.assertEqual(target.set_geometry.call_args.args[-1], 174)
            update([[1, "A", "Working", True]])
            self.assertEqual(target.set_geometry.call_args.args[-1], 562)
            callbacks["button-press-event"](None, pointer(1890, 480))
            callbacks["motion-notify-event"](None, pointer(1690, 580))
            edge.move.assert_called_with(1668, 570)
            self.assertEqual(target.set_geometry.call_args.args[3], 359)
            callbacks["motion-notify-event"](None, pointer(100, 410))
            edge.move.assert_called_with(78, 400)
            callbacks["button-release-event"](None, pointer(100, 410))
            edge.move.assert_called_with(0, 400)
            picked.assert_not_called()
            callbacks["button-press-event"](None, pointer(22, 410))
            callbacks["button-release-event"](None, pointer(23, 411))
            picked.assert_called_once_with(-2)

    def test_rail_flush_right_and_panel_rounded_without_cutting_ring(self):
        try:
            import cairo
        except ImportError:
            self.skipTest("optional Linux desktop renderer")
        left = float_tabs.rail_region(52, 168, left=True)
        self.assertTrue(left.contains_point(0, 0))
        self.assertFalse(left.contains_point(51, 0))
        for height in (52, 110, 284):
            mask = float_tabs.rail_region(52, height)
            for x in (0, 51):
                for y in (0, height - 1):
                    self.assertEqual(mask.contains_point(x, y), x == 51)
                    panel = float_tabs.rail_region(52, height, panel=True)
                    self.assertFalse(panel.contains_point(x, y))
                self.assertTrue(mask.contains_point(x, height // 2))
            for y in (26, height - 26):
                for dx in range(-23, 24):
                    dy = int((23**2 - dx**2)**.5)
                    self.assertTrue(mask.contains_point(26 + dx, y + dy))
                    self.assertTrue(mask.contains_point(26 + dx, y - dy))

    def test_face_variants_and_badges(self):
        try:
            import cairo
        except ImportError:
            self.skipTest("optional Linux desktop renderer")
        shapes = set()
        for key in range(1, 7):
            for state in ("Working", "Attention", "New", "Done", "idle"):
                surface = cairo.RecordingSurface(cairo.CONTENT_COLOR_ALPHA, None)
                cr = cairo.Context(surface)
                float_tabs.paint_face(cr, key, state, 1, 1.57)
                x, y, w, h = surface.ink_extents()
                self.assertGreater(w, 25)
                self.assertGreaterEqual(x, -26)
                self.assertGreaterEqual(y, -24)
                self.assertLessEqual(x + w, 26)
                self.assertLessEqual(y + h, 24)
                if state == "Working":
                    self.assertGreaterEqual(min(w, h), 43)
                if state == "idle":
                    shapes.add((x, y, w, h))
        self.assertGreaterEqual(len(shapes), 4)

    def test_working_ring_stops_on_completion(self):
        button = Mock(status="Working")
        float_tabs.animate_face(button, 1)
        button.animate()
        tick = button.add_tick_callback.call_args.args[0]
        clock = Mock()
        clock.get_frame_time.return_value = 1000000
        self.assertTrue(tick(button, clock))
        button.status = "Done"
        self.assertFalse(tick(button, clock))
        button.status = "Working"
        button.animate()
        self.assertEqual(button.add_tick_callback.call_count, 2)

    def test_edge_button_toggles_panel(self):
        window = Mock()
        order = []
        window._float_shape = lambda: order.append("shape")
        window.unminimize.side_effect = lambda *_: order.append("restore")
        window.minimize.side_effect = lambda: order.append("hide")
        window.is_minimized.return_value = True
        float_tabs.toggle(window, 123)
        window.unminimize.assert_called_once_with(123)
        window.activate.assert_called_once_with(123)
        window.is_minimized.return_value = False
        float_tabs.toggle(window, 456)
        window.minimize.assert_called_once_with()
        self.assertEqual(order, ["shape", "restore", "shape", "hide"])

    def test_popup_mask_and_collapse(self):
        import struct
        try:
            rects = list(struct.iter_unpack("=hhHH", float_tabs.panel_rectangles(405, 562)))
        except ImportError:
            self.skipTest("optional Linux desktop renderer")
        self.assertGreater(rects[0][0], 0)
        self.assertGreater(rects[-1][0], 0)
        self.assertEqual(sum(r[3] for r in rects), 562)
        self.assertEqual(max(r[2] for r in rects), 405)
        target, update = Mock(), Mock()
        target.is_minimized.return_value = False
        order = []
        target._float_shape = lambda: order.append("shape")
        target.minimize.side_effect = lambda: order.append("minimize")
        float_tabs.dispatch_panel(target, update, "collapse")
        self.assertEqual(order, ["shape", "minimize"])
        target.minimize.assert_called_once_with()
        target.close.assert_not_called()
        update.assert_not_called()

    def test_exchange(self):
        import queue
        process, events = Mock(), queue.Queue()
        with patch.dict(server._float_panels, {"one": (process, events)}):
            server.float_panel("one", "update", [[4, "Title", "New", True]])
            process.stdin.write.assert_called_once_with(b'[[4, "Title", "New", true]]\n')
            server.float_panel("one", "collapse", None)
            process.stdin.write.assert_called_with(b'"collapse"\n')
            server.float_panel("one", "update", [[4, "Title", "Working", True,
                                                {"start": 12345, "face": 3, "unread": 1}]])
            with self.assertRaises(server.ApiError):
                server.float_panel("one", "update", [[4, "Title", "Working", True, {"start": "bad"}]])
            events.put(b"4")
            self.assertEqual(server.float_panel("one", "wait", None), {"selected": 4})
            self.assertEqual(server.float_panel("two", "wait", None), {"closed": True})

    @patch.object(server, "float_panel")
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
        run.return_value = {"pinned": True}
        with patch.dict(server.os.environ, DISPLAY=":0"), patch.object(server.sys, "platform", "linux"):
            self.assertTrue(request()["pinned"])
            run.assert_called_once_with("a" * 32, "start", None)
