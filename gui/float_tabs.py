"""Pin the installed app's own floating tab window on GNOME/X11."""
import json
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


def toggle(target, timestamp, same=True):
    if target.is_minimized():
        target.unminimize(timestamp)
        target.activate(timestamp)
    elif same:
        target.minimize()
    else:
        target.activate(timestamp)


def dock(target, screen, monitor, Gtk, Gdk, on_pick):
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
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
    scroll = Gtk.ScrolledWindow()
    scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
    scroll.set_overlay_scrolling(True)
    scroll.add(box)
    style = Gtk.CssProvider()
    style.load_from_data(b"""
      window#simab-edge {background: transparent; box-shadow: none; border: none;}
      #simab-edge viewport, #simab-edge scrolledwindow {background: transparent; border: none;}
      #simab-edge button {background: #1b1c20; color: white; border: none;
        border-radius: 20px; padding: 0; min-width: 36px; min-height: 36px;
        margin: 0 5px; font: bold 14px Sans; box-shadow: none; text-shadow: none;}
      #simab-edge button:hover, #simab-edge button.current {box-shadow: inset 0 0 0 2px white;}
      #simab-edge button.c0 {background: #087e68;}
      #simab-edge button.c1 {background: #2469bf; border-radius: 13px;}
      #simab-edge button.c2 {background: #ac620a; border-radius: 15px;}
      #simab-edge button.c3 {background: #8050ba;}
      #simab-edge button.c4 {background: #be416a; border-radius: 12px;}
    """)
    edge.set_name("simab-edge")
    Gtk.StyleContext.add_provider_for_screen(edge.get_screen(), style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
    edge.add(scroll)
    chosen = [None]

    def pick(_, key):
        same = chosen[0] == key
        chosen[0] = key
        on_pick(key)
        toggle(target, Gtk.get_current_event_time(), same)

    def update(rows):
        for child in box.get_children():
            child.destroy()
        for key, title, state, current in rows:
            if current:
                chosen[0] = key
            mark = {"Attention": "!", "New": "•", "Working": "↻", "Done": "✓"}.get(state, "")
            button = Gtk.Button(label=str(key) + mark)
            button.set_tooltip_text(title + "\n" + state)
            context = button.get_style_context()
            context.add_class("c" + str((key - 1) % 5))
            if current:
                context.add_class("current")
            button.connect("clicked", pick, key)
            box.pack_start(button, False, False, 0)
        if not rows:
            empty = Gtk.Button(label="×")
            empty.set_tooltip_text("No tabs · Close")
            empty.connect("clicked", lambda *_: target.close(Gtk.get_current_event_time()))
            box.pack_start(empty, False, False, 0)
        height = min(max(1, len(rows)) * 42 - 6, monitor.get_workarea().height - 24)
        scroll.set_size_request(46, height)
        edge.resize(46, height)
        edge.show_all()
        align()

    def align(*_):
        area = monitor.get_workarea()
        width, height = edge.get_size()
        edge.move(area.x + area.width - width, area.y + (area.height - height) // 2)

    edge.connect("size-allocate", align)
    monitor.connect("notify::workarea", align)
    screen.connect("window-closed", lambda _, w: edge.destroy() if w == target else None)
    edge.connect("destroy", lambda *_: Gtk.main_quit() if Gtk.main_level() else None)
    return update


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
                target.minimize()
        elif target.is_pinned() and target.is_above():
            try:
                update = dock(target, screen, monitor, Gtk, Gdk, lambda key: print(key, flush=True))
                pending = bytearray()

                def receive(*_):
                    data = os.read(0, 65536)
                    if not data:
                        Gtk.main_quit()
                        return False
                    pending.extend(data)
                    while b"\n" in pending:
                        line, _, rest = pending.partition(b"\n")
                        pending[:] = rest
                        update(json.loads(line))
                    return True

                GLib.io_add_watch(0, GLib.IO_IN | GLib.IO_HUP, receive)
                print("ready", flush=True)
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
    sys.exit(main("Simab Float " + sys.argv[1]))
