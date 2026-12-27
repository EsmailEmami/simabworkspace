"""Pin the installed app's own floating tab window on GNOME/X11."""
import sys
import time


def position(window, area, geometry):
    _, _, width, height = window.get_geometry()
    x = area.x + max(0, area.width - width - 12)
    y = area.y + max(0, area.height - height - 12)
    window.pin()
    window.make_above()
    window.set_geometry(geometry.WindowGravity.STATIC,
                        geometry.WindowMoveResizeMask.X | geometry.WindowMoveResizeMask.Y,
                        x, y, width, height)


def main(marker):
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
        elif target.is_pinned() and target.is_above():
            return 0
        time.sleep(0.05)
    return 1


if __name__ == "__main__":
    sys.exit(main("Simab Float " + sys.argv[1]))
