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


def keep_round(target):
    # The compositor snapshots the window as soon as it receives minimize.
    callback = getattr(target, "_float_shape", None)
    if callback:
        callback()


def minimize_panel(target):
    keep_round(target)
    target.minimize()


def toggle(target, timestamp, same=True):
    if target.is_minimized():
        keep_round(target)
        target.unminimize(timestamp)
        target.activate(timestamp)
    elif same:
        minimize_panel(target)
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


def paint_face(cr, key, state, hover, phase, unread=0):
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
        if state == "Error":
            cr.set_line_width(2.5)
            cr.set_source_rgb(1, .96, .9)
            cr.move_to(x - 2, -2 if x < 0 else 1)
            cr.line_to(x + 2, 1 if x < 0 else -2)
            cr.stroke()
            continue
        if state == "Attention" and math.cos(phase) < -.95:
            cr.set_source_rgb(1, 1, 1)
            cr.move_to(x - 2, 1)
            cr.line_to(x + 2, 1)
            cr.stroke()
            continue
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
    if state in ("Attention", "Error", "New", "Done") or unread:
        cr.save()
        cr.translate(12, 11)
        cr.arc(0, 0, 8, 0, math.tau)
        alert = state in ("Attention", "Error")
        cr.set_source_rgb(*((.94,.32,.32) if alert else (.08,.58,.42) if state == "Done" else (.49,.34,.74)))
        cr.fill_preserve()
        cr.set_source_rgb(.09, .09, .1)
        cr.set_line_width(1.5)
        cr.stroke()
        cr.set_source_rgb(1, 1, 1)
        cr.select_font_face("Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
        cr.set_font_size(11)
        mark = "!" if alert else ("9+" if unread > 9 else str(unread)) if unread else "✓" if state == "Done" else "•"
        x, y, w, h, _, _ = cr.text_extents(mark)
        cr.move_to(-x - w/2, -y - h/2)
        cr.show_text(mark)
        cr.restore()


def animate_face(button, key):
    motion = {"hover": 0., "goal": 0., "phase": 0., "tick": None}

    def draw(widget, cr):
        cr.translate(widget.get_allocated_width()/2, widget.get_allocated_height()/2)
        paint_face(cr, widget.face, widget.status, motion["hover"], motion["phase"], widget.unread)
        return True

    def tick(widget, clock):
        delta = motion["goal"] - motion["hover"]
        motion["hover"] += delta * .24
        working = widget.status in ("Working", "Attention")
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


def rail_region(width, height, panel=False, left=False):
    import cairo
    radius = min(width / 2, height / 2, 24 if panel else 26)
    region = cairo.Region()
    for y in range(height):
        dy = max(0, radius - min(y + .5, height - y - .5))
        inset = int(radius - math.sqrt(radius * radius - dy * dy))
        region.union(cairo.RectangleInt(0 if left else inset, y, width - (2 if panel else 1) * inset, 1))
    return region


def preview_layout(context, Pango, title, state, info, width):
    def line(text, pixels, font, count=1):
        layout = Pango.Layout.new(context)
        layout.set_text(text, -1)
        layout.set_font_description(Pango.FontDescription.from_string(font))
        layout.set_auto_dir(True)
        layout.set_width(pixels * Pango.SCALE)
        layout.set_wrap(Pango.WrapMode.WORD_CHAR)
        layout.set_ellipsize(Pango.EllipsizeMode.END)
        layout.set_height(-count)
        layout.set_spacing(4 * Pango.SCALE)
        return layout

    project = title.partition(" · ")[0].strip()
    head = line(project, width - 66, "Sans Bold 10")
    note = " ".join(str(info.get("note", "")).split())
    body = line(note or state, width - 36, "Sans 11", 4)
    footer = line("Reply  ↗" if info.get("question") else state + "  ↗", width - 36, "Sans Bold 9")
    body_y = 14 + max(26, head.get_pixel_size()[1]) + 6
    footer_y = body_y + body.get_pixel_size()[1] + 10
    return head, body, footer, body_y, footer_y, footer_y + footer.get_pixel_size()[1] + 14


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
    control_height, gap = 38, 6
    rail = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=gap)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=gap)
    scroll = Gtk.ScrolledWindow()
    scroll.set_policy(Gtk.PolicyType.NEVER, Gtk.PolicyType.AUTOMATIC)
    scroll.set_overlay_scrolling(True)
    scroll.add(box)
    style = Gtk.CssProvider()
    style.load_from_data(b"""
      window#simab-edge {background: #121214; border-radius: 26px 0 0 26px; box-shadow: none; border: none;}
      window#simab-left {background: #121214; border-radius: 0 26px 26px 0;}
      #simab-preview {background: #18181b; border-radius: 24px; box-shadow: none;}
      #simab-edge label, #simab-left label {color: #b3b4bd;}
      #simab-edge #simab-plus, #simab-left #simab-plus {min-height: 0; margin: 0; padding: 0;}
      #simab-left viewport, #simab-left scrolledwindow, #simab-edge viewport, #simab-edge scrolledwindow {background: transparent; border: none;}
      #simab-left button, #simab-edge button {background: transparent; border: none; padding: 0;
        min-width: 52px; min-height: 52px; box-shadow: none; color: #ddd;}
    """)
    edge.set_name("simab-edge")
    Gtk.StyleContext.add_provider_for_screen(edge.get_screen(), style, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
    edge.add(rail)
    chosen = [None]
    placement = {"left": False, "center": None, "drag": None}
    notice = [None]
    previews = [True]

    def hide_notice(*_):
        if notice[0]:
            notice[0].destroy()
            notice[0] = None

    def preview(title, state, info, key):
        if not previews[0] or not target.is_minimized():
            return
        import gi
        gi.require_version("Pango", "1.0")
        gi.require_version("PangoCairo", "1.0")
        from gi.repository import GLib, Pango, PangoCairo
        hide_notice()
        popup = Gtk.Window(type=Gtk.WindowType.POPUP)
        notice[0] = popup
        popup.set_accept_focus(False)
        popup.set_keep_above(True)
        popup.set_resizable(False)
        popup.set_name("simab-preview")
        if visual:
            popup.set_visual(visual)
        area = monitor.get_workarea()
        width = min(320, area.width - 96)
        card = Gtk.DrawingArea()
        head, body, footer, body_y, footer_y, height = preview_layout(
            card.get_pango_context(), Pango, title, state, info, width)
        card.set_size_request(width, height)

        def draw(_, cr):
            cr.save()
            cr.translate(30, 27)
            cr.scale(.75, .75)
            paint_face(cr, info.get("face", key), "idle", 0, 0)
            cr.restore()
            for layout, left, top in ((head, 51, 27 - head.get_pixel_size()[1] / 2),
                                      (body, 18, body_y), (footer, 18, footer_y)):
                cr.move_to(left, top)
                cr.set_source_rgb(*((.51, .91, .78) if layout is footer else (.94, .94, .96)))
                PangoCairo.show_layout(cr, layout)
            return True

        card.connect("draw", draw)
        card.add_events(Gdk.EventMask.BUTTON_PRESS_MASK)
        card.connect("button-press-event", lambda *_: show_extra(None, key))
        popup.add(card)
        popup.realize()
        popup.get_window().shape_combine_region(rail_region(width, height, panel=True), 0, 0)
        x, y = edge.get_position()
        popup.move(x + edge.get_size()[0] + 10 if placement["left"] else x - width - 10,
                   max(area.y, min(y, area.y + area.height - height)))
        popup.show_all()
        def expire():
            if notice[0] is popup:
                hide_notice()
            return False
        GLib.timeout_add(9000 if info.get("question") else 4500, expire)

    def show_extra(_, key):
        hide_notice()
        on_pick(key)
        toggle(target, Gtk.get_current_event_time(), False)

    def drag_start(_, event):
        if event.button != 1:
            return False
        hide_notice()
        x, y = edge.get_position()
        placement["drag"] = {"origin": (event.x_root, event.y_root),
                             "offset": (event.x_root - x, event.y_root - y), "moving": False}
        return True

    def drag_motion(_, event):
        drag = placement["drag"]
        if not drag:
            return False
        if not drag["moving"] and math.hypot(event.x_root - drag["origin"][0],
                                             event.y_root - drag["origin"][1]) < 5:
            return True
        drag["moving"] = True
        area = monitor.get_workarea()
        width, height = edge.get_size()
        x = max(area.x, min(round(event.x_root - drag["offset"][0]), area.x + area.width - width))
        y = max(area.y, min(round(event.y_root - drag["offset"][1]), area.y + area.height - height))
        placement["center"] = y + height / 2
        left = x + width / 2 < area.x + area.width / 2
        if left != placement["left"]:
            placement["left"] = left
            edge.set_name("simab-left" if left else "simab-edge")
            shape(edge, edge.get_allocation())
        edge.move(x, y)
        if not target.is_minimized():
            place_chat(x)
        return True

    def drag_end(widget, event):
        drag = placement["drag"]
        if not drag or event.button != 1:
            return False
        drag_motion(widget, event)
        placement["drag"] = None
        if not drag["moving"]:
            show_extra(None, -2)
        else:
            align()
            place_chat()
        return True

    handle = Gtk.EventBox()
    def draw_control(widget, cr, is_plus):
        cr.translate(widget.get_allocated_width() / 2, widget.get_allocated_height() / 2)
        cr.set_source_rgb(.72, .73, .77)
        if is_plus:
            cr.set_line_width(2)
            cr.set_line_cap(1)
            cr.move_to(-6, 0)
            cr.line_to(6, 0)
            cr.move_to(0, -6)
            cr.line_to(0, 6)
            cr.stroke()
        else:
            for x in (-2.5, 2.5):
                for y in (-5, 0, 5):
                    cr.new_sub_path()
                    cr.arc(x, y, 1.4, 0, math.tau)
            cr.fill()
        return True

    grip = Gtk.DrawingArea()
    grip.connect("draw", draw_control, False)
    handle.add(grip)
    handle.set_visible_window(False)
    handle.set_tooltip_text("All tabs · Drag to reposition")
    handle.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.BUTTON_RELEASE_MASK |
                      Gdk.EventMask.BUTTON1_MOTION_MASK)
    handle.connect("motion-notify-event", drag_motion)
    handle.connect("button-press-event", drag_start)
    handle.connect("button-release-event", drag_end)
    handle.set_size_request(52, control_height)
    plus = Gtk.Button()
    plus.set_size_request(52, control_height)
    plus.get_accessible().set_name("New chat")
    plus.connect("draw", draw_control, True)
    plus.set_name("simab-plus")
    plus.set_tooltip_text("New chat")
    plus.connect("clicked", show_extra, -1)
    rail.pack_start(handle, False, False, 0)
    rail.pack_start(scroll, True, True, 0)
    rail.pack_end(plus, False, False, 0)

    def menu(widget, event):
        if event.button != 3:
            return False
        popup = Gtk.Menu()
        show = Gtk.CheckMenuItem(label="Show previews")
        show.set_active(previews[0])

        def change_previews(item):
            previews[0] = item.get_active()
            hide_notice()
            for widget in buttons.values():
                widget.set_has_tooltip(previews[0])

        show.connect("toggled", change_previews)
        popup.append(show)
        close = Gtk.MenuItem(label="Close Float")
        close.connect("activate", lambda *_: target.close(Gtk.get_current_event_time()))
        popup.append(close)
        popup.attach_to_widget(widget, None)
        popup.connect("selection-done", lambda m: m.destroy())
        popup.show_all()
        popup.popup_at_pointer(event)
        return True

    def pick(_, key):
        hide_notice()
        same = chosen[0] == key
        chosen[0] = key
        on_pick(key)
        toggle(target, Gtk.get_current_event_time(), same)

    buttons = {}
    history = {}

    def tooltip(button, x, y, keyboard, tip):
        if not target.is_minimized():
            return False
        info = button.details
        start = info.get("start") or info.get("end")
        seconds = max(0, int(time.time() - start / 1000)) if start else 0
        elapsed = f" · {seconds // 60}:{seconds % 60:02}" if start else ""
        tip.set_text(button.caption[:52] + "\n" + button.status + elapsed +
                     ("\n" + info["note"][:76] if info.get("note") else ""))
        return True

    def update(rows):
        live = {row[0] for row in rows} or {0}
        for key in set(buttons) - live:
            buttons.pop(key).destroy()
            history.pop(key, None)
        for index, row in enumerate(rows or [(0, "No tabs", "Close", False)]):
            key, title, state, current = row[:4]
            info = row[4] if len(row) > 4 else {}
            if current:
                chosen[0] = key
            if key not in buttons:
                button = buttons[key] = Gtk.Button()
                if key:
                    animate_face(button, key)
                    button.set_has_tooltip(previews[0])
                    button.connect("query-tooltip", tooltip)
                    button.connect("button-press-event", menu)
                    button.connect("clicked", pick, key)
                else:
                    button.set_label("×")
                    button.connect("clicked", lambda *_: target.close(Gtk.get_current_event_time()))
                box.pack_start(button, False, False, 0)
            button = buttons[key]
            box.reorder_child(button, index)
            button.face = info.get("face", key)
            button.unread = info.get("unread", 0)
            button.caption, button.details = title, info
            last = history.get(key)
            stamp = (info.get("end"), info.get("question") and info.get("note"))
            if (stamp[1] and (not last or last[1] != stamp[1])) or (last and stamp[0] and last[0] != stamp[0]):
                preview(title, state, info, key)
            history[key] = stamp
            button.queue_draw()
            button.get_accessible().set_name(title + " · " + state)
            if key and getattr(button, "status", None) != state:
                button.status = state
                button.animate()
        ends = 2 * (control_height + gap)
        content = max(1, len(rows)) * (52 + gap) - gap
        visible = min(content, max(52, monitor.get_workarea().height - 24 - ends))
        scroll.set_size_request(52, visible)
        edge.resize(52, visible + ends)
        edge.show_all()
        align()
        fit_panel(rows)

    def align(*_):
        if placement["drag"] and placement["drag"]["moving"]:
            return
        area = monitor.get_workarea()
        width, height = edge.get_size()
        center = placement["center"] if placement["center"] is not None else area.y + area.height / 2
        y = max(area.y, min(int(center - height / 2), area.y + area.height - height))
        edge.move(area.x if placement["left"] else area.x + area.width - width, y)

    panel_size = {"full": None, "compact": 0}

    def place_chat(rail_x=None, height=None):
        from gi.repository import Wnck
        area = monitor.get_workarea()
        _, _, w, h = target.get_geometry()
        width = edge.get_size()[0]
        if rail_x is None:
            rail_x = area.x if placement["left"] else area.x + area.width - width
        x = rail_x + width + 12 if placement["left"] else rail_x - w - 12
        x = max(area.x, min(x, area.x + area.width - w))
        mask = Wnck.WindowMoveResizeMask.X | Wnck.WindowMoveResizeMask.Y
        if height:
            h = min(height, area.height)
            mask |= Wnck.WindowMoveResizeMask.HEIGHT
        center = placement["center"] if placement["center"] is not None else area.y + area.height / 2
        y = max(area.y, min(int(center - h / 2), area.y + area.height - h))
        target.set_geometry(Wnck.WindowGravity.STATIC, mask, x, y, w, h)

    def fit_panel(rows):
        info = rows[0][4] if rows and len(rows[0]) > 4 else {}
        compact = info.get("panelHeight", 0)
        if type(compact) is not int or compact == panel_size["compact"]:
            return
        if not panel_size["compact"]:
            panel_size["full"] = target.get_geometry()[3]
        panel_size["compact"] = compact
        place_chat(height=max(150, min(640, compact)) if compact else panel_size["full"])

    # Clip the native X11 window as well as the GTK background.
    def shape(widget, allocation):
        window = widget.get_window()
        if window and allocation.width > 1 and allocation.height > 1:
            mask = rail_region(allocation.width, allocation.height, left=placement["left"])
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
    xcb.xcb_request_check.argtypes = [c.c_void_p, c.c_uint]
    xcb.xcb_request_check.restype = c.c_void_p
    xcb.xcb_connection_has_error.argtypes = [c.c_void_p]
    shape.xcb_shape_rectangles_checked.restype = c.c_uint
    shape.xcb_shape_rectangles_checked.argtypes = [c.c_void_p, c.c_uint8, c.c_uint8, c.c_uint8,
                                           c.c_uint32, c.c_int16, c.c_int16, c.c_uint32, c.c_char_p]
    rects = panel_rectangles(width, height)
    conn = xcb.xcb_connect(None, None)
    if not conn:
        return False
    try:
        if xcb.xcb_connection_has_error(conn):
            return False
        cookie = shape.xcb_shape_rectangles_checked(conn, 0, 0, 0, xid, 0, 0, len(rects) // 8, rects)
        error = xcb.xcb_request_check(conn, cookie)
        if error:
            c.CDLL(None).free(c.c_void_p(error))
            return False
        return True
    finally:
        xcb.xcb_disconnect(conn)


def overview_shortcut(target, display, Gdk, GLib, pick):
    # A passive X11 grab receives only Ctrl+Alt+J. A conflict leaves the in-app
    # shortcut and the clickable rail handle available.
    import ctypes as c
    mapping = Gdk.Keymap.get_for_display(display)
    ok, keys = mapping.get_entries_for_keyval(Gdk.KEY_j)
    if not ok or not keys:
        return
    root = Gdk.get_default_root_window().get_xid()
    lib = c.CDLL("libxcb.so.1")
    libc = c.CDLL(None)
    ptr = c.c_void_p
    libc.free.argtypes = [ptr]
    lib.xcb_connect.restype = ptr
    lib.xcb_disconnect.argtypes = [ptr]
    lib.xcb_get_file_descriptor.argtypes = [ptr]
    lib.xcb_grab_key_checked.argtypes = [ptr, c.c_uint8, c.c_uint32, c.c_uint16, c.c_uint8, c.c_uint8, c.c_uint8]
    lib.xcb_request_check.argtypes = [ptr, c.c_uint]
    lib.xcb_request_check.restype = ptr
    lib.xcb_poll_for_event.argtypes = [ptr]
    lib.xcb_poll_for_event.restype = ptr
    conn = lib.xcb_connect(None, None)
    if not conn:
        return
    for lock in (0, 2, 16, 18):
        cookie = lib.xcb_grab_key_checked(conn, 0, root, 4 | 8 | lock, keys[0].keycode, 1, 1)
        error = lib.xcb_request_check(conn, cookie)
        if error:
            libc.free(error)
            lib.xcb_disconnect(conn)
            return

    def receive(_, condition):
        if condition & (GLib.IO_HUP | GLib.IO_ERR):
            lib.xcb_disconnect(conn)
            return False
        while True:
            event = lib.xcb_poll_for_event(conn)
            if not event:
                return True
            try:
                if c.c_ubyte.from_address(event).value == 2:
                    pick(-2)
                    toggle(target, c.c_uint32.from_address(event + 4).value, False)
            finally:
                libc.free(event)

    GLib.io_add_watch(lib.xcb_get_file_descriptor(conn), GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, receive)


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

    size = [None]

    def apply():
        _, _, width, height = target.get_client_window_geometry()
        size[0] = (width, height)
        if width > 1 and height > 1:
            try:
                if clip_panel(target.get_xid(), width, height):
                    return False
            except (OSError, AttributeError):
                pass
            panel.shape_combine_region(rail_region(width, height, panel=True), 0, 0)
            display.sync()

    def settle():
        timer[0] = None
        if not target.is_minimized():
            apply()
        return False

    def reshape(*args):
        if len(args) == 1 and target.get_client_window_geometry()[2:] == size[0]:
            return
        if timer[0]:
            GLib.source_remove(timer[0])
        apply()
        timer[0] = GLib.timeout_add(150, settle)

    target._float_shape = apply
    target.connect("geometry-changed", reshape)
    target.connect("state-changed", reshape)
    reshape()


def dispatch_panel(target, update, message):
    if message == "collapse":
        if not target.is_minimized():
            minimize_panel(target)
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
                minimize_panel(target)
        elif target.is_pinned() and target.is_above():
            try:
                def send_pick(key):
                    print(key, flush=True)

                update = dock(target, screen, monitor, Gtk, Gdk, send_pick)
                try:
                    overview_shortcut(target, display, Gdk, GLib, send_pick)
                except (OSError, AttributeError, ValueError):
                    pass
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
