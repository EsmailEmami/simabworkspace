"""A request to Claude's API that never answers: the chat interrupts and sends "continue" by itself."""
import sys
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gui"))
import server as sw  # noqa: E402


def session():
    s = object.__new__(sw.ChatSession)
    s._req_at, s._stall_retries, s._stall_resend = 0.0, 0, 0.0
    s.busy, s.agent, s.session_id, s.events = True, False, "", []
    s.logged, s.requests, s.sent = [], [], []
    s._log = s.logged.append
    s._request = s.requests.append
    s._broadcast = lambda m: None
    s._notify = lambda *a: None
    s._cost_seen, s.on_cost = 0.0, None
    s.handle = s.sent.append
    return s


def status(s, st):
    s._handle_event({"type": "system", "subtype": "status", "status": st})


class StallTest(unittest.TestCase):
    def test_quiet_request_is_interrupted_then_continued(self):
        s = session()
        status(s, "requesting")
        s._check_stall()
        self.assertEqual(s.requests, [])                     # not yet
        s._req_at -= sw.ChatSession.REQ_STALL + 1
        s._check_stall()
        self.assertEqual(s.requests, [{"subtype": "interrupt"}])
        self.assertTrue(any(e.get("type") == "_error" for e in s.logged))
        s._handle_event({"type": "result", "subtype": "error_during_execution"})
        self.assertEqual(s.sent, [{"t": "send", "content": sw.ChatSession.CONTINUE_TEXT}])
        self.assertEqual(s._stall_resend, 0.0)

    def test_continue_sent_even_without_result(self):
        s = session()
        status(s, "requesting")
        s._req_at -= sw.ChatSession.REQ_STALL + 1
        s._check_stall()
        s._stall_resend -= 16
        s._check_stall()
        self.assertEqual(len(s.sent), 1)

    def test_answer_starting_clears_the_watch(self):
        s = session()
        status(s, "requesting")
        s._handle_event({"type": "stream_event", "event": {"type": "message_start"}})
        self.assertEqual(s._req_at, 0.0)
        s._req_at = time.time() - 1000
        s.busy = False                                        # idle chats are never touched
        s._check_stall()
        self.assertEqual(s.requests, [])

    def test_gives_up_after_a_few_tries(self):
        s = session()
        for _ in range(sw.ChatSession.STALL_TRIES + 1):
            status(s, "requesting")
            s._req_at -= sw.ChatSession.REQ_STALL + 1
            s._check_stall()
            s._stall_resend = 0.0
        self.assertEqual(len(s.requests), sw.ChatSession.STALL_TRIES)
        self.assertIn("several times", [e for e in s.logged if e.get("type") == "_error"][-1]["text"])


if __name__ == "__main__":
    unittest.main()
