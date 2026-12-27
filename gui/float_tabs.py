"""Pin the installed app's own floating tab window on GNOME/X11."""
import json
import math
import os
import sys
import time


def position(window, area, geometry):
    _, _, width, height = window.get_geometry()
    x = area.x + max(0, area.width - width - 70)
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


# Rounded silhouettes with a light source above the left shoulder.
_PALETTE = (
    ("fff293", "ffc533", "d8870e"),
    ("8deaff", "40aaff", "2453cf"),
    ("9bffdb", "37dbab", "079371"),
    ("ffc6ee", "f077ae", "b33777"),
    ("dcd0ff", "a785ff", "6442cb"),
    ("ffdd9d", "ff9159", "ce4934"),
)


def face_path(cr, shape):
    cr.new_path()
    if shape == 2:
        cr.arc(0, 0, 16, 0, math.tau)
        return
    sides = (5, 3, 0, 4, 6, 4)[shape]
    radius = (19, 23, 16, 19, 18, 20)[shape]
    angle = -math.pi / 2 + (math.pi / 4 if shape == 5 else 0)
    points = [(radius * math.cos(angle + math.tau * i / sides),
               radius * math.sin(angle + math.tau * i / sides)) for i in range(sides)]
    for i, (x, y) in enumerate(points):
        u, v = points[i - 1]
        a, b = points[(i + 1) % sides]
        if not i:
            cr.move_to((u + x) / 2, (v + y) / 2)
        cr.curve_to(.18*u + .82*x, .18*v + .82*y, .18*a + .82*x, .18*b + .82*y,
                    (a + x) / 2, (b + y) / 2)
    cr.close_path()


def paint_face(cr, key, state, hover, phase):
    import cairo
    shape = (key - 1) % len(_PALETTE)
    cr.save()
    cr.translate(-2 * hover, (2 if shape == 1 else 0) - 2 * hover + math.sin(phase) * 1.4)
    cr.rotate((-.13, .06, -.18, .12, -.08, .09)[shape] - .1 * hover)
    cr.scale(1 + .1 * hover, 1 + .1 * hover)
    if shape == 2:
        cr.scale(1.04, .9)
    for offset, alpha in ((3, .22), (1.6, .32)):
        cr.save()
        cr.translate(0, offset)
        face_path(cr, shape)
        cr.set_source_rgba(0, 0, 0, alpha)
        cr.fill()
        cr.restore()
    face_path(cr, shape)
    glow = cairo.RadialGradient(-7, -11, 0, -5, -9, 29)
    for pos, color in zip((0, .47, 1), _PALETTE[shape]):
        glow.add_color_stop_rgb(pos, *(v / 255 for v in bytes.fromhex(color)))
    cr.set_source(glow)
    cr.fill_preserve()
    cr.set_line_width(1)
    cr.set_source_rgba(1, 1, 1, .34)
    cr.stroke()
    cr.set_line_cap(cairo.LINE_CAP_ROUND)
    cr.set_line_width(1.5)
    cr.set_source_rgba(1, 1, 1, .5)
    cr.move_to(-9 if shape != 1 else -5, -8)
    cr.rel_line_to(3, -2)
    cr.stroke()
    for x in (-4.3, 4.3):
        for dy, rgba in ((1, (.12, .09, .19, .36)), (0, (1, .99, .91, 1))):
            cr.set_source_rgba(*rgba)
            cr.set_line_width(4)
            cr.move_to(x - hover, dy - 1)
            cr.line_to(x - hover, dy + 2)
            cr.stroke()
    cr.restore()
    if state == "Working":
        # Keep the activity signal legible even when the compositor pauses frames.
        cr.save()
        cr.set_line_width(2.5)
        cr.set_line_cap(cairo.LINE_CAP_ROUND)
        cr.arc(0, 0, 20.5, 0, math.tau)
        cr.set_source_rgb(.12, .42, .38)
        cr.stroke()
        angle = phase * 1.6
        cr.arc(0, 0, 20.5, angle - 2.5, angle)
        cr.set_source_rgb(.24, 1, .78)
        cr.stroke()
        cr.arc(20.5 * math.cos(angle), 20.5 * math.sin(angle), 2.5, 0, math.tau)
        cr.set_source_rgb(.9, 1, .96)
        cr.fill()
        cr.restore()
    elif state in ("Attention", "New", "Done"):
        cr.save()
        cr.translate(12, 11)
        cr.arc(0, 0, 8, 0, math.tau)
        cr.set_source_rgb(*{"Attention": (.94,.32,.32), "New": (.49,.34,.74), "Done": (.08,.58,.42)}[state])
        cr.fill_preserve()
        cr.set_source_rgb(.09, .09, .1)
        cr.set_line_width(1.5)
        cr.stroke()
        cr.set_source_rgb(1, 1, 1)
        cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
        cr.set_font_size(11)
        mark = {"Attention": "!", "New": "•", "Done": "✓"}[state]
        x, y, w, h, _, _ = cr.text_extents(mark)
        cr.move_to(-x - w/2, -y - h/2)
        cr.show_text(mark)
        cr.restore()


def animate_face(button, key):
    motion = {"hover": 0., "goal": 0., "phase": 0., "tick": None}

    def draw(widget, cr):
        cr.translate(widget.get_allocated_width()/2, widget.get_allocated_height()/2)
        paint_face(cr, key, widget.status, motion["hover"], motion["phase"])
        return True

    def tick(widget, clock):
        delta = motion["goal"] - motion["hover"]
        motion["hover"] += delta * .24
        working = widget.status == "Working"
        motion["phase"] = clock.get_frame_time() / 330000 + key if working else 0
        widget.queue_draw()
        if not working and abs(delta) < .01:
            motion["tick"] = None
            return False
        return True

    def start(goal=None):
        if goal is not None:
            motion["goal"] = goal
        if motion["tick"] is None:
            motion["tick"] = button.add_tick_callback(tick)

    button.connect("draw", draw)
    button.connect("enter-notify-event", lambda *_: start(1))
    button.connect("leave-notify-event", lambda *_: start(0))
    button.animate = start


def rail_region(width, height, panel=False):
    import cairo
    radius = min(width / 2, height / 2, 24 if panel else 26)
    region = cairo.Region()
    for y in range(height):
        dy = max(0, radius - min(y + .5, height - y - .5))
        inset = int(radius - math.sqrt(radius * radius - dy * dy))
        region.union(cairo.RectangleInt(inset, y, width - (2 if panel else 1) * inset, 1))
    return region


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
    edge.set_app_paintable(False)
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
      window#simab-edge {background: #121214; border-radius: 26px 0 0 26px; box-shadow: none; border: none;}
      #simab-edge viewport, #simab-edge scrolledwindow {background: transparent; border: none;}
      #simab-edge button {background: transparent; border: none; padding: 0;
        min-width: 52px; min-height: 52px; box-shadow: none; color: #ddd;}
    """)
    edge.set_name("simab-edge")
    Gtk.StyleContext.add_provider_for_screen(edge.get_screen(), style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
    edge.add(scroll)
    chosen = [None]

    def menu(widget, event):
        if event.button != 3:
            return False
        popup = Gtk.Menu()
        close = Gtk.MenuItem(label="Close Float")
        close.connect("activate", lambda *_: target.close(Gtk.get_current_event_time()))
        popup.append(close)
        popup.attach_to_widget(widget, None)
        popup.connect("selection-done", lambda m: m.destroy())
        popup.show_all()
        popup.popup_at_pointer(event)
        return True

    def pick(_, key):
        same = chosen[0] == key
        chosen[0] = key
        on_pick(key)
        toggle(target, Gtk.get_current_event_time(), same)

    buttons = {}

    def update(rows):
        live = {row[0] for row in rows} or {0}
        for key in set(buttons) - live:
            buttons.pop(key).destroy()
        for index, (key, title, state, current) in enumerate(rows or [(0, "No tabs", "Close", False)]):
            if current:
                chosen[0] = key
            if key not in buttons:
                button = buttons[key] = Gtk.Button()
                if key:
                    animate_face(button, key)
                    button.connect("button-press-event", menu)
                    button.connect("clicked", pick, key)
                else:
                    button.set_label("×")
                    button.connect("clicked", lambda *_: target.close(Gtk.get_current_event_time()))
                box.pack_start(button, False, False, 0)
            button = buttons[key]
            box.reorder_child(button, index)
            button.set_tooltip_text(None)
            button.get_accessible().set_name(title + " · " + state)
            if key and getattr(button, "status", None) != state:
                button.status = state
                button.animate()
        height = min(max(1, len(rows)) * 58 - 6, monitor.get_workarea().height - 24)
        scroll.set_size_request(52, height)
        edge.resize(52, height)
        edge.show_all()
        align()

    def align(*_):
        area = monitor.get_workarea()
        width, height = edge.get_size()
        edge.move(area.x + area.width - width, area.y + (area.height - height) // 2)

    # Clip the native X11 window as well as the GTK background.
    def shape(widget, allocation):
        window = widget.get_window()
        if window and allocation.width > 1 and allocation.height > 1:
            mask = rail_region(allocation.width, allocation.height)
            window.shape_combine_region(mask, 0, 0)
            window.input_shape_combine_region(mask, 0, 0)

    edge.connect("realize", lambda widget: shape(widget, widget.get_allocation()))
    edge.connect("size-allocate", shape)
    edge.connect("size-allocate", align)
    monitor.connect("notify::workarea", align)
    screen.connect("window-closed", lambda _, w: edge.destroy() if w == target else None)
    edge.connect("destroy", lambda *_: Gtk.main_quit() if Gtk.main_level() else None)
    return update


def panel_rectangles(width, height):
    import struct
    region = rail_region(width, height, panel=True)
    return b"".join(struct.pack("=hhHH", r.x, r.y, r.width, r.height)
                    for r in (region.get_rectangle(i) for i in range(region.num_rectangles())))


def clip_panel(xid, width, height):
    # GDK can cache foreign window shapes. Submit the bounding mask directly.
    import ctypes as c
    xcb = c.CDLL("libxcb.so.1")
    shape = c.CDLL("libxcb-shape.so.0")
    xcb.xcb_connect.argtypes = [c.c_char_p, c.c_void_p]
    xcb.xcb_connect.restype = c.c_void_p
    xcb.xcb_disconnect.argtypes = [c.c_void_p]
    xcb.xcb_flush.argtypes = [c.c_void_p]
    xcb.xcb_connection_has_error.argtypes = [c.c_void_p]
    shape.xcb_shape_rectangles.argtypes = [c.c_void_p, c.c_uint8, c.c_uint8, c.c_uint8,
                                           c.c_uint32, c.c_int16, c.c_int16, c.c_uint32, c.c_char_p]
    rects = panel_rectangles(width, height)
    conn = xcb.xcb_connect(None, None)
    if not conn:
        return False
    try:
        if xcb.xcb_connection_has_error(conn):
            return False
        shape.xcb_shape_rectangles(conn, 0, 0, 0, xid, 0, 0, len(rects) // 8, rects)
        return xcb.xcb_flush(conn) > 0
    finally:
        xcb.xcb_disconnect(conn)


def style_panel(target, display, Gdk):
    # A browser popup can have its own frame outside the HTML viewport.
    import gi
    gi.require_version("GdkX11", "3.0")
    from gi.repository import GdkX11
    if not isinstance(display, GdkX11.X11Display):
        return
    panel = GdkX11.X11Window.foreign_new_for_display(display, target.get_xid())
    if not panel:
        return
    panel.set_decorations(Gdk.WMDecoration(0))
    from gi.repository import GLib
    timer = [None]

    def apply():
        timer[0] = None
        if target.is_minimized():
            return False
        _, _, width, height = target.get_client_window_geometry()
        if width > 1 and height > 1:
            try:
                if clip_panel(target.get_xid(), width, height):
                    return False
            except (OSError, AttributeError):
                pass
            panel.shape_combine_region(rail_region(width, height, panel=True), 0, 0)
        return False

    def reshape(*_):
        if timer[0]:
            GLib.source_remove(timer[0])
        timer[0] = GLib.timeout_add(150, apply)

    target.connect("geometry-changed", reshape)
    target.connect("state-changed", reshape)
    reshape()


def dispatch_panel(target, update, message):
    if message == "collapse":
        target.minimize()
    else:
        update(message)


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
                style_panel(target, display, Gdk)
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
                        dispatch_panel(target, update, json.loads(line))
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
