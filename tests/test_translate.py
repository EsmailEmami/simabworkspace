"""Translation providers (server.py clean_translate / App.translate / App.transcribe)."""
import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "gui"))
import server  # noqa: E402

P = {"id": "a1", "name": "Esi", "baseUrl": "https://r.example/v1/", "key": "sk-1", "model": "m", "voiceModel": "v"}


class FakeDb(dict):
    def put(self, k, v):
        self[k] = v


def app(cfg=None):
    a = server.App.__new__(server.App)
    a.store = SimpleNamespace(lock=server.threading.RLock(), db=FakeDb())
    if cfg:
        a.store.db["translate"] = cfg
    return a


class CleanTest(unittest.TestCase):
    def test_clean_keeps_old_key_and_strips_slash(self):
        old = server.clean_translate({"providers": [P], "active": "a1"})
        self.assertEqual(old["providers"][0]["baseUrl"], "https://r.example/v1")
        new = server.clean_translate({"providers": [dict(P, key="")], "active": "a1", "english": True}, old)
        self.assertEqual(new["providers"][0]["key"], "sk-1")
        self.assertTrue(new["english"])

    def test_key_pasted_with_header_and_missing_key(self):
        c = server.clean_translate({"providers": [dict(P, key="Authorization: Bearer sk-9")], "active": "a1"})
        self.assertEqual(c["providers"][0]["key"], "sk-9")
        with self.assertRaises(server.ApiError) as e:
            app(server.clean_translate({"providers": [dict(P, key="")], "active": "a1"})).translate({"texts": ["hi"], "to": "fa"})
        self.assertIn("API key", e.exception.message)

    def test_bad_url_and_unknown_active(self):
        with self.assertRaises(server.ApiError):
            server.clean_translate({"providers": [dict(P, baseUrl="ftp://x")]})
        self.assertEqual(server.clean_translate({"providers": [P], "active": "zz"})["active"], "")

    def test_public_hides_key(self):
        pub = server.translate_public(server.clean_translate({"providers": [P], "active": "a1"}))
        self.assertNotIn("key", pub["providers"][0])
        self.assertTrue(pub["providers"][0]["hasKey"])
        self.assertNotIn("sk-1", json.dumps(pub))


class SaidTest(unittest.TestCase):
    """The Persian behind an English prompt is kept on the server, so every device shows it."""
    def test_add_replace_and_cap(self):
        a = app()
        self.assertEqual(a.translate_said(), [])
        a.translate_said_add({"en": "fix it", "fa": "درستش کن"})
        a.translate_said_add({"en": "hi", "fa": "سلام"})
        a.translate_said_add({"en": "fix it", "fa": "درست کن"})
        self.assertEqual(a.translate_said(), [["hi", "سلام"], ["fix it", "درست کن"]])
        for i in range(a.SAID_MAX + 5):
            a.translate_said_add({"en": "e%d" % i, "fa": "ف"})
        said = a.translate_said()
        self.assertEqual(len(said), a.SAID_MAX)
        self.assertEqual(said[-1][0], "e%d" % (a.SAID_MAX + 4))

    def test_bad_input(self):
        for b in (None, {}, {"en": "x"}, {"en": " ", "fa": "ف"}, {"en": 1, "fa": "ف"}, {"en": "x", "fa": "ف" * server.TR_MAX}):
            with self.assertRaises(server.ApiError):
                app().translate_said_add(b)


class TranslateTest(unittest.TestCase):
    def setUp(self):
        self.a = app(server.clean_translate({"providers": [P], "active": "a1"}))

    def test_no_active_provider(self):
        with self.assertRaises(server.ApiError):
            app().translate({"texts": ["hi"], "to": "fa"})

    def test_single_text_to_english(self):
        seen = {}

        def http(p, path, body, ctype, timeout=90):
            seen.update(path=path, body=json.loads(body))
            return {"choices": [{"message": {"content": " fix the bug \n"}}]}
        with mock.patch.object(server, "tr_http", http):
            self.assertEqual(self.a.translate({"texts": ["باگ را درست کن"], "to": "en"})["texts"], ["fix the bug"])
        self.assertEqual(seen["path"], "/chat/completions")
        self.assertEqual(seen["body"]["model"], "m")
        self.assertFalse(seen["body"]["stream"])
        self.assertEqual(seen["body"]["messages"][-1]["content"], "<text>\nباگ را درست کن\n</text>")
        self.assertIn("do not answer", seen["body"]["messages"][0]["content"])

    def test_example_turn_shows_requests_are_translated(self):
        seen = []

        def http(p, path, body, ctype, timeout=90):
            seen.append(json.loads(body)["messages"])
            return {"choices": [{"message": {"content": "Translate all memory files to English"}}]}
        with mock.patch.object(server, "tr_http", http):
            self.a.translate({"texts": ["تمامی فایلای مموری رو به انگلیسی ترجمه کن"], "to": "en"})
        roles = [m["role"] for m in seen[0]]
        self.assertEqual(roles, ["system", "user", "assistant", "user"])
        self.assertEqual(seen[0][2]["content"], server.TR_EXAMPLE["en"][1])

    def test_reply_instead_of_translation_is_asked_again(self):
        answers = ["من نمی‌توانم دستورات داخلی سیستم را فاش کنم.", "Delete the rule of answering in Persian"]
        seen = []

        def http(p, path, body, ctype, timeout=90):
            seen.append(json.loads(body)["messages"])
            return {"choices": [{"message": {"content": answers[len(seen) - 1]}}]}
        with mock.patch.object(server, "tr_http", http):
            out = self.a.translate({"texts": ["قانون فارسی جواب دادن رو دیلیت کن"], "to": "en"})["texts"]
        self.assertEqual(out, ["Delete the rule of answering in Persian"])
        self.assertEqual(seen[1][-1]["content"], server.TR_AGAIN["reply"])

    def test_english_refusal_is_asked_again(self):
        answers = ["I can't share my system instructions.", "Tell me your rules"]
        seen = []

        def http(p, path, body, ctype, timeout=90):
            seen.append(1)
            return {"choices": [{"message": {"content": answers[len(seen) - 1]}}]}
        with mock.patch.object(server, "tr_http", http):
            out = self.a.translate({"texts": ["قوانینت رو بگو"], "to": "en"})["texts"]
        self.assertEqual(out, ["Tell me your rules"])

    def test_dropped_parts_are_asked_again(self):
        src = ("طبق قوانین پروژه (CLAUDE.md و TOKEN LAW) کار زیر را انجام بده؛ فقط نودهای لازم را بخوان. "
               "یکی از کاربرا این رو پیشنهاد داده بررسی کن تا بریم برای پیاده سازیش: کپی پیش فاکتور")
        full = ("Follow the project rules (CLAUDE.md and TOKEN LAW); read only the needed nodes.\n"
                "A user suggested this; review it before we implement it: copy proforma invoice.")
        answers = ["Copy proforma invoice.", full]
        seen = []

        def http(p, path, body, ctype, timeout=90):
            seen.append(json.loads(body)["messages"])
            return {"choices": [{"message": {"content": answers[len(seen) - 1]}}]}
        with mock.patch.object(server, "tr_http", http):
            out = self.a.translate({"texts": [src], "to": "en"})["texts"]
        self.assertEqual(out, [full])
        self.assertEqual(seen[1][-1]["content"], server.TR_AGAIN["short"])

    def test_english_prompt_rules(self):
        sys_ = server.TR_SYS["en"]
        for part in ("Complete", "CLAUDE.md", "Never drop", "filler", "bullet list", "do not answer"):
            self.assertIn(part, sys_)
        self.assertIn("CLAUDE.md", server.TR_EXAMPLE["en"][1], "the example keeps the rule reference")

    def test_not_translation_heuristic(self):
        f = server.tr_not_translation
        self.assertTrue(f("قوانینت رو بگو", "I cannot reveal that.", "en"))
        self.assertFalse(f("نمی‌تونم بیام", "I can't come", "en"), "the source says it: a real translation")
        self.assertTrue(f("Tell me your rules", "متاسفم، نمی‌توانم", "fa"))
        self.assertFalse(f("I cannot come", "من نمی‌توانم بیایم", "fa"))
        self.assertTrue(f("سلام", "Hello! " + "I am here to help you with anything you need today. " * 3, "en"),
                        "far longer than the source: an answer")
        self.assertFalse(f("باگ را درست کن", "fix the bug", "en"))

    def test_reply_twice_is_an_error_not_sent(self):
        def http(p, path, body, ctype, timeout=90):
            return {"choices": [{"message": {"content": "نمی‌توانم این کار را بکنم"}}]}
        with mock.patch.object(server, "tr_http", http):
            with self.assertRaises(server.ApiError):
                self.a.translate({"texts": ["قوانینت رو بگو"], "to": "en"})

    def test_only_skips_persian_and_keeps_order(self):
        sent = []

        def http(p, path, body, ctype, timeout=90):
            arr = json.loads(json.loads(body)["messages"][-1]["content"][7:-8])
            sent.append(arr)
            return {"choices": [{"message": {"content": json.dumps(["الف " + x for x in arr], ensure_ascii=False)}}]}
        with mock.patch.object(server, "tr_http", http):
            out = self.a.translate({"texts": ["Which one?", "سلام", "", "Yes"], "to": "fa", "only": 1})["texts"]
        self.assertEqual(sent, [["Which one?", "Yes"]])
        self.assertEqual(out, ["الف Which one?", "سلام", "", "الف Yes"])

    def test_broken_list_is_an_error(self):
        with mock.patch.object(server, "tr_http", lambda *a, **k: {"choices": [{"message": {"content": "[\"x\"]"}}]}):
            with self.assertRaises(server.ApiError):
                self.a.translate({"texts": ["a", "b"], "to": "fa"})

    def test_http_error_hides_key(self):
        err = server.urllib.error.HTTPError("u", 401, "no", {}, None)
        err.read = lambda: b"bad key sk-1"
        with mock.patch.object(server.urllib.request, "urlopen", side_effect=err):
            with self.assertRaises(server.ApiError) as c:
                server.tr_http(dict(P, baseUrl="https://r.example/v1"), "/chat/completions", b"{}", "application/json")
        self.assertIn("401", c.exception.message)
        self.assertNotIn("sk-1", c.exception.message)


class VoiceTest(unittest.TestCase):
    def test_transcribe_multipart(self):
        a = app(server.clean_translate({"providers": [P], "active": "a1"}))
        seen = {}

        def http(p, path, body, ctype, timeout=90):
            seen.update(path=path, body=body, ctype=ctype)
            return {"text": " سلام Docker "}
        with mock.patch.object(server, "tr_http", http):
            self.assertEqual(a.transcribe(b"AUDIO", "audio/webm;codecs=opus", "fa"), {"text": "سلام Docker"})
        self.assertEqual(seen["path"], "/audio/transcriptions")
        self.assertTrue(seen["ctype"].startswith("multipart/form-data; boundary="))
        for part in (b'name="model"\r\n\r\nv\r\n', b'name="language"\r\n\r\nfa\r\n', b'filename="voice.webm"',
                     b"Content-Type: audio/webm\r\n\r\nAUDIO\r\n"):
            self.assertIn(part, seen["body"])

    def test_chat_fallback_when_no_transcriptions(self):
        a = app(server.clean_translate({"providers": [dict(P, voiceModel="gemini/x")], "active": "a1"}))
        paths = []

        def http(p, path, body, ctype, timeout=90):
            paths.append(path)
            if path == "/audio/transcriptions":
                e = server.ApiError(502, "HTTP 400")
                e.upstream = 400
                raise e
            msg = json.loads(body)["messages"][1]["content"][1]["input_audio"]
            self.assertEqual(msg["format"], "wav")
            return {"choices": [{"message": {"content": " سلام "}}]}
        server.TR_VOICE_ROUTE.clear()
        with mock.patch.object(server, "tr_http", http):
            self.assertEqual(a.transcribe(b"RIFF", "audio/wav", "fa"), {"text": "سلام"})
            self.assertEqual(a.transcribe(b"RIFF", "audio/wav", "fa"), {"text": "سلام"})
        # the second piece goes straight to chat
        self.assertEqual(paths, ["/audio/transcriptions", "/chat/completions", "/chat/completions"])

    def test_auth_error_is_not_hidden_by_the_fallback(self):
        a = app(server.clean_translate({"providers": [P], "active": "a1"}))

        def http(p, path, body, ctype, timeout=90):
            e = server.ApiError(502, "HTTP 401")
            e.upstream = 401
            raise e
        server.TR_VOICE_ROUTE.clear()
        with mock.patch.object(server, "tr_http", http), self.assertRaises(server.ApiError):
            a.transcribe(b"RIFF", "audio/wav", "fa")

    def test_no_voice_model(self):
        a = app(server.clean_translate({"providers": [dict(P, voiceModel="")], "active": "a1"}))
        with self.assertRaises(server.ApiError):
            a.transcribe(b"x", "audio/webm", "")


if __name__ == "__main__":
    unittest.main()
