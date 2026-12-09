"""Chats that start chats: the "chats" MCP server every chat gets (CHATS_MCP_PY), run for real."""
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "gui"))
import server as sw  # noqa: E402

PARENT = "0123456789abcdef"


class ChatsMcp(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp()
        self.base = os.path.join(self.home, ".cache", "simabworkspace")
        self.n = 0

    def call(self, me, *calls, env=None):
        msgs = [{"jsonrpc": "2.0", "id": 0, "method": "initialize", "params": {}},
                {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}]
        for i, (name, args) in enumerate(calls):
            msgs.append({"jsonrpc": "2.0", "id": 10 + i, "method": "tools/call", "params": {"name": name, "arguments": args}})
        r = subprocess.run([sys.executable, "-c", sw.CHATS_MCP_PY], input="\n".join(json.dumps(m) for m in msgs).encode(),
                           env=dict({"HOME": self.home, "PATH": os.environ["PATH"], "SIMAB_CHAT": me}, **(env or {})),
                           capture_output=True, timeout=30, cwd=self.home)
        out = {m["id"]: m for m in (json.loads(x) for x in r.stdout.splitlines())}
        self.assertEqual(out[0]["result"]["serverInfo"]["name"], "chats")
        self.guide = out[0]["result"]["instructions"]
        self.assertEqual({t["name"] for t in out[1]["result"]["tools"]},
                         {"start_chat", "list_chats", "wait_chats", "chat_answer", "send_chat", "stop_chat"})
        return [(out[10 + i]["result"]["content"][0]["text"], out[10 + i]["result"]["isError"]) for i in range(len(calls))]

    def child(self, me, title="t"):
        (txt, err), = self.call(me, ("start_chat", {"prompt": "Do the task\nwith details", "title": title}))
        self.assertFalse(err, txt)
        return txt[5:21], txt

    def relay(self, key, events, alive=True):
        d = os.path.join(self.base, "chats", key)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "out.log"), "w") as f:
            f.write("".join(json.dumps(e) + "\n" for e in events))
        with open(os.path.join(d, "pid"), "w") as f:
            f.write(str(os.getpid() if alive else 999999999))
        return d

    def test_start_writes_the_card_and_answers_with_the_spawn_mark(self):
        k, txt = self.child(PARENT, "Learn drafts")
        self.assertIn("[sw-spawn:%s]" % k, txt)
        self.assertRegex(txt, r'^Chat [0-9a-f]{16} started \("Learn drafts"\)')
        c = json.loads(Path(self.base, "tree", k + ".json").read_text())
        self.assertEqual((c["parent"], c["depth"], c["prompt"]), (PARENT, 1, "Do the task\nwith details"))
        (txt, err), = self.call(PARENT, ("start_chat", {"prompt": "  "}))
        self.assertTrue(err)

    def test_a_tree_grows_but_not_too_deep(self):
        k1, _ = self.child(PARENT)
        k2, _ = self.child(k1)
        k3, _ = self.child(k2)
        (txt, err), = self.call(k3, ("start_chat", {"prompt": "one more level"}))
        self.assertTrue(err)
        self.assertIn("too deep", txt)
        (txt, err), = self.call(PARENT, ("list_chats", {}))
        self.assertIn(k1, txt)
        self.assertIn("  - " + k2, txt)
        self.assertIn("    - " + k3, txt)
        (txt, err), = self.call(k1, ("chat_answer", {"id": k2}))
        self.assertFalse(err, "a grandchild is mine too")
        (txt, err), = self.call(k2, ("chat_answer", {"id": k1}))
        self.assertTrue(err, "never a parent / sibling chat")

    def test_states_answer_and_send(self):
        k, _ = self.child(PARENT)
        (txt, _), = self.call(PARENT, ("list_chats", {}))
        self.assertIn("[opening]", txt)
        self.relay(k, [{"type": "system", "subtype": "init"}])
        (txt, _), = self.call(PARENT, ("list_chats", {}))
        self.assertIn("[working]", txt)
        self.relay(k, [{"type": "control_request", "request_id": "r1", "request": {"subtype": "can_use_tool"}}])
        (txt, _), = self.call(PARENT, ("list_chats", {}))
        self.assertIn("waiting for the user", txt)
        (txt, err), = self.call(PARENT, ("send_chat", {"id": k, "message": "more"}))
        self.assertTrue(err, "not while it works")
        d = self.relay(k, [{"type": "user", "isReplay": True}, {"type": "result", "result": "All done: 3 files"}])
        os.mkfifo(os.path.join(d, "in"))
        fd = os.open(os.path.join(d, "in"), os.O_RDWR)
        try:
            (a, _), (w, _), (s, err) = self.call(PARENT, ("chat_answer", {"id": k}), ("wait_chats", {"timeout_s": 5}),
                                                 ("send_chat", {"id": k, "message": "now the tests"}))
            self.assertIn("All done: 3 files", a)
            self.assertIn("[done]", w)
            self.assertFalse(err, s)
            m = json.loads(os.read(fd, 65536).decode())
            self.assertEqual(m["message"]["content"][0]["text"], "now the tests")
            self.assertEqual(m["type"], "user")
        finally:
            os.close(fd)
        self.relay(k, [{"type": "result", "result": "x"}], alive=False)
        (txt, _), = self.call(PARENT, ("list_chats", {}))
        self.assertIn("closed (finished)", txt)

    def test_wait_returns_when_the_time_is_up(self):
        k, _ = self.child(PARENT)
        self.relay(k, [{"type": "system", "subtype": "init"}])
        t = time.time()
        (txt, _), = self.call(PARENT, ("wait_chats", {"ids": [k], "timeout_s": 5}))
        self.assertIn("[working]", txt)
        self.assertLess(time.time() - t, 20)

    def test_stop_ends_the_chat_and_its_branch_only(self):
        k1, _ = self.child(PARENT)
        k2, _ = self.child(k1)
        k3, _ = self.child(PARENT)
        procs = {}
        for k in (k1, k2, k3):
            procs[k] = subprocess.Popen(["sleep", "60"])
            self.relay(k, [])
            Path(self.base, "chats", k, "pid").write_text(str(procs[k].pid))
        try:
            (txt, err), = self.call(k3, ("stop_chat", {"id": k1}))
            self.assertTrue(err, "not a sibling")
            (txt, err), = self.call(PARENT, ("stop_chat", {"id": k1}))
            self.assertFalse(err, txt)
            self.assertEqual(procs[k1].wait(5), -15)
            self.assertEqual(procs[k2].wait(5), -15, "the grandchild too")
            self.assertIsNone(procs[k3].poll(), "the other branch keeps working")
        finally:
            for p in procs.values():
                p.kill()
                p.wait()

    def test_model_and_effort_go_on_the_card(self):
        (txt, err), = self.call(PARENT, ("start_chat", {"prompt": "find the callers", "model": "haiku", "effort": "low"}))
        self.assertFalse(err, txt)
        c = json.loads(Path(self.base, "tree", txt[5:21] + ".json").read_text())
        self.assertEqual((c["model"], c["effort"]), ("haiku", "low"))
        (txt, err), = self.call(PARENT, ("start_chat", {"prompt": "x", "model": "gpt"}))
        self.assertTrue(err)

    def test_the_parent_gets_the_report_not_the_whole_answer(self):
        k, _ = self.child(PARENT)
        long = "step\n" * 2000 + "## Report\nFixed a.py:3. Left: tests."
        self.relay(k, [{"type": "result", "result": long}])
        (a, _), (f, _), (ls, _) = self.call(PARENT, ("chat_answer", {"id": k}), ("chat_answer", {"id": k, "full": True}), ("list_chats", {}))
        self.assertEqual(a, "state: done\n\nFixed a.py:3. Left: tests.")
        self.assertIn("step\nstep", f)
        self.assertIn("report: Fixed a.py:3. Left: tests.", ls)
        self.relay(k, [{"type": "result", "result": "x" * 3000}])
        (a, _), = self.call(PARENT, ("chat_answer", {"id": k}))
        self.assertLess(len(a), 1600, "no report: only the end")

    def test_budget_counts_the_whole_tree(self):
        k1, _ = self.child(PARENT)
        k2, _ = self.child(k1)
        self.relay(PARENT, [{"type": "result", "result": "a", "total_cost_usd": 1.0}])
        self.relay(k1, [{"type": "result", "result": "b", "total_cost_usd": 0.5},
                        {"type": "result", "result": "c", "total_cost_usd": 0.25},     # Claude restarted: counted again
                        {"type": "result", "result": "d", "total_cost_usd": 0.5}])
        self.relay(k2, [{"type": "result", "result": "e", "total_cost_usd": 1.0}])
        (txt, _), = self.call(PARENT, ("list_chats", {}), env={"SIMAB_BUDGET": "10"})
        self.assertIn("tree spent $3.00 of $10.00", txt)
        (txt, err), = self.call(k2, ("start_chat", {"prompt": "more work"}), env={"SIMAB_BUDGET": "3"})
        self.assertTrue(err)
        self.assertIn("budget reached", txt, "a grandchild sees the whole tree's spending")
        (txt, err), = self.call(k2, ("start_chat", {"prompt": "more work"}))
        self.assertFalse(err, "no budget = no limit")

    def test_a_read_finished_quiet_chat_is_closed(self):
        k, _ = self.child(PARENT)
        p = subprocess.Popen(["sleep", "60"])
        try:
            d = self.relay(k, [{"type": "result", "result": "## Report\nok"}])
            Path(d, "pid").write_text(str(p.pid))
            self.call(PARENT, ("chat_answer", {"id": k}), ("list_chats", {}))
            self.assertIsNone(p.poll(), "just read: still open")
            c = json.loads(Path(self.base, "tree", k + ".json").read_text())
            c["readAt"] -= 3600
            Path(self.base, "tree", k + ".json").write_text(json.dumps(c))
            old = time.time() - 3600
            os.utime(Path(d, "out.log"), (old, old))
            self.call(PARENT, ("list_chats", {}))
            self.assertEqual(p.wait(5), -15)
        finally:
            p.kill()
            p.wait()

    def test_same_file_edited_by_two_chats_is_flagged(self):
        k1, _ = self.child(PARENT)
        k2, _ = self.child(PARENT)
        edit = lambda f: {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "Edit", "input": {"file_path": f}}]}}
        self.relay(k1, [edit("src/a.py"), edit("src/b.py")])
        self.relay(k2, [edit(os.path.join(self.home, "src/a.py"))])
        (txt, _), = self.call(PARENT, ("list_chats", {}))
        self.assertIn("edited by more than one chat", txt)
        self.assertIn(os.path.join(self.home, "src/a.py"), txt)
        self.assertNotIn("src/b.py —", txt)

    def test_tree_json_for_the_app(self):
        k1, _ = self.child(PARENT, "one")
        k2, _ = self.child(k1, "two")
        self.relay(k2, [{"type": "result", "result": "x", "total_cost_usd": 0.5}])
        r = subprocess.run([sys.executable, "-c", sw.CHATS_MCP_PY, "--tree", k2], capture_output=True, timeout=10,
                           env={"HOME": self.home, "SIMAB_BUDGET": "5"})
        t = json.loads(r.stdout)
        self.assertEqual(t["root"], PARENT)
        self.assertEqual([(n["key"], n["depth"]) for n in t["nodes"]], [(PARENT, 0), (k1, 1), (k2, 2)])
        self.assertEqual((t["nodes"][2]["state"], t["cost"], t["budget"]), ("done", 0.5, 5.0))
        self.assertGreater(t["nodes"][2]["at"], 0, "when it was started, for the app's 'started 3m ago'")
        self.assertEqual(t["nodes"][2]["readAt"], 0, "its report is not read yet")
        self.assertIsInstance(t["nodes"][2]["quiet"], int)

    def test_planned_steps_show_until_started(self):
        tree = lambda: json.loads(subprocess.run([sys.executable, "-c", sw.CHATS_MCP_PY, "--tree", PARENT], capture_output=True,
                                                 timeout=10, env={"HOME": self.home}).stdout)["nodes"]
        (txt, err), = self.call(PARENT, ("start_chat", {"prompt": "step one", "title": "step 1", "then": ["step 2", " ", "step 3"]}))
        self.assertFalse(err, txt)
        self.assertEqual([(n["title"], n["state"], n.get("after")) for n in tree()[1:]],
                         [("step 1", "opening", None), ("step 2", "planned", "step 1"), ("step 3", "planned", "step 2")])
        self.child(PARENT, "step 2")
        self.assertEqual([(n["title"], n["state"]) for n in tree()[1:]][-1], ("step 3", "planned"),
                         "a started step leaves the plan, the rest stays")
        self.assertIn("how many chats you start", self.guide)
        self.assertIn('"then"', self.guide)

    def test_wake_once_when_its_chats_finished_unread(self):
        run = lambda: json.loads(subprocess.run([sys.executable, "-c", sw.CHATS_MCP_PY, "--wake", PARENT], capture_output=True,
                                                timeout=10, env={"HOME": self.home}).stdout)
        k1, _ = self.child(PARENT, "one")
        k2, _ = self.child(PARENT, "two")
        self.relay(k1, [{"type": "result", "result": "a", "total_cost_usd": 0.1}])
        self.relay(k2, [{"type": "assistant", "message": {"content": []}}])
        self.assertEqual(run(), {"wake": False}, "one still works: wait_chats / the next check handles it")
        self.relay(k2, [{"type": "result", "result": "b", "total_cost_usd": 0.1}])
        self.assertEqual(run(), {"wake": True, "titles": sorted(["one", "two"], key=lambda t: {"one": k1, "two": k2}[t])})
        self.assertEqual(run(), {"wake": False}, "only once (one device)")

    def test_claude_is_told_to_split_work_by_itself(self):
        k1, _ = self.child(PARENT)
        self.assertIn("without being asked", self.guide)
        self.assertIn("never split just to split", self.guide)
        self.assertIn("Do not end your turn to wait", self.guide)
        self.assertIn("Never hand the user a prompt to paste", self.guide)
        k2, _ = self.child(k1)
        k3, _ = self.child(k2)
        self.call(k3, ("list_chats", {}))
        self.assertIn("deepest level", self.guide, "the last level is told to do the work itself")

    def test_claim_gives_the_prompt_once(self):
        k, _ = self.child(PARENT, "T")
        run = lambda: json.loads(subprocess.run([sys.executable, "-c", sw.CHATS_CLAIM_PY, k], capture_output=True,
                                                env={"HOME": self.home}, timeout=10).stdout)
        self.assertEqual(run(), {"prompt": "Do the task\nwith details", "title": "T", "parent": PARENT, "model": "", "effort": ""})
        self.assertEqual(run()["prompt"], "", "a second device sends nothing")


    def test_limit_comes_from_settings_env(self):
        self.call(PARENT, ("start_chat", {"prompt": "a"}), env={"SIMAB_KIDS": "1"})
        (txt, err), = self.call(PARENT, ("start_chat", {"prompt": "b"}), env={"SIMAB_KIDS": "1"})
        self.assertTrue(err)
        self.assertIn("started 1 chats (the limit)", txt)
        (txt, err), = self.call(PARENT, ("start_chat", {"prompt": "b"}), env={"SIMAB_KIDS": "5"})
        self.assertFalse(err, txt)

    def test_setting_reaches_mcp_config(self):
        env = json.loads(sw.chats_mcp_config(PARENT, 0, False, 25))["mcpServers"]["chats"]["env"]
        self.assertEqual(env["SIMAB_KIDS"], "25")
        self.assertNotIn("SIMAB_KIDS", json.loads(sw.chats_mcp_config(PARENT))["mcpServers"]["chats"]["env"])
        self.assertIn("SIMAB_KIDS", sw.chat_remote_script("~/p", "claude", [], PARENT, kids=25))
        self.assertEqual(sw.DEFAULT_SETTINGS["chatsMaxKids"], sw.CHATS_MAX_KIDS)


class ChatCommand(unittest.TestCase):
    def test_every_chat_with_a_key_gets_the_chats_tools(self):
        s = sw.chat_remote_script("~/p", "claude", [], PARENT)
        self.assertIn("--allowedTools mcp__chats --mcp-config", s)
        self.assertEqual(json.loads(sw.chats_mcp_config(PARENT, 7))["mcpServers"]["chats"]["env"]["SIMAB_BUDGET"], "7")
        self.assertIn("SIMAB_BUDGET", sw.chat_remote_script("~/p", "claude", [], PARENT, budget=7))
        cfg = sw.chats_mcp_config(PARENT)
        self.assertEqual(json.loads(cfg)["mcpServers"]["chats"]["env"], {"SIMAB_CHAT": PARENT})
        self.assertEqual(sw.chats_mcp_config("x; rm -rf ~"), "")
        self.assertNotIn("mcp__chats", sw.chat_remote_script("~/p", "claude", []))


class SpawnSettings(unittest.TestCase):
    def test_model_effort_from_the_card_mode_from_the_parent(self):
        app = sw.App.__new__(sw.App)
        parent = mock.Mock(spec=sw.ChatSession)
        parent.relay_key, parent.mode = PARENT, "acceptEdits"
        app.sessions = {"s1": parent}
        b = {"model": "opus", "effort": "high", "mode": "default"}
        app._spawn_settings(b, {"parent": PARENT, "model": "haiku", "effort": "low"})
        self.assertEqual(b, {"model": "haiku", "effort": "low", "mode": "acceptEdits"})
        parent.mode = "plan"
        b = {"model": "opus", "effort": "high", "mode": "default"}
        app._spawn_settings(b, {"parent": PARENT, "model": "bad", "effort": ""})
        self.assertEqual(b, {"model": "opus", "effort": "high", "mode": "default"}, "plan is not inherited")
        self.assertIn("## Report", sw.CHATS_REPORT)
        b = {"spec": {"kind": "chat"}}
        app._spawn_settings(b, {"parent": PARENT})
        self.assertEqual(b["spec"]["parentRelay"], PARENT, "every device nests it inside its parent")

    def test_old_started_chat_finds_its_parent_from_the_tree_card(self):
        app = sw.App.__new__(sw.App)
        app.store = mock.Mock(settings={})
        s = mock.Mock(spec=sw.ChatSession)
        s.relay_key, s.spec, s.built = "fedcba9876543210", {"kind": "chat"}, {"conf": object()}
        with mock.patch.object(sw, "remote_python", return_value={"parent": PARENT}) as rp:
            app._find_parent(s)
        self.assertEqual(s.spec["parentRelay"], PARENT)
        self.assertEqual(rp.call_args[0][1:3], (sw.CHATS_PARENT_PY, ["fedcba9876543210"]))
        with mock.patch.object(sw, "remote_python") as rp:
            app._find_parent(s)                       # already known: no ssh
        rp.assert_not_called()
        s.spec = {"kind": "chat"}
        with mock.patch.object(sw, "remote_python", return_value={"parent": ""}):
            app._find_parent(s)                       # a top chat
        self.assertNotIn("parentRelay", s.spec)
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"HOME": t}):
            d = Path(t) / ".cache/simabworkspace/tree"
            d.mkdir(parents=True)
            (d / "fedcba9876543210.json").write_text(json.dumps({"parent": PARENT}))
            out = subprocess.run([sys.executable, "-c", sw.CHATS_PARENT_PY, "fedcba9876543210"], capture_output=True, text=True, env=dict(os.environ, HOME=t))
            self.assertEqual(json.loads(out.stdout), {"parent": PARENT})

    def test_reopening_a_chat_does_not_claim_a_started_chat(self):
        # a resumed chat went through the start_chat claim with no key: "cannot access local variable 'k'"
        app = sw.App.__new__(sw.App)
        app._restored, app.sessions = mock.Mock(), {}
        app.store, app.web = mock.Mock(settings={}), True
        app.projects = lambda **kw: []
        with mock.patch.object(sw.App, "conf", {}), mock.patch.object(sw, "remote_python") as rp, \
                mock.patch.object(sw, "build_chat", side_effect=RuntimeError("built")):
            with self.assertRaisesRegex(RuntimeError, "built"):
                app._create_session({"kind": "chat", "resume": "11111111-2222-3333-4444-555555555555"})
        rp.assert_not_called()


if __name__ == "__main__":
    unittest.main()
