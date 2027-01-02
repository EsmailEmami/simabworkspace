"""Codex v2 fixtures. Never invoke a real account or SSH server."""
import io
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gui"))
import acp_bridge as bridge
import server as sw


class Codex(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.cwd = tmp.name
        self.b = bridge.CodexBridge(["codex", "app-server"], self.cwd, "Codex")
        self.events = []
        output = patch.object(bridge, "out", self.events.append)
        output.start()
        self.addCleanup(output.stop)
        self.b.send = Mock()
        self.store = sw.Store(Path(self.cwd) / "gui.json")

    def test_auto_title_once_and_respect_manual_name(self):
        b = self.b
        b.sid = "chat"
        request = {"method": "item/tool/call", "id": 7, "params": {
            "threadId": b.sid, "tool": "set_chat_title", "arguments": {"title": " Fix\n tab titles "}}}
        b._agent_request(request)
        b._agent_request(request)
        names = [c.args[0]["params"] for c in b.send.call_args_list if c.args[0].get("method")]
        self.assertEqual(names, [{"threadId": "chat", "name": "Fix tab titles"}])
        b.needs_title = True
        b.event("thread/name/updated", {"threadId": b.sid, "threadName": "Mine"})
        b.send.reset_mock()
        b._agent_request(request)
        b.send.assert_called_once()
        self.assertEqual(self.events[-1]["title"], "Mine")

    def test_web_tool_inputs_and_late_details(self):
        import json
        b = self.b
        for name, args in [("Run", {"command": "git status"}), ("Edit", {
                "file_path": "/project/file", "old_string": "before", "new_string": "after"})]:
            item = {"type": "mcpToolCall", "id": name, "server": "simab_pc", "tool": name}
            b.item(item, False)
            b.item(dict(item, arguments=json.dumps(args), result={"content": [{"type": "text", "text": "ok"}]}), True)
            tool = self.events[-2]["message"]["content"][0]
            self.assertEqual(tool["input"], args)
            self.assertEqual(self.events[-1]["message"]["content"][0]["content"], "ok")
        changes = [{"path": "file.py", "diff": "-before\\n+after", "kind": {"type": "update"}}]
        b.item({"type": "fileChange", "id": "f", "changes": changes}, False)
        self.assertEqual(self.events[-1]["message"]["content"][0]["input"]["changes"], changes)

    def test_codex_prompt_file(self):
        folder = Path(self.cwd) / "prompts"
        folder.mkdir()
        (folder / "check.md").write_text("---\ndescription: Check\n---\nCheck $ARGUMENTS")
        with patch.dict(os.environ, CODEX_HOME=self.cwd):
            self.assertEqual(self.b.inputs([{"type": "text", "text": "/prompts:check cache"}]),
                             [{"type": "text", "text": "Check cache"}])

    def test_codex_live_skills_children_and_commands(self):
        b = self.b
        b.sid = "parent"
        b.call = Mock(return_value={"data": [{"skills": [{"name": "new", "path": "/new"}]}]})
        b.load_skills(True)
        self.assertEqual(self.events[-1]["commands"][0]["name"], "new")
        self.assertTrue(b.call.call_args.args[1]["forceReload"])
        b.item({"type": "collabAgentToolCall", "id": "job", "receiverThreadIds": ["child"],
                "agentsStates": {"child": {"status": "completed", "message": "ready"}}}, False)
        self.assertEqual(next(e for e in self.events if e["type"] == "_codex_child")["message"], "ready")
        b.call.return_value = {"goal": {"objective": "ship"}}
        self.assertEqual(b.command_result("/goal ship"), "ship")
        self.assertEqual(b.call.call_args.args[0], "thread/goal/set")
        b.call.return_value = {"thread": {"id": "fork"}}
        b.command_result("/fork")
        self.assertEqual(self.events[-1]["id"], "fork")

    def test_codex_slash_skills(self):
        b = self.b
        b.rules = []
        b.call = Mock(return_value={"data": [{"skills": [
            {"name": "build", "path": "/build/SKILL.md"},
            {"name": "off", "path": "/off", "enabled": False}]}]})
        self.assertEqual([c["name"] for c in b.init_answer()["commands"]], ["build"])
        self.assertEqual(b.inputs([{"type": "text", "text": "$build test"}])[1],
                         {"type": "skill", "name": "build", "path": "/build/SKILL.md"})

    def test_codex_uses_account_models_on_start_resume_and_switch(self):
        for resume, wanted, expected in [("", "gpt-6.3-astra", "gpt-6.2-sol"),
                                         ("existing", "gone", "gpt-6.2-sol"),
                                         ("", "other", "other")]:
            b = bridge.CodexBridge(["codex", "app-server"], self.cwd, "Codex", resume, wanted)
            b.send = Mock()
            b.call = Mock(side_effect=[{}, {"account": {"type": "chatgpt"}},
                {"data": [{"model": "gone", "hidden": True}, {"model": "gpt-6.2-sol", "isDefault": True}],
                 "nextCursor": "more"}, {"data": [{"model": "other"}]},
                {"thread": {"id": "test", "turns": [{"items": [{"type": "agentMessage", "text": "old"}]}]},
                 "model": expected}])
            b.setup()
            self.assertFalse(b.ready_error)
            method, args, _ = b.call.call_args.args
            self.assertEqual(method, "thread/resume" if resume else "thread/start")
            self.assertEqual("dynamicTools" in args, not resume)
            self.assertEqual(args["model"], expected)
            self.assertEqual(b.model, expected)
            b.set_model("gone")
            self.assertEqual(b.model, "gpt-6.2-sol")

    def test_codex_without_advertised_default_lets_cli_choose(self):
        self.b.want_model = "unavailable"
        self.b.call = Mock(side_effect=[{}, {"account": {"type": "chatgpt"}},
            {"data": [{"model": "offered"}]}, {"thread": {"id": "test"}, "model": "offered"}])
        self.b.setup()
        self.assertNotIn("model", self.b.call.call_args.args[1])
        self.assertEqual(self.b.model, "offered")

    def test_panel_reads_utf8_even_with_windows_text_encoding(self):
        raw = io.BytesIO(bridge.json_line({"text": "فارسی 😀"}).encode("utf-8"))
        self.b.proc = Mock()
        self.b.from_panel = Mock()
        with io.TextIOWrapper(raw, encoding="cp1252", errors="surrogateescape") as stream, \
                patch.object(sys, "stdin", stream), patch.object(threading, "Thread"), patch.object(bridge.time, "sleep"):
            self.b.panel_loop()
        self.b.from_panel.assert_called_once_with({"text": "فارسی 😀"})

    def test_utf8_chat_writes(self):
        for send in (bridge.Bridge.send, sw.ChatSession._write):
            proc = Mock()
            proc.poll.return_value = None
            self.b.proc = proc
            self.assertTrue(send(self.b, {"text": "فارسی 😀\udc81"}))
            data = proc.stdin.write.call_args.args[0]
            self.assertEqual(bridge.json.loads(data), {"text": "فارسی 😀�"})

    def test_mounted_tools_and_approval(self):
        opts = bridge.mounted_codex_options("abc")
        self.assertIn("features.shell_tool=false", opts)
        self.assertIn("features.unified_exec=false", opts)
        self.assertIn("--mcp-serve", opts[-1])
        self.assertIn("--codex", opts[-1])
        self.b.mounted = True
        self.b.sid = "a"
        msg = {"id": 5, "method": "mcpServer/elicitation/request",
               "params": {"threadId": "a", "serverName": "simab_pc", "message": "Run tests?", "mode": "form",
                          "requestedSchema": {"type": "object", "properties": {}}}}
        self.b._agent_request(msg)
        self.b.send.assert_not_called()
        self.b.answer_ask(self.events[-1]["request_id"], {"behavior": "allow"})
        self.assertEqual(self.b.send.call_args.args[0]["result"]["action"], "accept")
        self.b.mode = "plan"
        self.b._agent_request(msg)
        self.assertEqual(self.b.send.call_args.args[0]["result"]["action"], "decline")

        self.b.mode = "auto"
        self.b._agent_request(msg)
        self.assertEqual(self.b.send.call_args.args[0]["result"], {"action": "accept", "content": {}})
        msg["params"]["requestedSchema"]["properties"]["secret"] = {"type": "string"}
        self.b._agent_request(msg)
        self.assertEqual(self.b.send.call_args.args[0]["result"]["action"], "decline")

    def test_safety_notices(self):
        b = self.b
        b.sid, b.started, b.finished = "a", 0, threading.Event()
        b.event("guardianWarning", {"threadId": "b", "message": "other"})
        self.assertFalse(self.events)
        b.event("guardianWarning", {"threadId": "a", "message": "blocked", "secret": "omit"})
        self.assertEqual(self.events[-1]["text"], "blocked")
        b.event("item/autoApprovalReview/completed", {"threadId": "a", "review": {
            "status": "denied", "rationale": "reason"}})
        self.assertIn("reason", self.events[-1]["text"])
        error = {"message": "x" * 800, "codexErrorInfo": "misalignmentPolicyViolation"}
        b.event("error", {"threadId": "a", "error": error})
        b.event("turn/completed", {"threadId": "a", "turn": {"status": "failed", "error": error}})
        self.assertEqual([x["title"] for x in self.events if x["type"] == "_notice"],
                         ["Safety warning", "Permission denied", "Policy violation"])
        self.assertEqual(self.events[-1]["result"], error["message"])

    def test_network_and_turn_only_permissions(self):
        b = self.b
        b.sid = "a"
        b._agent_request({"id": 1, "method": "item/commandExecution/requestApproval",
                          "params": {"networkApprovalContext": {"host": "test.invalid", "protocol": "https", "cookie": "omit"}}})
        self.assertEqual(self.events[-1]["request"]["input"]["network"], {"host": "test.invalid", "protocol": "https"})
        requested = {"network": {"enabled": True}}
        for choice in ("allow", "deny"):
            b._agent_request({"id": 2, "method": "item/permissions/requestApproval",
                              "params": {"permissions": requested}})
            b.answer_ask(self.events[-1]["request_id"], {"behavior": choice, "updatedInput": {"permissions": {"extra": True}}})
            b.send.assert_called_with({"id": 2, "result": {"scope": "turn", "permissions": requested if choice == "allow" else {}}})

    def test_windows_codex_skips_extensionless_npm_script(self):
        files = {"codex": "C:/Program Files/npm/codex", "codex.cmd": "C:/Program Files/npm/codex.cmd"}
        with patch.object(sw, "IS_WIN", True), patch.object(sw, "which", side_effect=files.get):
            exe = sw.codex_executable()
        self.assertEqual(exe, files["codex.cmd"])
        with patch.object(bridge.os, "name", "nt"), patch.object(bridge.shutil, "which", return_value=exe):
            self.assertEqual(bridge.resolve([exe, "app-server"]), ["cmd.exe", "/c", exe, "app-server"])

    def test_windows_codex_extension_filters_platform_and_arch(self):
        home = Path(self.cwd)
        root = home / ".vscode/extensions/openai.chatgpt-1/bin"
        for name in ("win32-x64/codex.exe", "win32-arm64/codex.exe", "linux-x64/codex"):
            path = root / name
            path.parent.mkdir(parents=True)
            path.touch(mode=0o755)
        with patch.object(sw, "IS_WIN", True), patch.object(sw, "which", return_value=None), \
                patch.object(Path, "home", return_value=home), patch.dict(os.environ, {"PROCESSOR_ARCHITECTURE": "AMD64", "PROCESSOR_ARCHITEW6432": ""}):
            self.assertEqual(sw.codex_executable(), str(root / "win32-x64/codex.exe"))
            (root / "win32-x64/codex.exe").unlink()
            self.assertEqual(sw.codex_executable(), "codex.exe")

    def test_turn_usage(self):
        b = self.b
        b.sid, b.model, b.started, b.finished = "t", "gpt-5.4", 0, threading.Event()
        for total in (120, 120, 240):
            b.event("thread/tokenUsage/updated", {"threadId": "t", "tokenUsage": {
                "last": {"inputTokens": 100, "cachedInputTokens": 40, "outputTokens": 20},
                "total": {"totalTokens": total}}})
        b.event("turn/completed", {"threadId": "t", "turn": {"status": "completed"}})
        u = self.events[-1]["codex_usage"]
        self.assertEqual(u["input"], 200)
        self.assertAlmostEqual(u["usd"], .00092)
        self.assertIsNone(b._spent)

    def test_windows_context_and_turn_diff(self):
        b = self.b
        b.event("account/rateLimits/updated", {"rateLimits": {"primary": {"usedPercent": 0, "private": "omit"}}})
        self.assertEqual(self.events[-1]["limits"], {"primary": {"usedPercent": 0}})
        b.sid, b.started, b.finished = "t", 0, threading.Event()
        b.event("thread/tokenUsage/updated", {"threadId": "t", "tokenUsage": {
            "last": {"totalTokens": 125}, "total": {"totalTokens": 1500}, "modelContextWindow": 500}})
        self.assertEqual(self.events[-1], {"type": "_context", "used": 125, "limit": 500})
        for thread, text in [("t", "+new"), ("other", "+wrong")]:
            b.event("turn/diff/updated", {"threadId": thread, "diff": text})
        b.event("turn/completed", {"threadId": "t", "turn": {"status": "completed"}})
        self.assertEqual(self.events[-2]["diff"], "+new")
        self.assertFalse(b.turn_diff)

    def test_appearance_and_web_boundary(self):
        s = self.store.update_settings(dict(chatSize=99, chatLeading=10, uiTheme="contrast", uiFont="mono"))
        self.assertEqual((s["chatSize"], s["chatLeading"], s["uiTheme"]), (24, 125, "contrast"))
        with self.assertRaises(sw.ApiError):
            sw.App.ai_status(Mock(web=True), "local")

    @unittest.skipIf(os.name == "nt", "Unix fixture")
    def test_read_only_probe(self):
        fake = Path(self.cwd, "codex")
        fake.write_text("""#!/usr/bin/env python3
import sys, json
for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg: continue
    result = {"initialize": {}, "config/read": {"config": {}}, "account/read": {"account": {"email": "private"}},
              "account/rateLimits/read": {"rateLimits": {"secondary": {"usedPercent": 15, "secret": 99}}}}
    print(json.dumps({"id": msg["id"], "result": result[msg["method"]]}), flush=True)
""")
        fake.chmod(0o700)
        with patch.object(sw, "codex_executable", return_value=str(fake)):
            self.assertEqual(sw.App.ai_status(Mock(web=False), "local"),
                             {"state": "connected", "limits": {"secondary": {"usedPercent": 15}}})

    def test_provider_catalog(self):
        import urllib.error
        import json
        config = {"profile": "work", "profiles": {"work": {"model_provider": "custom", "model": "active"}},
                  "model_providers": {"custom": {"base_url": "https://example.invalid/v1",
                                                 "env_key": "TEST_PROVIDER_TOKEN"}}}
        ns = {"status": {}}
        exec(sw.CODEX_STATUS_PY.split("exe = sys.argv")[0], ns)
        with patch.dict(os.environ, TEST_PROVIDER_TOKEN="private-fixture"), patch("urllib.request.build_opener") as build:
            request = build.return_value.open
            response = request.return_value.__enter__.return_value
            response.headers = {}
            for code, expected in [(401, "auth"), (403, "auth"), (500, "unavailable"), (504, "timeout"),
                                   (0, "timeout"), (200, "connected"), (200, "model")]:
                ns["status"] = {}
                request.side_effect = (None if code == 200 else urllib.error.HTTPError(
                    "", code, "private-fixture", {}, None) if code else TimeoutError())
                response.read.return_value = json.dumps({"data": [{"id": "active" if expected == "connected" else "other"}]})
                self.assertTrue(ns["probe"](config))
                self.assertEqual(ns["status"]["state"], expected)
                self.assertNotIn("private-fixture", json.dumps(ns["status"]))
                req = request.call_args[0][0]
                self.assertEqual((req.get_method(), req.full_url), ("GET", "https://example.invalid/v1/models"))
                self.assertTrue(req.has_header("Authorization"))
        self.assertFalse(ns["probe"]({"model_provider": "openai"}))

    def test_login_required_blocks_prompts_until_ready(self):
        b = self.b
        b.call = Mock(side_effect=[{}, {"account": None, "requiresOpenaiAuth": True}])
        b.setup()
        self.assertEqual(b.setup_issue, "login")
        self.assertEqual(b.call.call_count, 2)
        session = sw.ChatSession("test", {"agent": "codex-server", "title": "Codex", "spec": {"kind": "chat"}})
        session._write = Mock()
        session.my_requests["init"] = "initialize"
        issue = {"type": "_codex_setup", "issue": b.setup_issue, "text": b.ready_error, "request_id": "init"}
        session.handle({"t": "send", "content": "before"})
        session._handle_event(issue)
        session.handle({"t": "send", "content": "after"})
        session._write.assert_not_called()
        self.assertFalse(session.busy)
        self.assertEqual(session.state()["codexIssue"], issue)
        self.assertNotIn("init", session.my_requests)
        session.my_requests["retry"] = "initialize"
        session._handle_event({"type": "control_response", "response": {
            "request_id": "retry", "subtype": "success", "response": {"models": []}}})
        self.assertNotIn("codexIssue", session.state())

    def test_empty_codex_tab_has_no_resume_until_user_message(self):
        for agent in ("codex", "codex-server"):
            tab = sw.ChatSession("test", {"agent": agent, "title": "Codex", "spec": {"kind": "chat"}})
            sid = "11111111-2222-3333-4444-555555555555"
            tab._handle_event({"type": "system", "subtype": "init", "session_id": sid})
            self.assertFalse(tab.state()["sessionId"])
            self.assertNotIn("resume", tab.spec)
            self.assertFalse(tab.events[-1]["session_id"])
            app = Mock(sessions={"test": tab}, LIVE_KINDS=sw.App.LIVE_KINDS, _live_saved=False)
            sw.App._save_live(app)
            self.assertEqual(app.store.db.put.call_args.args[1]["tabs"], [])
            tab.busy = True
            tab._handle_event({"type": "user", "isReplay": True, "session_id": sid})
            self.assertEqual(tab.spec["resume"], sid)
            self.assertEqual(tab.state()["sessionId"], sid)
            app._live_saved = False
            sw.App._save_live(app)
            self.assertEqual(app.store.db.put.call_args.args[1]["tabs"][0]["spec"]["resume"], sid)

    def test_update_warns_before_interrupting_codex(self):
        tab = sw.ChatSession("id", {"agent": "codex", "title": "Codex", "spec": {"kind": "chat"}})
        tab.proc = Mock()
        tab.busy = True
        app = Mock(sessions={"id": tab})
        self.assertEqual(sw.App.install_update(app), {"activeCodex": 1})
        app.check_update.assert_not_called()

    def test_missing_history_never_silently_replaces_a_conversation(self):
        b = self.b
        b.resume = "existing"
        b.call = Mock(side_effect=[{}, {"account": {}}, {}, bridge.AgentError(1, "no rollout found for thread id")])
        b.setup()
        self.assertEqual(b.setup_issue, "missing")
        self.assertEqual(b.call.call_args.args[0], "thread/resume")
        self.assertEqual(b.resume, "existing")

    def test_missing_codex_is_a_setup_error(self):
        with patch.object(bridge.CodexBridge, "start", side_effect=FileNotFoundError("missing")):
            self.assertEqual(bridge.main(["--name", "Codex", "--", "codex", "app-server"]), 127)
        self.assertEqual([(e["type"], e["issue"]) for e in self.events], [("_codex_setup", "install")])

    def test_paginated_resume(self):
        b = self.b
        b.resume = "c1"
        first = {"items": [{"type": "userMessage", "content": [{"type": "text", "text": "first"}]}]}
        last = {"items": [{"type": "agentMessage", "text": "last"}]}
        b.call = Mock(side_effect=[{}, {"account": {}}, {},
            {"model": "m", "thread": {"id": "c1", "turns": [last]}, "turnsBackwardsCursor": "anchor"},
            {"data": [first], "nextCursor": "page2"}, {"data": [last]}])
        b.setup()
        self.assertFalse(b.ready_error)
        self.assertEqual([e["message"]["content"][0]["text"] for e in self.events], ["first", "last"])
        self.assertEqual(b.call.call_args.args[:2], ("thread/turns/list", {
            "threadId": "c1", "sortDirection": "asc", "itemsView": "full", "limit": 30, "cursor": "page2"}))

    def test_empty_resume_legacy_reader(self):
        b = self.b
        b.resume = b.sid = "saved"
        b.call = Mock(side_effect=[bridge.AgentError(-32601, "unknown method"),
                                   {"thread": {"turns": [{"id": "old"}]}}])
        self.assertEqual(b.history_turns({"thread": {"turns": []}}), [{"id": "old"}])
        self.assertEqual(b.call.call_args.args[:2], ("thread/read", {"threadId": "saved", "includeTurns": True}))

    def test_resume_and_stream(self):
        b = self.b
        Path(self.cwd, "CLAUDE.md").write_text("Project rules")
        for name in ("AGENTS.md", "AGENTS.override.md", "CLAUDE.local.md"):
            Path(self.cwd, name).write_text("private rule body")
        b.mounted = True
        b.resume = "c1"
        b.call = Mock(side_effect=[{}, {"account": {"type": "chatgpt"}},
                      {"data": [{"model": "gpt-test"}]},
                      {"model": "gpt-test", "thread": {"id": "c1", "turns": [{"items": [
                          {"type": "userMessage", "content": [{"type": "text", "text": "سلام"}]},
                          {"type": "agentMessage", "text": "old"}]}]}}])
        b.setup()
        self.assertEqual(b.ready_error, "")
        self.assertEqual(b.call.call_args.args[0], "thread/resume")
        rules = b.call.call_args.args[1]["developerInstructions"]
        self.assertIn("CLAUDE.md", rules)
        for token in ("start_chat", "spawn_agent", "fork_turns='none'", "wait_agent", "required approvals"):
            self.assertIn(token, rules)
        self.assertIn("explicitly requests SSH", rules)
        self.assertIn("simab_pc Run to connect via SSH from the PC", rules)
        self.assertIn("Never substitute a server checkout", rules)
        self.assertNotIn("or run project commands on the server", rules)
        self.assertIn("CLAUDE.local.md", rules)
        self.assertIn("AGENTS.override.md", rules)
        self.assertNotIn("AGENTS.md", rules)
        b.call = Mock(return_value={"data": []})
        self.assertIn("AGENTS.md", b.init_answer()["projectRules"])
        self.assertNotIn("private rule body", str(b.init_answer()))
        self.assertEqual([x["message"]["content"][0]["text"] for x in self.events], ["سلام", "old"])
        b.started = 0
        def event(method, **params):
            b.event(method, dict(params, threadId="c1"))
        item = {"type": "commandExecution", "id": "cmd", "command": "pwd"}
        event("item/started", item=item)
        event("item/completed", item=dict(item, aggregatedOutput="/tmp"))
        event("item/agentMessage/delta", delta="hi")
        event("item/completed", item={"type": "agentMessage", "text": "hi"})
        event("turn/completed", turn={"status": "completed"})
        self.assertTrue(b.finished.is_set())
        self.assertEqual(self.events[-1]["result"], "hi")
        self.assertEqual(self.events[2]["message"]["content"][0]["name"], "Bash")
        self.assertEqual(self.events[3]["message"]["content"][0]["content"], "/tmp")
        self.assertEqual(sum(e["type"] == "assistant" for e in self.events), 3)

    def test_permissions_questions_and_stop(self):
        b = self.b
        b.sid, b.turn = "c1", "t1"
        b._agent_request({"id": 8, "method": "item/commandExecution/requestApproval", "params": {"command": "pwd"}})
        b.answer_ask(self.events[-1]["request_id"], {"behavior": "deny"})
        b.send.assert_called_with({"id": 8, "result": {"decision": "decline"}})
        b._agent_request({"id": 9, "method": "item/tool/requestUserInput", "params": {"questions": [{"id": "q", "question": "Which?"}]}})
        b.answer_ask(self.events[-1]["request_id"], {"behavior": "allow", "updatedInput": {"answers": {"Which?": "A"}}})
        b.send.assert_called_with({"id": 9, "result": {"answers": {"q": {"answers": ["A"]}}}})
        b.from_panel({"type": "control_request", "request_id": "stop", "request": {"subtype": "interrupt"}})
        self.assertEqual(b.send.call_args.args[0]["method"], "turn/interrupt")

    def test_choice_card_round_trip(self):
        questions = [{"id": key, "question": key + "?", "options": [{"label": "A"}, {"label": "B"}]}
                     for key in ("first", "second")]
        self.b._agent_request({"id": 12, "method": "item/tool/requestUserInput", "params": {"questions": questions}})
        card = self.events[-1]
        self.assertEqual(card["request"]["tool_name"], "AskUserQuestion")
        self.assertEqual(card["request"]["input"]["questions"], questions)
        self.b.answer_ask(card["request_id"], {"behavior": "allow", "updatedInput": {
            "answers": {"second?": "custom", "first?": "B"}}})
        self.b.send.assert_called_once_with({"id": 12, "result": {"answers": {
            "first": {"answers": ["B"]}, "second": {"answers": ["custom"]}}}})

    def test_edit_and_live_answer(self):
        b = self.b
        b.sid, b.turn, b.finished = "session", "active", threading.Event()
        b.call = Mock(return_value={})
        b.from_panel({"type": "user", "message": {"content": "later"}})
        key = self.events[-1]["queueKey"]
        b.from_panel({"type": "_edit_queued", "key": key, "text": "changed"})
        b.from_panel({"type": "user", "answer": True, "message": {"content": "yes"}})
        self.assertEqual(b.prompts.get_nowait(), key)
        self.assertEqual(b.queued[key][0]["text"], "changed")
        self.assertEqual(list(b.queued), [key])
        self.assertEqual(b.call.call_args.args[1]["input"][0]["text"], "yes")

    def test_steer_only_selected_message_once(self):
        b = self.b
        b.sid, b.turn, b.finished = "session", "active", threading.Event()
        b.call = Mock(return_value={})
        for text in ("later", "now"):
            b.from_panel({"type": "user", "message": {"content": text}})
        first, second = [e["queueKey"] for e in self.events]
        for _ in range(2):
            b.from_panel({"type": "_steer", "key": second})
        b.call.assert_called_once_with("turn/steer", {"threadId": "session", "expectedTurnId": "active",
                                      "input": [{"type": "text", "text": "now"}]}, timeout=15)
        self.assertEqual(list(b.queued), [first])
        self.assertEqual(self.events[-1]["state"], "steered")
        b.prompts.get = Mock(side_effect=[second, StopIteration])
        with self.assertRaises(StopIteration):
            b._prompt_loop()
        self.assertEqual(b.call.call_count, 1)

    def test_steer_rejection_and_uncertain_delivery(self):
        b = self.b
        b.sid, b.turn, b.finished = "session", "active", threading.Event()
        b.from_panel({"type": "user", "message": {"content": "wait"}})
        key = self.events[-1]["queueKey"]
        b.call = Mock(side_effect=[bridge.AgentError(1, "ended"), RuntimeError("timeout")])
        b.steer(key)
        self.assertIn(key, b.queued)
        self.assertEqual(self.events[-1]["state"], "queued")
        b.steer(key)
        self.assertNotIn(key, b.queued)
        self.assertEqual(self.events[-1]["state"], "unknown")

    def test_steer_transport(self):
        for agent in ("codex", "codex-server", "claude"):
            session = Mock(agent=agent)
            sw.ChatSession.handle(session, {"t": "steer", "key": "bad"})
            session._write.assert_not_called()
            sw.ChatSession.handle(session, {"t": "steer", "key": "a" * 32})
            if agent == "claude":
                session._write.assert_not_called()
            else:
                session._write.assert_called_once_with({"type": "_steer", "key": "a" * 32})

    def test_drop_queued(self):
        b = self.b
        b.from_panel({"type": "user", "message": {"content": "later"}})
        key = self.events[-1]["queueKey"]
        b.from_panel({"type": "_drop_queued", "key": key})
        self.assertEqual(self.events[-1]["state"], "removed")
        b.prompts.get = Mock(side_effect=[key, StopIteration])
        with self.assertRaises(StopIteration):
            b._prompt_loop()
        b.send.assert_not_called()

    def test_duplicate_question_text(self):
        qs = [{"id": k, "question": "Which?"} for k in ("pc", "server")]
        self.b._agent_request({"id": 13, "method": "item/tool/requestUserInput", "params": {"questions": qs}})
        self.b.answer_ask(self.events[-1]["request_id"], {"behavior": "allow", "updatedInput": {
            "byQuestionId": True, "answers": {"pc": "A", "server": "B"}}})
        self.b.send.assert_called_once_with({"id": 13, "result": {"answers": {
            "pc": {"answers": ["A"]}, "server": {"answers": ["B"]}}}})

    def test_separate_project_preferences(self):
        self.store.set_chat_prefs("p", mode="auto", effort="high")
        self.store.set_codex_prefs("p", "codex", "plan", "xhigh")
        pp = self.store.data["projects"]["p"]
        self.assertEqual(sw.codex_prefs({"agent": "codex-server"}, pp), ("default", "low"))
        self.assertEqual(sw.codex_prefs({"agent": "codex"}, pp), ("plan", "xhigh"))
        self.assertEqual((pp["chatMode"], pp["chatEffort"]), ("auto", "high"))

    def test_pending_pc_confirmation_on_auto(self):
        tab = sw.ChatSession("test", {"agent": "codex-server", "title": "Codex", "spec": {"kind": "chat"}})
        tab._write = Mock()
        def ask(key, tool):
            tab._handle_event({"type": "control_request", "request_id": key, "request": {
                "subtype": "can_use_tool", "tool_name": "Local computer",
                "input": {"description": f'Allow the simab_pc MCP server to run tool "{tool}"?'}}})
        ask("one", "Run")
        ask("other", "Unknown")
        self.assertEqual(set(tab.pending), {"one", "other"})
        tab.handle({"t": "mode", "mode": "auto"})
        self.assertEqual(set(tab.pending), {"other"})
        ask("two", "Write")
        self.assertEqual(set(tab.pending), {"other"})
        self.assertEqual(tab.events[-1]["type"], "_perm_done")
        self.assertTrue(tab.events[-1]["allow"])

    def test_auto_mcp_policy(self):
        b = self.b
        b.ready.set()
        b.finished = threading.Event()
        b.call = Mock(return_value={"turn": {"id": "t1"}})
        for mounted in (True, False):
            b.mode, b.mounted = "auto", mounted
            b.finished.set()
            b.queued["first"] = [{"type": "text", "text": "hello"}]
            b.call.side_effect = lambda *a, **kw: b.finished.set() or {"turn": {"id": "t1"}}
            b.prompts.get = Mock(side_effect=["first", StopIteration])
            with self.assertRaises(StopIteration):
                b._prompt_loop()
            args = b.call.call_args.args[1]
            self.assertEqual(args["approvalPolicy"], "on-request")
            self.assertEqual(args["sandboxPolicy"]["type"], "workspaceWrite")

    def test_plan_and_image(self):
        b = self.b
        b.mode = "plan"
        b.ready.set()
        b.finished = threading.Event()
        b.finished.set()
        b.queued["first"] = [{"type": "image", "source": {"media_type": "image/png", "data": "AA=="}}]
        b.prompts.get = Mock(side_effect=["first", StopIteration])
        def start(method, args, timeout):
            self.assertEqual(method, "turn/start")
            b.finished.set()
            return {"turn": {"id": "t1"}}
        b.call = Mock(side_effect=start)
        with self.assertRaises(StopIteration):
            b._prompt_loop()
        args = b.call.call_args.args[1]
        self.assertEqual(args["sandboxPolicy"]["type"], "readOnly")
        self.assertEqual(args["approvalPolicy"], "never")
        self.assertEqual(args["input"][-1]["url"], "data:image/png;base64,AA==")

    def test_default_and_explicit_provider(self):
        app = Mock(store=self.store, web=False, sessions={})
        app.pc.cfg.return_value = {"id": "test-pc"}
        app.projects.return_value = [{"name": "p", "local": self.cwd, "localExists": True}]
        app.agents_list.return_value = {"agents": sw.AGENT_PRESETS}
        spec = {"kind": "chat", "project": "p"}
        sw.App._create_session(app, spec, ready=True)
        local = sw.build_agent_chat(app._agent_chat.call_args.args[1], app)
        self.assertEqual(local["cwd"], self.cwd)
        self.assertEqual((local["model"], local["effort"]), ("gpt-6.3-astra", "low"))
        override = sw.build_agent_chat(dict(spec, agent="codex", model="gpt-test", effort="high"), app)
        self.assertEqual((override["model"], override["effort"]), ("gpt-test", "high"))
        self.assertEqual(local["make_argv"]("default", "", "")[-2:], ["codex", "app-server"])
        app.agents_list.return_value = {"agents": [{"id": "codex", "name": "Codex", "defaultModel": "gpt-custom"}]}
        self.assertEqual(sw.build_agent_chat(dict(spec, agent="codex"), app)["model"], "gpt-custom")
        with patch.object(sw, "build_chat", side_effect=RuntimeError("Claude selected")) as build:
            for body in [dict(spec, resume="old"), dict(spec, provider="claude")]:
                with self.assertRaisesRegex(RuntimeError, "Claude selected"):
                    sw.App._create_session(app, body, ready=True)
                self.assertNotIn("agent", build.call_args.args[0])
        self.store.update_settings({"chatProvider": "claude"})
        self.assertEqual(self.store.settings["chatProvider"], "claude")

    @unittest.skipIf(os.name == "nt", "fixture uses a Unix executable")
    def test_stdio_adapter(self):
        import json
        import subprocess
        exe = Path(self.cwd, "codex")
        exe.write_text("#!" + sys.executable + "\n" + r'''
import json, sys
assert sys.argv[1:] == ["-c", "features.default_mode_request_user_input=true", "app-server"]
def emit(**obj):
    print(json.dumps(obj), flush=True)
for line in sys.stdin:
    msg = json.loads(line)
    method = msg.get("method")
    if method == "initialized":
        continue
    if method == "thread/start":
        assert "request_user_input" in msg["params"]["developerInstructions"]
    results = {"initialize": {}, "account/read": {"account": {"type": "chatgpt"}},
               "model/list": {"data": [{"model": "gpt-test"}]},
               "skills/list": {"data": [{"skills": [{"name": "audit", "path": "/tools/audit/SKILL.md"}]}]},
               "thread/start": {"thread": {"id": "test-thread"}, "model": "gpt-test"},
               "thread/compact/start": {}, "review/start": {"turn": {"id": "review"}},
               "turn/start": {"turn": {"id": "turn1"}}}
    emit(id=msg["id"], result=results[method])
    if method in ("turn/start", "thread/compact/start", "review/start"):
        if method == "review/start":
            assert msg["params"]["target"] == {"type": "uncommittedChanges"}
        emit(method="item/agentMessage/delta", params={"threadId": "test-thread", "delta": "answer" if method == "turn/start" else method})
        emit(method="turn/completed", params={"threadId": "test-thread", "turn": {"status": "completed"}})
''')
        exe.chmod(0o700)
        argv = sw.agent_argv({"cmd": [str(exe), "app-server"], "name": "Codex"}, self.cwd)
        with subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as proc:
            timer = threading.Timer(10, proc.kill)
            timer.start()
            try:
                def send(obj):
                    proc.stdin.write(json.dumps(obj) + "\n")
                    proc.stdin.flush()
                send({"type": "control_request", "request_id": "init", "request": {"subtype": "initialize"}})
                self.assertEqual(json.loads(proc.stdout.readline())["response"]["subtype"], "success")
                init = json.loads(proc.stdout.readline())
                self.assertEqual(init["session_id"], "test-thread")
                self.assertEqual(init["slash_commands"], ["audit"])
                send({"type": "user", "message": {"content": "hello"}})
                events = []
                for line in proc.stdout:
                    events.append(json.loads(line))
                    if events[-1]["type"] == "result":
                        break
                self.assertEqual(events[-1]["result"], "answer")
                self.assertIn("stream_event", [e["type"] for e in events])
                for cmd, expected in [("/review", "review/start"), ("/compact", "thread/compact/start")]:
                    send({"type": "user", "message": {"content": cmd}})
                    result = next(e for e in map(json.loads, proc.stdout) if e["type"] == "result")
                    self.assertEqual(result["result"], expected)
            finally:
                timer.cancel()
                proc.terminate()

    def test_connect_pc_resumes_same_thread_with_mounted_tools(self):
        app = Mock(web=False, store=self.store, conf=sw.ServerConf("u", "host"))
        app.pc.cfg.return_value = {"id": "mine"}
        p = dict(name="pc", localOnly="mine", localExists=True, remote="~/.simab-mnt/pc")
        app.projects.return_value = [p]
        sid = "12345678-1234-1234-1234-123456789abc"
        chat = sw.ChatSession("c", sw.build_chat(dict(agent="codex-server", resume=sid), app.conf, self.store, []))
        old = chat.relay_key
        chat.start = Mock()
        chat._stop_remote = Mock()
        def connect():
            return sw.App.connect_codex_pc(app, chat, "pc")
        app.pc.ensure_mount.return_value = "offline"
        with self.assertRaises(sw.ApiError):
            connect()
        app.pc.ensure_mount.return_value = ""
        for key, value in [("localOnly", "other"), ("remote", "/srv/p"), ("endpoint", {"host": "other"})]:
            with patch.dict(p, {key: value}), self.assertRaises(sw.ApiError):
                connect()
        chat.busy = True
        with self.assertRaises(sw.ApiError):
            connect()
        chat._stop_remote.assert_not_called()
        chat.busy = False
        info = connect()
        self.assertEqual(info["spec"]["project"], "pc")
        self.assertEqual(chat.session_id, sid)
        self.assertNotEqual(old, chat.relay_key)
        chat.start.assert_called_once()
        cmd = chat.built["make_argv"](chat.mode, chat.model, chat.session_id,
                                     relay=("start", chat.relay_key, 0))[-1]
        self.assertIn("--mount yes", cmd)
        self.assertIn("--resume " + sid, cmd)

    def test_connect_pc_synced_codex(self):
        me = "123456789abc"
        app = Mock(web=False, store=self.store, conf=sw.ServerConf("u", "host"))
        app.pc.cfg.return_value = {"id": me, "on": True}
        p = dict(name="p", localExists=True, source="mutagen", remote="/srv/p")
        app.projects.return_value = [p]
        sid = "12345678-1234-1234-1234-123456789abc"
        spec = dict(agent="codex-server", project="p", resume=sid)
        chat = sw.ChatSession("c", sw.build_chat(spec, app.conf, self.store, [p]))
        chat.start, chat._stop_remote = Mock(), Mock()
        app.pc.state = "off"
        with self.assertRaises(sw.ApiError):
            sw.App.connect_codex_pc(app, chat, "p")
        chat._stop_remote.assert_not_called()
        app.pc.state = "connected"
        info = sw.App.connect_codex_pc(app, chat, "p")
        self.assertEqual(info["spec"]["syncPC"], me)
        app.pc.ensure_mount.assert_not_called()
        restored = sw.build_chat(info["spec"], app.conf, self.store, [p], prefer=me)
        cmd = restored["make_argv"](chat.mode, chat.model, chat.session_id, relay=("start", chat.relay_key, 0))[-1]
        self.assertIn("--syncpc " + me, cmd)
        self.assertIn("--resume " + sid, cmd)
        self.assertNotIn("mountpoint -q", cmd)
        self.assertIn('"--sync","' + me + '"', bridge.mounted_codex_options(chat.relay_key, me)[-1])
        with self.assertRaises(sw.ApiError):
            sw.build_chat(info["spec"], app.conf, self.store, [p], prefer="deadbeef0000")

    def test_server_uses_codex_without_claude_args(self):
        b = sw.build_chat({"agent": "codex-server", "project": "p"}, sw.ServerConf("u", "host", "22", ""),
                          self.store, [{"name": "p", "remote": "/srv/p"}])
        self.assertEqual(b["spec"]["agent"], "codex-server")
        self.assertEqual((b["model"], b["effort"]), ("gpt-6.3-astra", "low"))
        self.store.update_settings({"codexModel": "gpt-test", "chatEffort": "high"})
        for resume, expected in [("", ("gpt-6.3-astra", "low")), ("12345678-1234-1234-1234-123456789abc", ("gpt-test", "low"))]:
            chat = sw.build_chat({"agent": "codex-server", "resume": resume},
                                 sw.ServerConf("u", "host", "22", ""), self.store, [])
            self.assertEqual((chat["model"], chat["effort"]), expected)
        cmd = b["make_argv"]("default", "gpt-test", "", "high", relay=("start", b["relay"], 0))[-1]
        self.assertIn("codex app-server", cmd)
        self.assertIn("gpt-test", cmd)
        self.assertNotIn("--output-format", cmd)
        self.assertLess(len(os.fsencode(cmd)), 120000)
