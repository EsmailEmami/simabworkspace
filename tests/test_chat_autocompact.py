"""A big chat left quiet is compacted before Claude's 1 h prompt cache expires."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gui"))
import server as sw  # noqa: E402


def session(ctx=100000, idle_min=52, settings=(50, 60, 0)):
    s = object.__new__(sw.ChatSession)
    s.busy, s.agent, s.pending, s._compacted = False, False, {}, False
    s.logged, s.sent = [], []
    s._log = s.logged.append
    s.handle = s.sent.append
    s.auto_compact = lambda: settings
    s._ctx, s._done_at = ctx, 1000000.0
    s.now = s._done_at + idle_min * 60
    return s


class AutoCompact(unittest.TestCase):
    def test_quiet_big_chat_compacts_once(self):
        s = session()
        self.assertTrue(s._check_idle_compact(s.now))
        self.assertEqual(s.sent, [{"t": "send", "content": s.COMPACT_TEXT, "auto": True}])
        self.assertTrue(s.COMPACT_TEXT.startswith("/compact Keep:"))
        self.assertEqual(s.logged[0], {"type": "_autocompact", "min": 52, "k": 100, "working": False})
        self.assertFalse(s._check_idle_compact(s.now + 60), "only once until the user writes again")

    def test_not_when_small_busy_off_too_early_or_cache_gone(self):
        self.assertFalse(session(ctx=30000)._check_idle_compact(session().now))
        self.assertFalse(session(settings=(0, 60, 0))._check_idle_compact(session().now))
        self.assertFalse(session(idle_min=20)._check_idle_compact(session(idle_min=20).now))
        late = session(idle_min=70)
        self.assertFalse(late._check_idle_compact(late.now), "after 1 h compacting saves nothing")
        b = session()
        b.busy = True
        self.assertFalse(b._check_idle_compact(b.now))
        a = session()
        a.agent = "opencode"
        self.assertFalse(a._check_idle_compact(a.now))

    def test_working_without_break_compacts_right_after_an_answer(self):
        s = session(ctx=120000, idle_min=0, settings=(50, 60, 100))
        self.assertFalse(s._check_idle_compact(s._done_at + 1), "not in the same breath as the answer")
        self.assertTrue(s._check_idle_compact(s._done_at + 3))
        self.assertTrue(s.logged[0]["working"])
        self.assertFalse(session(ctx=90000, settings=(50, 60, 100))._check_idle_compact(1000000.0 + 3))
        self.assertFalse(session(ctx=500000, settings=(0, 60, 0))._check_idle_compact(1000000.0 + 3), "0 = off")

    def test_events_track_context_and_rearm(self):
        s = session(ctx=0)
        s._done_at, s._req_at, s._stall_retries, s._stall_resend = 0.0, 0.0, 0, 0.0
        s.session_id, s.events, s.on_cost, s._cost_seen = "", [], None, 0.0
        s._broadcast = lambda m: None
        s._notify = lambda *a: None
        s._handle_event({"type": "assistant", "message": {"usage": {
            "input_tokens": 10, "cache_read_input_tokens": 90000, "cache_creation_input_tokens": 5000}}})
        s._handle_event({"type": "assistant", "parent_tool_use_id": "x", "message": {"usage": {"input_tokens": 5}}})
        self.assertEqual(s._ctx, 95010, "a subagent's usage is not this chat's context")
        s._handle_event({"type": "result"})
        self.assertGreater(s._done_at, 0)
        s._handle_event({"type": "system", "subtype": "compact_boundary"})
        self.assertEqual(s._ctx, 0)

    def test_settings_ranges(self):
        self.assertLessEqual(sw.SETTING_RANGES["autoCompactMin"][1], 59)
        self.assertEqual(sw.DEFAULT_SETTINGS["autoCompactMin"], 50)


if __name__ == "__main__":
    unittest.main()
