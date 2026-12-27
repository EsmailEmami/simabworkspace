"""Pin the installed app's own floating tab window on GNOME/X11."""
import os
import sys
import time


def position(window, area, geometry):
    _, _, width, height = window.get_geometry()
    x = area.x + max(0, area.width - width - 54)
    y = area.y + max(0, (area.height - height) // 2)
    window.pin()
    window.make_above()
    window.set_geometry(geometry.WindowGravity.STATIC,
                        geometry.WindowMoveResizeMask.X | geometry.WindowMoveResizeMask.Y,
                        x, y, width, height)


def toggle(target, timestamp):
    if target.is_minimized():
        target.unminimize(timestamp)
        target.activate(timestamp)
    else:
        target.minimize()


def dock(target, screen, monitor, Gtk, Gdk, Wnck):
    edge = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
    edge.set_title("Simab Float")
    edge.set_decorated(False)
    edge.set_resizable(False)
    edge.set_skip_taskbar_hint(True)
    edge.set_skip_pager_hint(True)
    edge.set_accept_focus(False)
    edge.set_type_hint(Gdk.WindowTypeHint.UTILITY)
    edge.set_keep_above(True)
    edge.stick()
    edge.set_app_paintable(True)
    visual = edge.get_screen().get_rgba_visual()
    if visual:
        edge.set_visual(visual)
    button = Gtk.Button(label="•••")
    button.set_tooltip_text("Show / hide workspace tabs")
    style = Gtk.CssProvider()
    style.load_from_data(b"""
      window#simab-edge {background: transparent; box-shadow: none; border: none;}
      #simab-edge button {background: #132725; color: #55efbe; border: none;
        border-radius: 22px 0 0 22px; padding: 0; min-width: 44px; min-height: 48px;
        font: bold 15px Sans; box-shadow: none; text-shadow: none;}
      #simab-edge button:hover {background: #205047; color: white;}
    """)
    edge.set_name("simab-edge")
    for widget in (edge, button):
        widget.get_style_context().add_provider(style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
    edge.add(button)

    def align(*_):
        area = monitor.get_workarea()
        width, height = edge.get_size()
        edge.move(area.x + area.width - width, area.y + (area.height - height) // 2)

    edge.connect("size-allocate", align)
    monitor.connect("notify::workarea", align)
    button.connect("clicked", lambda *_: toggle(target, Gtk.get_current_event_time()))
    screen.connect("window-closed", lambda _, w: edge.destroy() if w == target else None)
    edge.connect("destroy", lambda *_: Gtk.main_quit() if Gtk.main_level() else None)
    edge.show_all()
    align()
    return edge


def main(marker, ready):
    # Keep GTK and its event loop out of the threaded HTTP service.
    import gi
    gi.require_version("Gdk", "3.0")
    gi.require_version("Wnck", "3.0")
    gi.require_version("Gtk", "3.0")
    from gi.repository import Gdk, GLib, Gtk, Wnck
    if not Gtk.init_check()[0]:
        return 1
    screen = Wnck.Screen.get_default()
    display = Gdk.Display.get_default()
    target = None
    for _ in range(60):
        while GLib.MainContext.default().iteration(False):
            pass
        screen.force_update()
        if target is None:
            target = next((w for w in screen.get_windows()
                           if marker in (w.get_name() or "")), None)
            if target:
                x, y, width, height = target.get_geometry()
                monitor = display.get_monitor_at_point(x + width // 2, y + height // 2)
                position(target, monitor.get_workarea(), Wnck)
                target.minimize()
        elif target.is_pinned() and target.is_above():
            try:
                edge = dock(target, screen, monitor, Gtk, Gdk, Wnck)
                os.write(ready, b"1")
                os.close(ready)
                Gtk.main()
            finally:
                if target in screen.get_windows() and target.is_minimized():
                    target.unminimize(Gdk.CURRENT_TIME)
                    display.flush()
            return 0
        time.sleep(0.05)
    if target and target.is_minimized():
        target.unminimize(Gdk.CURRENT_TIME)
        display.flush()
    return 1


if __name__ == "__main__":
    # The installed server waits for the pin result. Fork before loading GTK
    # so the edge control can outlive that short request.
    reader, writer = os.pipe()
    if os.fork():
        os.close(writer)
        sys.exit(0 if os.read(reader, 1) == b"1" else 1)
    os.close(reader)
    os.setsid()
    sys.exit(main("Simab Float " + sys.argv[1], writer))
