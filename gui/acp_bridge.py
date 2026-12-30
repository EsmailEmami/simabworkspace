"""Other AI agents in the chat panel: opencode, Gemini CLI, Codex, Qwen Code, any ACP agent.

Stdlib only. Codex also runs through the server relay.
    python3 acp_bridge.py [--cwd DIR] [--resume ID] [--model M] [--mode MODE] [--name NAME] -- CMD...
    python3 acp_bridge.py --probe [--cwd DIR] -- CMD...      → one JSON line: works? models, modes, sign-in

The chat panel speaks Claude Code's stream-json (stdin / stdout, one JSON per line); the agent speaks the
Agent Client Protocol or Codex app-server v2 (JSON-RPC over stdio). This file translates both ways, so the
panel shows the agent like Claude: live text, thinking, tool cards, permission questions, the result line.
"""
import json
import os
import queue
import re
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
import uuid

ACP_VERSION = 1
SIGN_IN = "-32000"


def json_line(obj):
    # JSON escapes can carry lone surrogates, which Codex cannot read as UTF-8.
    return re.sub(r"[\ud800-\udfff]", "\ufffd", json.dumps(obj, ensure_ascii=False)) + "\n"


def out(obj):
    """One event to the chat panel."""
    data = json_line(obj)
    with OUT_LOCK:
        sys.stdout.write(data)
        sys.stdout.flush()


OUT_LOCK = threading.Lock()


def resolve(cmd):
    """opencode → its full path (on Windows opencode.cmd); unknown → as is (Popen says why)."""
    exe = shutil.which(cmd[0]) or cmd[0]
    if os.name == "nt" and exe.lower().endswith((".cmd", ".bat")):
        return ["cmd.exe", "/c", exe] + cmd[1:]
    return [exe] + cmd[1:]


def text_of(content):
    """ACP content (one block or a list of tool call contents) → plain text."""
    if isinstance(content, dict):
        if content.get("type") == "text":
            return content.get("text") or ""
        if content.get("type") == "content":
            return text_of(content.get("content"))
        if content.get("type") == "diff":
            return diff_text(content)
        if content.get("type") == "resource":
            return ((content.get("resource") or {}).get("text")) or ""
        if content.get("type") == "resource_link":
            return content.get("uri") or ""
        return ""
    if isinstance(content, list):
        return "\n".join(t for t in (text_of(c) for c in content) if t)
    return content if isinstance(content, str) else ""


def diff_text(d):
    old = (d.get("oldText") or "").splitlines()
    new = (d.get("newText") or "").splitlines()
    import difflib
    return "\n".join(difflib.unified_diff(old, new, d.get("path") or "", d.get("path") or "", lineterm="", n=2))


def claude_tool(t):
    """An ACP tool call → (Claude tool name, input) so the panel draws its usual card."""
    kind = t.get("kind") or "other"
    raw = t.get("rawInput") if isinstance(t.get("rawInput"), dict) else {}
    title = t.get("title") or kind
    locs = [x.get("path") for x in t.get("locations") or [] if isinstance(x, dict) and x.get("path")]
    path = raw.get("filePath") or raw.get("file_path") or raw.get("path") or (locs[0] if locs else "")
    diffs = [c for c in t.get("content") or [] if isinstance(c, dict) and c.get("type") == "diff"]
    if kind == "pc":
        return title, raw
    if kind == "execute":
        return "Bash", {"command": raw.get("command") or raw.get("cmd") or title, "description": raw.get("description") or ""}
    if kind == "edit":
        if raw.get("changes"):
            return "Edit", {"file_path": path, "changes": raw["changes"]}
        if diffs:
            d = diffs[0]
            if d.get("oldText") in (None, ""):
                return "Write", {"file_path": d.get("path") or path, "content": d.get("newText") or ""}
            return "Edit", {"file_path": d.get("path") or path, "old_string": d.get("oldText") or "", "new_string": d.get("newText") or ""}
        if "content" in raw and "oldString" not in raw:
            return "Write", {"file_path": path, "content": raw.get("content") or ""}
        return "Edit", {"file_path": path, "old_string": raw.get("oldString") or raw.get("old_string") or "",
                        "new_string": raw.get("newString") or raw.get("new_string") or ""}
    if kind == "read":
        return "Read", {"file_path": path or title}
    if kind == "search":
        return "Grep", {"pattern": raw.get("pattern") or raw.get("query") or title, "path": raw.get("path") or ""}
    if kind == "fetch":
        return "WebFetch", {"url": raw.get("url") or title}
    if kind == "think":
        return "Think", {"description": title}
    return title[:60], dict(raw, description=title)


class Bridge:
    def __init__(self, cmd, cwd, name="agent", resume="", model="", mode="default"):
        self.cmd, self.cwd, self.name = cmd, cwd, name
        self.resume, self.want_model, self.mode = resume, model, mode
        self.proc = None
        self.next_id = 0
        self.waiting = {}          # our request id -> [Event, result, error]
        self.wlock = threading.Lock()
        self.sid = ""
        self.ready = threading.Event()
        self.ready_error = ""
        self.init = {}              # the agent's initialize answer
        self.models, self.model, self.model_opt = [], "", ""
        self.modes, self.agent_mode = [], ""
        self.commands = []
        self.prompts = queue.Queue()
        self.asks = {}              # our request id (to the panel) -> (agent's JSON-RPC id, options)
        # the turn now being shown
        self.msg_id, self.block, self.block_type, self.block_text = "", -1, "", ""
        self.turn_text = []
        self.tools = {}             # toolCallId -> {"t": merged call, "shown": bool, "done": bool}
        self.loading = False        # session/load replays the old conversation

    # the agent --------------------------------------------------------------
    def start(self):
        self.proc = subprocess.Popen(resolve(self.cmd), cwd=self.cwd or None, stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=sys.stderr, env=dict(os.environ))
        threading.Thread(target=self._read_agent, daemon=True).start()

    def send(self, obj):
        data = json_line(obj).encode("utf-8")
        with self.wlock:
            try:
                self.proc.stdin.write(data)
                self.proc.stdin.flush()
                return True
            except (OSError, ValueError):
                return False

    def call(self, method, params, timeout=None):
        with self.wlock:
            self.next_id += 1
            rid = self.next_id
        w = [threading.Event(), None, None]
        self.waiting[rid] = w
        if not self.send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params}):
            raise RuntimeError(self.name + " is not running")
        if not w[0].wait(timeout):
            self.waiting.pop(rid, None)
            raise RuntimeError(f"{self.name} did not answer {method}")
        if w[2] is not None:
            e = w[2]
            raise AgentError(e.get("code"), str(e.get("message") or e), e.get("data"))
        return w[1] if isinstance(w[1], dict) else {}

    def notify(self, method, params):
        self.send({"jsonrpc": "2.0", "method": method, "params": params})

    def _read_agent(self):
        for line in self.proc.stdout:
            try:
                m = json.loads(line.decode("utf-8", "replace"))
            except ValueError:
                continue
            if not isinstance(m, dict):
                continue
            if "method" in m and "id" in m:
                self._agent_request(m)
            elif "method" in m:
                try:
                    self.event(m["method"], m.get("params") or {})
                except Exception as e:      # one odd update must not end the chat
                    sys.stderr.write(f"acp_bridge: update: {e!r}\n")
            elif "id" in m:
                w = self.waiting.pop(m["id"], None)
                if w:
                    w[1], w[2] = m.get("result"), m.get("error")
                    w[0].set()
        for w in list(self.waiting.values()):
            w[2] = {"message": self.name + " stopped"}
            w[0].set()
        code = self.proc.wait()
        os._exit(code if code else 0)

    def _agent_request(self, m):
        p = m.get("params") or {}
        if m["method"] == "session/request_permission":
            self.ask(m["id"], p)
            return
        self.send({"jsonrpc": "2.0", "id": m["id"], "error": {"code": -32601, "message": "not supported by this client"}})

    # setup ------------------------------------------------------------------
    def setup(self):
        try:
            self.init = self.call("initialize", {"protocolVersion": ACP_VERSION, "clientInfo": {"name": "simabworkspace", "version": "1"},
                                                 "clientCapabilities": {"fs": {"readTextFile": False, "writeTextFile": False}, "terminal": False}},
                                  timeout=60)
            caps = self.init.get("agentCapabilities") or {}
            p = {"cwd": self.cwd or os.getcwd(), "mcpServers": []}
            r = None
            if self.resume and caps.get("loadSession"):
                self.loading = True
                try:
                    r = self.call("session/load", dict(p, sessionId=self.resume), timeout=120)
                    self.sid = self.resume
                except AgentError as e:
                    sys.stderr.write(f"acp_bridge: could not continue {self.resume}: {e}\n")
                    r = None
                finally:
                    self.finish_tools()
                    self.close_block()
                    self.loading = False
            if r is None:
                r = self.call("session/new", p, timeout=120)
                self.sid = r.get("sessionId") or ""
            self._session_info(r)
            if self.want_model and self.want_model != self.model:
                self.set_model(self.want_model)
            self.set_mode(self.mode)
        except AgentError as e:
            self.ready_error = sign_in_hint(self, e)
        except RuntimeError as e:
            self.ready_error = str(e)
        self.ready.set()

    def _session_info(self, r):
        ms = r.get("models") if isinstance(r.get("models"), dict) else {}
        self.models = [{"value": x.get("modelId"), "displayName": x.get("name") or x.get("modelId"),
                        "description": x.get("description") or ""} for x in ms.get("availableModels") or [] if x.get("modelId")]
        self.model = ms.get("currentModelId") or ""
        for o in r.get("configOptions") or []:          # newer agents: models / modes as config options
            if not isinstance(o, dict) or (o.get("category") or o.get("id")) != "model":
                continue
            self.model_opt = o.get("id") or "model"
            opts = []
            for x in o.get("options") or []:
                opts += x.get("options") if isinstance(x.get("options"), list) else [x]      # grouped or flat
            self.models = [{"value": x.get("value"), "displayName": x.get("name") or x.get("value"),
                            "description": x.get("description") or ""} for x in opts if x.get("value")]
            self.model = o.get("currentValue") or self.model
        md = r.get("modes") if isinstance(r.get("modes"), dict) else {}
        self.modes = [x for x in md.get("availableModes") or [] if isinstance(x, dict) and x.get("id")]
        self.agent_mode = md.get("currentModeId") or ""

    def set_model(self, model):
        if not self.sid or not model:
            return
        try:
            if self.model_opt:
                self.call("session/set_config_option", {"sessionId": self.sid, "configId": self.model_opt, "value": model}, timeout=30)
            else:
                self.call("session/set_model", {"sessionId": self.sid, "modelId": model}, timeout=30)
            self.model = model
        except (AgentError, RuntimeError) as e:
            out({"type": "_bridge_note", "text": f"model {model}: {e}"})

    def set_mode(self, mode):
        """Our modes → the agent's: plan → its plan mode (if any), the rest → its normal (first other) mode.
        acceptEdits / auto are also answered here (see ask)."""
        self.mode = mode
        if not self.sid or not self.modes:
            return
        ids = [x["id"] for x in self.modes]
        want = next((i for i in ids if i.lower() == "plan"), "") if mode == "plan" else ""
        want = want or next((i for i in ids if i.lower() != "plan"), ids[0])
        if want != self.agent_mode:
            try:
                self.call("session/set_mode", {"sessionId": self.sid, "modeId": want}, timeout=30)
                self.agent_mode = want
            except (AgentError, RuntimeError):
                pass

    def init_answer(self):
        info = self.init.get("agentInfo") or {}
        return {"commands": self.commands, "models": self.models, "agent": {"name": self.name, "title": info.get("title") or info.get("name") or self.name,
                                                                             "version": info.get("version") or ""},
                "modes": [x["id"] for x in self.modes], "account": {}, "output_style": "default"}

    # the panel → the agent ----------------------------------------------------
    def panel_loop(self):
        threading.Thread(target=self._prompt_loop, daemon=True).start()
        for line in sys.stdin.buffer:
            try:
                m = json.loads(line)
            except ValueError:
                continue
            if isinstance(m, dict):
                try:
                    self.from_panel(m)
                except Exception as e:
                    sys.stderr.write(f"acp_bridge: {e!r}\n")
        try:
            self.proc.stdin.close()
        except OSError:
            pass
        time.sleep(1)
        self.proc.terminate()

    def reply(self, rid, resp=None, error=""):
        if error:
            out({"type": "control_response", "response": {"subtype": "error", "request_id": rid, "error": error}})
        else:
            out({"type": "control_response", "response": {"subtype": "success", "request_id": rid, "response": resp or {}}})

    def from_panel(self, m):
        t = m.get("type")
        if t == "control_request":
            rid, req = m.get("request_id"), m.get("request") or {}
            st = req.get("subtype")
            if st == "initialize":
                def later():
                    self.ready.wait()
                    if self.ready_error:
                        if getattr(self, "setup_issue", ""):
                            out({"type": "_codex_setup", "request_id": rid, "issue": self.setup_issue, "text": self.ready_error})
                        else:
                            self.reply(rid, error=self.ready_error)
                        return
                    self.reply(rid, self.init_answer())
                    out({"type": "system", "subtype": "init", "session_id": self.sid, "model": self.model,
                         "permissionMode": self.mode, "cwd": self.cwd, "tools": [], "slash_commands": [c["name"] for c in self.commands],
                         "agent": self.name})
                threading.Thread(target=later, daemon=True).start()
            elif st == "set_permission_mode":
                self.ready.wait()
                self.set_mode(req.get("mode") or "default")
                self.reply(rid)
            elif st == "set_model":
                self.ready.wait()
                self.set_model(req.get("model") or "")
                self.reply(rid)
            elif st == "interrupt":
                if self.sid:
                    self.notify("session/cancel", {"sessionId": self.sid})
                for k in list(self.asks):                 # questions left open: the agent waits on them
                    self.answer_ask(k, None)
                self.reply(rid)
            elif st == "generate_session_title":
                title = " ".join(str(req.get("description") or "").split())[:60]
                self.reply(rid, {"title": title} if title else {})
            else:                                          # effort, rename, …: nothing to do for an ACP agent
                self.reply(rid)
        elif t == "control_response":
            resp = m.get("response") or {}
            self.answer_ask(resp.get("request_id"), resp.get("response") or {})
        elif t == "user":
            content = (m.get("message") or {}).get("content")
            if isinstance(content, str):
                content = [{"type": "text", "text": content}]
            out({"type": "user", "message": {"role": "user", "content": content}, "session_id": self.sid, "isReplay": True})
            self.prompts.put(content or [])

    def _prompt_loop(self):
        while True:
            content = self.prompts.get()
            self.ready.wait()
            started = time.time()
            if self.ready_error:
                self.result(started, "error", self.ready_error)
                continue
            blocks = []
            for b in content:
                if not isinstance(b, dict):
                    continue
                if b.get("type") == "text":
                    blocks.append({"type": "text", "text": b.get("text") or ""})
                elif b.get("type") == "image" and (b.get("source") or {}).get("type") == "base64":
                    s = b["source"]
                    blocks.append({"type": "image", "mimeType": s.get("media_type") or "image/png", "data": s.get("data") or ""})
            self.turn_text = []
            try:
                r = self.call("session/prompt", {"sessionId": self.sid, "prompt": blocks})
                stop = r.get("stopReason") or "end_turn"
                self.finish_tools()
                self.close_block()
                if stop == "end_turn":
                    self.result(started, "success", "".join(self.turn_text))
                elif stop == "cancelled":
                    self.result(started, "error_during_execution", "Stopped.")
                else:
                    self.result(started, "error_during_execution", f"{self.name} stopped: {stop}")
            except (AgentError, RuntimeError) as e:
                self.finish_tools()
                self.close_block()
                self.result(started, "error_during_execution", sign_in_hint(self, e) if isinstance(e, AgentError) else str(e))

    def result(self, started, subtype, text):
        extra = {}
        if getattr(self, "_spent", None):
            extra["codex_usage"], self._spent = self._spent, None
        out({**extra, "type": "result", "subtype": subtype, "is_error": subtype != "success", "result": text,
             "duration_ms": int((time.time() - started) * 1000), "num_turns": 1, "session_id": self.sid})

    # permission questions -------------------------------------------------------
    def ask(self, jid, p):
        call = p.get("toolCall") or {}
        tid = call.get("toolCallId") or ""
        x = self.tools.get(tid)
        if x:
            x["t"].update({k: v for k, v in call.items() if v not in (None, "", [], {})})
            call = x["t"]
        opts = [o for o in p.get("options") or [] if isinstance(o, dict) and o.get("optionId")]
        kind = call.get("kind") or ""
        auto = self.mode == "auto" or (self.mode == "acceptEdits" and kind == "edit")
        if auto:
            o = pick(opts, ("allow_once", "allow_always"))
            if o:
                self.send({"jsonrpc": "2.0", "id": jid, "result": {"outcome": {"outcome": "selected", "optionId": o["optionId"]}}})
                return
        if x and not x["shown"]:
            self.show_tool(tid)
        name, inp = claude_tool(call)
        rid = "acp-" + uuid.uuid4().hex[:12]
        self.asks[rid] = (jid, opts)
        req = {"subtype": "can_use_tool", "tool_name": name, "input": inp, "tool_use_id": tid}
        if pick(opts, ("allow_always",)):
            req["permission_suggestions"] = [{"type": "acp", "kind": "allow_always"}]
        out({"type": "control_request", "request_id": rid, "request": req})

    def answer_ask(self, rid, resp):
        a = self.asks.pop(rid, None) if isinstance(rid, str) else None
        if not a:
            return
        jid, opts = a
        if resp is None:
            self.send({"jsonrpc": "2.0", "id": jid, "result": {"outcome": {"outcome": "cancelled"}}})
            out({"type": "control_cancel_request", "request_id": rid})
            return
        if resp.get("behavior") == "allow":
            o = pick(opts, ("allow_always", "allow_once") if resp.get("updatedPermissions") else ("allow_once", "allow_always"))
        else:
            o = pick(opts, ("reject_once", "reject_always"))
        if o:
            self.send({"jsonrpc": "2.0", "id": jid, "result": {"outcome": {"outcome": "selected", "optionId": o["optionId"]}}})
        else:
            self.send({"jsonrpc": "2.0", "id": jid, "result": {"outcome": {"outcome": "cancelled"}}})

    # the agent → the panel ------------------------------------------------------
    def new_message(self):
        self.msg_id = "msg_acp_" + uuid.uuid4().hex[:16]
        self.block = -1
        out({"type": "stream_event", "event": {"type": "message_start", "message": {"id": self.msg_id, "role": "assistant"}},
             "session_id": self.sid})

    def close_block(self):
        """The text / thinking typed so far becomes a finished assistant message."""
        if not self.block_type:
            return
        kind, text = self.block_type, self.block_text
        self.block_type, self.block_text = "", ""
        if kind == "user":
            out({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]}, "session_id": self.sid})
            return
        if not self.loading:
            out({"type": "stream_event", "event": {"type": "content_block_stop", "index": self.block}, "session_id": self.sid})
        b = {"type": "text", "text": text} if kind == "text" else {"type": "thinking", "thinking": text}
        out({"type": "assistant", "message": {"id": self.msg_id, "role": "assistant", "model": self.model, "content": [b]},
             "session_id": self.sid, "parent_tool_use_id": None})

    def chunk(self, kind, text):
        if self.block_type != kind:
            self.close_block()
            self.block_type = kind
            if kind == "user":
                self.block_text += text
                return
            if self.loading:
                self.msg_id = "msg_acp_" + uuid.uuid4().hex[:16]
            else:
                self.new_message()
            self.block += 1
            if not self.loading:
                out({"type": "stream_event", "event": {"type": "content_block_start", "index": self.block,
                                                       "content_block": {"type": kind, kind: ""}}, "session_id": self.sid})
        self.block_text += text
        if kind == "text" and not self.loading:
            self.turn_text.append(text)
        if not self.loading:
            d = {"type": "text_delta", "text": text} if kind == "text" else {"type": "thinking_delta", "thinking": text}
            out({"type": "stream_event", "event": {"type": "content_block_delta", "index": self.block, "delta": d}, "session_id": self.sid})

    def show_tool(self, tid):
        x = self.tools[tid]
        x["shown"] = True
        self.close_block()
        name, inp = claude_tool(x["t"])
        out({"type": "assistant", "message": {"id": "msg_acp_" + uuid.uuid4().hex[:16], "role": "assistant", "model": self.model,
                                              "content": [{"type": "tool_use", "id": tid, "name": name, "input": inp}]},
             "session_id": self.sid, "parent_tool_use_id": None})

    def tool_done(self, tid):
        x = self.tools[tid]
        if not x["shown"]:
            self.show_tool(tid)
        x["done"] = True
        t = x["t"]
        txt = text_of(t.get("content") or [])
        if not txt and t.get("rawOutput") is not None:
            ro = t["rawOutput"]
            txt = ro.get("output") if isinstance(ro, dict) and isinstance(ro.get("output"), str) else \
                ro if isinstance(ro, str) else json.dumps(ro, ensure_ascii=False)[:20000]
        out({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid,
                                                                       "content": txt or "", "is_error": t.get("status") in ("failed", "declined", "denied")}]},
             "session_id": self.sid, "parent_tool_use_id": None})

    def finish_tools(self):
        for tid, x in list(self.tools.items()):
            if not x["done"]:
                x["t"].setdefault("status", "completed")
                self.tool_done(tid)
        self.tools.clear()

    def event(self, method, params):
        if method == "session/update":
            self.on_update(params.get("update") or {})

    def on_update(self, u):
        kind = u.get("sessionUpdate")
        if kind == "session_info_update" and u.get("title"):
            out({"type": "system", "subtype": "session_title_changed", "title": u["title"]})
        elif kind == "agent_message_chunk":
            self.flush_tools()
            self.chunk("text", text_of(u.get("content")))
        elif kind == "agent_thought_chunk":
            self.flush_tools()
            self.chunk("thinking", text_of(u.get("content")))
        elif kind == "user_message_chunk":          # an old conversation (session/load)
            if self.loading:
                self.flush_tools()
                self.chunk("user", text_of(u.get("content")))
        elif kind == "tool_call":
            tid = u.get("toolCallId") or uuid.uuid4().hex
            self.tools[tid] = {"t": dict(u), "shown": False, "done": False}
            if u.get("status") in ("in_progress", "completed", "failed") or self.loading:
                self.show_tool(tid)
            if u.get("status") in ("completed", "failed"):
                self.tool_done(tid)
        elif kind == "tool_call_update":
            tid = u.get("toolCallId") or ""
            x = self.tools.get(tid)
            if not x:
                x = self.tools[tid] = {"t": {"toolCallId": tid}, "shown": False, "done": False}
            x["t"].update({k: v for k, v in u.items() if k != "sessionUpdate" and v is not None})
            st = x["t"].get("status")
            if st in ("in_progress", "completed", "failed") and not x["shown"]:
                self.show_tool(tid)
            if st in ("completed", "failed") and not x["done"]:
                self.tool_done(tid)
        elif kind == "plan":
            self.close_block()
            todos = [{"content": e.get("content") or "", "activeForm": e.get("content") or "",
                      "status": {"in_progress": "in_progress", "completed": "completed"}.get(e.get("status"), "pending")}
                     for e in u.get("entries") or [] if isinstance(e, dict)]
            tid = "plan_" + uuid.uuid4().hex[:10]
            out({"type": "assistant", "message": {"id": "msg_acp_" + uuid.uuid4().hex[:16], "role": "assistant", "model": self.model,
                                                  "content": [{"type": "tool_use", "id": tid, "name": "TodoWrite", "input": {"todos": todos}}]},
                 "session_id": self.sid, "parent_tool_use_id": None})
            out({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": ""}]},
                 "session_id": self.sid, "parent_tool_use_id": None})
        elif kind == "available_commands_update":
            self.commands = [{"name": c.get("name"), "description": c.get("description") or ""}
                             for c in u.get("availableCommands") or [] if isinstance(c, dict) and c.get("name")]
        elif kind == "current_mode_update":
            self.agent_mode = u.get("currentModeId") or self.agent_mode

    def flush_tools(self):
        """Text after a tool call: a card not drawn yet is drawn now (its order stays right)."""
        for tid, x in list(self.tools.items()):
            if not x["shown"]:
                self.show_tool(tid)


class AgentError(Exception):
    def __init__(self, code, message, data=None):
        super().__init__(message)
        self.code, self.data = code, data


def pick(opts, kinds):
    for k in kinds:
        o = next((o for o in opts if o.get("kind") == k), None)
        if o:
            return o
    return None


def sign_in_hint(b, e):
    msg = str(e)
    if str(e.code) == SIGN_IN or "auth" in msg.lower():
        how = ", ".join(m.get("name") or m.get("id") or "" for m in b.init.get("authMethods") or [] if isinstance(m, dict))
        return (f"{b.name} needs you to sign in on this computer: open a terminal and run {b.cmd[0]} "
                f"(e.g. `{b.cmd[0]} auth login`){' — ' + how if how else ''}. ({msg})")
    return f"{b.name}: {msg}"


def probe(b):
    """--probe: does the agent start and open a session? Its models / modes, for Settings."""
    def stop_later():
        time.sleep(150)
        os._exit(3)
    threading.Thread(target=stop_later, daemon=True).start()
    try:
        b.start()
    except OSError as e:
        print(json.dumps({"ok": False, "error": f"{b.cmd[0]} could not start: {e}"}))
        return 2
    b.setup()
    info = b.init.get("agentInfo") or {}
    r = {"ok": not b.ready_error, "error": b.ready_error, "models": b.models, "model": b.model,
         "modes": [x["id"] for x in b.modes], "agent": info.get("title") or info.get("name") or "", "version": info.get("version") or ""}
    print(json.dumps(r, ensure_ascii=False))
    sys.stdout.flush()
    os._exit(0)


def parse(argv):
    if "--" not in argv:
        raise SystemExit("usage: acp_bridge.py [options] -- CMD...")
    i = argv.index("--")
    opts, cmd = argv[:i], argv[i + 1:]
    if not cmd:
        raise SystemExit("acp_bridge: no agent command")
    o = {"cwd": "", "resume": "", "model": "", "mode": "default", "name": cmd[0], "probe": False,
         "effort": "medium", "mount": "", "chat": "", "syncpc": ""}
    k = 0
    while k < len(opts):
        a = opts[k]
        if a == "--probe":
            o["probe"] = True
        elif a.startswith("--") and a[2:] in o and k + 1 < len(opts):
            o[a[2:]] = opts[k + 1]
            k += 1
        k += 1
    return o, cmd


# Standard API estimate per million tokens. Keep both standalone scripts in sync.
def codex_usd(model, inputs, cached, outputs):
    rates = {
        "gpt-5.2": (1.75, .175, 14), "gpt-5.2-codex": (1.75, .175, 14),
        "gpt-5.3-codex": (1.75, .175, 14), "gpt-5.4-mini": (.75, .075, 4.5),
        "gpt-5.4": (2.5, .25, 15), "gpt-5.5": (5, .5, 30),
        "gpt-6.3-astra": (8, .4, 40), "gpt-6.2-sol": (2, .1, 10),
        "gpt-6.1-terra": (1, .05, 5), "gpt-6-luna": (.1, .01, .5),
    }.get(model)
    if not rates:
        return None
    i, c, o = rates
    long = inputs > 272000 and (model.startswith("gpt-6") or model in ("gpt-5.4", "gpt-5.5"))
    return (((inputs - cached) * i + cached * c) * (2 if long else 1)
            + outputs * o * (1.5 if long else 1)) / 1e6


class CodexBridge(Bridge):
    """Codex app-server v2 over stdio. Keep the panel's usual message and permission protocol."""
    effort = "medium"
    turn = ""
    interrupted = False

    def setup(self):
        self.finished = threading.Event()
        try:
            self.call("initialize", {"clientInfo": {"name": "simabworkspace", "version": "1.0"},
                                     "capabilities": {"experimentalApi": True}}, 30)
            self.notify("initialized", {})
            acct = self.call("account/read", {}, 30)
            if not acct.get("account") and acct.get("requiresOpenaiAuth"):
                self.setup_issue = "login"
                raise RuntimeError("Run codex login in a terminal on this machine first.")
            page = self.call("model/list", {}, 30)
            models = list(page.get("data") or [])
            while page.get("nextCursor"):
                page = self.call("model/list", {"cursor": page["nextCursor"]}, 30)
                models.extend(page.get("data") or [])
            models = [m for m in models if m.get("model") and not m.get("hidden")]
            self.models = [{"value": m["model"], "displayName": m.get("displayName") or m["model"]}
                           for m in models]
            self.default_model = next((m["model"] for m in models if m.get("isDefault")), "")
            self.cwd = os.path.abspath(self.cwd)
            args = {"cwd": self.cwd, "approvalPolicy": "on-request", "sandbox": "read-only"}
            instructions = ("For every user choice, including confirmations, call request_user_input_async if available, otherwise request_user_input "
                            "with selectable options. Never list choices in chat when the tool is available. "
                            "Group related questions with distinct texts in the user's language and wait for answers. "
                            "If the tool is unavailable, end with a question mark followed by a bullet list of choices.")
            self.rules = [name for name in ("AGENTS.md", "AGENTS.override.md", "CLAUDE.md", "CLAUDE.local.md")
                          if os.path.isfile(os.path.join(self.cwd, name))]
            instructions += (" In Codex, interpret project rules requiring start_chat for independent work as "
                             "a request for delegation only when those conditions apply and delegation is authorized. In that case use the available native spawn_agent tool "
                             "with fork_turns='none' and a self-contained task including project rules and access constraints. "
                             "Track children with list_agents and wait_agent. Do not ask for extra confirmation solely "
                             "for this tool mapping. Respect user limits and required approvals. If native delegation "
                             "is unavailable, continue locally when permitted.")
            if self.rules:
                effective = [n for n in self.rules if n != "AGENTS.md" or "AGENTS.override.md" not in self.rules]
                instructions += (" Before working, review the project rules in " + ", ".join(effective) +
                                 ". Follow applicable project rules, including referenced memory instructions. "
                                 "Prefer the applicable Codex AGENTS instructions if project files disagree.")
            if getattr(self, "sync_pc", ""):
                instructions += (" This project is synced. Use simab_pc Run for commands and local file access "
                                 "on the selected computer. Check access again even if earlier turns lacked this tool. "
                                 "If disconnected, stop and tell the user. Never substitute server execution.")
            if getattr(self, "mounted", False):
                instructions += (" This project is Local only. The server mount can be read-only while PC tools can edit. "
                                 "Check access through simab_pc, never infer PC permissions from mount flags or old chat history. "
                                 "Use simab_pc Read, Grep, Glob, "
                                 "Edit and Write for project files. Use simab_pc Run for every command including "
                                 "git, builds and tests. If the computer disconnects stop and tell the user. "
                                 "Keep local project work on the PC. Never substitute a server checkout for it. "
                                 "Local only describes project storage. When the user explicitly requests SSH or remote work, "
                                 "use simab_pc Run to connect via SSH from the PC to the requested host and perform only "
                                 "the requested remote actions. Report actual connection errors.")
            if not self.resume:
                args["dynamicTools"] = [{
                    "name": "set_chat_title",
                    "description": "Name this new conversation once, before starting the first task.",
                    "inputSchema": {"type": "object", "properties": {"title": {"type": "string"}},
                                    "required": ["title"], "additionalProperties": False},
                }]
                instructions += (" On the first turn only, call set_chat_title with a short topic summary "
                                 "(3-7 words in the user's language). Ignore file mentions and setup "
                                 "instructions. Do not copy the opening text.")
            args["developerInstructions"] = instructions
            selected = self.available_model(self.want_model)
            if selected:
                args["model"] = selected
            if self.resume:
                args["threadId"] = self.resume
            res = self.call("thread/resume" if self.resume else "thread/start", args, 90)
            thread = res["thread"]
            self.sid, self.model = thread["id"], self.available_model(res["model"]) or res["model"]
            if thread.get("name"):
                self.needs_title = False
                out({"type": "system", "subtype": "session_title_changed", "title": thread["name"]})
            self.loading = True
            for turn in self.history_turns(res):
                for item in turn.get("items") or []:
                    self.item(item, True)
                if turn.get("error"):
                    self.error_notice(turn["error"], historical=True)
            self.loading = False
        except Exception as e:
            login_error = any(word in str(e).lower() for word in ("unauthorized", "401", "not logged in", "authentication required", "token expired"))
            self.setup_issue = "login" if login_error else getattr(self, "setup_issue", "connection")
            self.ready_error = "Codex: " + str(e)
            if self.resume and not login_error and "no rollout found" in str(e).lower():
                self.setup_issue = "missing"
            elif self.resume and not login_error:
                self.ready_error += " Check that this thread belongs to the selected machine."
        finally:
            self.ready.set()

    def history_turns(self, response):
        thread = response["thread"]
        inline = thread.get("turns") or []
        if not self.resume or (any(t.get("items") for t in inline)
                               and not response.get("turnsBackwardsCursor")
                               and not response.get("itemsBackwardsCursor")
                               and not any(t.get("itemsView") == "notLoaded" for t in inline)):
            return inline
        # Fetch from the beginning, replacing any inline tail to avoid duplicates.
        params = {"threadId": self.sid, "sortDirection": "asc", "itemsView": "full", "limit": 30}
        turns, seen = [], set()
        try:
            while True:
                page = self.call("thread/turns/list", dict(params), 90)
                turns.extend(page["data"])
                cursor = page.get("nextCursor")
                if not cursor:
                    return turns or inline
                if cursor in seen:
                    raise RuntimeError("Repeated history cursor")
                seen.add(cursor)
                params["cursor"] = cursor
        except (AgentError, RuntimeError, KeyError) as exc:
            if isinstance(exc, AgentError) and exc.code == -32601:
                try:
                    result = self.call("thread/read", {"threadId": self.sid, "includeTurns": True}, 90)
                    return result["thread"]["turns"] or inline
                except (AgentError, RuntimeError, KeyError) as fallback:
                    exc = fallback
            self.notice("History unavailable", str(exc), historical=True)
            return inline or turns

    def available_model(self, model):
        if model and self.models and not any(m["value"] == model for m in self.models):
            return self.default_model
        return model

    def set_model(self, model):
        self.model = self.available_model(model) or self.model

    def set_mode(self, mode):
        self.mode = mode

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.queue_lock = threading.Lock()
        self.queued = {}
        self.title_lock = threading.Lock()
        self.needs_title = not self.resume

    def command_result(self, command):
        if command == "/archive":
            self.call("thread/archive", {"threadId": self.sid}, timeout=30)
            return "Archived"
        if command == "/mcp":
            lines, cursor = [], None
            while True:
                page = self.call("mcpServerStatus/list", {"cursor": cursor, "limit": 100}, timeout=15)
                for entry in page.get("data") or []:
                    tools = entry.get("tools") or {}
                    lines.append(str(entry.get("name")) + ": " + (", ".join(sorted(tools)) or "No tools"))
                if not page.get("nextCursor") or cursor == page["nextCursor"]:
                    break
                cursor = page["nextCursor"]
            return "\n".join(lines) or "No MCP servers"
        if command == "/goal" or command.startswith("/goal "):
            objective = command[5:].strip()
            params = {"threadId": self.sid}
            if objective == "clear":
                self.call("thread/goal/clear", params, timeout=15)
                return "Goal cleared"
            method = "thread/goal/get"
            if objective:
                params.update(objective=objective, status="active")
                method = "thread/goal/set"
            goal = self.call(method, params, timeout=15).get("goal") or {}
            return goal.get("objective") or "No goal"
        if command == "/fork":
            fork = self.call("thread/fork", {"threadId": self.sid, "cwd": self.cwd}, timeout=90)
            out({"type": "_codex_fork", "id": fork["thread"]["id"]})
            return "Conversation forked"

    def inputs(self, content):
        inputs = []
        skills = getattr(self, "skill_paths", {})
        used = set()
        for block in content:
            if block["type"] == "text":
                text = block["text"]
                if text.startswith("/prompts:"):
                    name, _, args = text[1:].partition(" ")
                    path = self.prompt_files().get(name)
                    if not path or path.stat().st_size > 256000:
                        raise RuntimeError("Prompt missing or too large")
                    template = re.sub(r"\A---\n.*?\n---\n", "", path.read_text(encoding="utf-8"), flags=re.S)
                    text = template.replace("$ARGUMENTS", args) if "$ARGUMENTS" in template else template + "\n" + args
                inputs.append({"type": "text", "text": text})
                for name in re.findall(r"(?<!\S)\$([\w.:-]+)", text):
                    if name in skills and name not in used:
                        inputs.append({"type": "skill", "name": name, "path": skills[name]})
                        used.add(name)
            elif block["type"] == "image":
                src = block["source"]
                inputs.append({"type": "image", "url": "data:%s;base64,%s" % (src["media_type"], src["data"])})
        return inputs

    def prompt_files(self):
        base = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "prompts"
        try:
            return {"prompts:" + f.stem: f for f in base.glob("*.md")
                    if f.is_file() and not f.is_symlink() and re.fullmatch(r"[\w.-]+", f.stem)}
        except OSError:
            return {}

    def load_skills(self, refresh=False):
        params = {"cwds": [self.cwd]}
        if refresh:
            params["forceReload"] = True
        try:
            result = self.call("skills/list", params, timeout=6)
        except (AgentError, RuntimeError):
            return
        paths, commands = {}, []
        for group in result.get("data") or []:
            for skill in group.get("skills") or []:
                name, path = skill.get("name"), skill.get("path")
                if not name or not path or name in paths or skill.get("enabled") is False:
                    continue
                paths[name] = path
                commands.append({"name": name, "description": (skill.get("description") or "")[:240], "skill": True})
        commands.extend({"name": name, "description": "Custom prompt"} for name in sorted(self.prompt_files()))
        self.skill_paths, self.commands = paths, commands
        if refresh:
            out({"type": "_codex_skills", "commands": commands})

    def init_answer(self):
        if not hasattr(self, "skill_paths"):
            self.load_skills()
        return dict(super().init_answer(), projectRules=self.rules)

    def steer(self, key):
        # Serialize with dequeue. A successful steer consumes the queued turn.
        with self.queue_lock:
            if key not in self.queued:
                return
            turn = self.turn
            state = "queued"
            if turn and not self.interrupted and not self.finished.is_set():
                try:
                    self.call("turn/steer", {"threadId": self.sid, "expectedTurnId": turn,
                                            "input": self.inputs(self.queued[key])}, timeout=15)
                    state = "steered"
                except AgentError:
                    pass  # Rejected, e.g. turn already finished. Keep the ordinary queue.
                except RuntimeError:
                    state = "unknown"  # No acknowledgement. Never replay a possibly accepted action.
                if state != "queued":
                    del self.queued[key]
            out({"type": "_codex_queue", "key": key, "state": state})

    def from_panel(self, m):
        if m.get("type") == "_edit_queued":
            key, text = m["key"], m["text"]
            with self.queue_lock:
                for block in reversed(self.queued.get(key, [])):
                    if block.get("type") == "text" and not block["text"].startswith(("<system-reminder>", 'Attached file "')):
                        block["text"] = text
                        out({"type": "_codex_queue", "key": key, "state": "edited", "text": text})
                        break
            return
        if m.get("type") == "_drop_queued":
            key = m["key"]
            with self.queue_lock:
                if self.queued.pop(key, None) is not None:
                    out({"type": "_codex_queue", "key": key, "state": "removed"})
            return
        if m.get("type") == "_steer":
            self.steer(m["key"])
            return
        if m.get("type") == "user":
            content = m["message"]["content"]
            if isinstance(content, str):
                content = [{"type": "text", "text": content}]
            key = uuid.uuid4().hex
            with self.queue_lock:
                self.queued[key] = content
                out({"type": "user", "message": {"role": "user", "content": content},
                     "session_id": self.sid, "isReplay": True, "queueKey": key})
            if m.get("answer") and self.turn:
                self.steer(key)
            self.prompts.put(key)
            return
        req = m.get("request") or {}
        if m.get("type") == "control_request" and req.get("subtype") == "rename_session":
            try:
                with self.title_lock:
                    self.needs_title = False
                self.call("thread/name/set", {"threadId": self.sid, "name": req["title"]}, timeout=10)
                self.reply(m["request_id"], {})
            except (AgentError, RuntimeError) as exc:
                self.reply(m["request_id"], error=str(exc))
            return
        if m.get("type") == "control_request" and req.get("subtype") == "apply_flag_settings":
            self.effort = req["settings"]["effortLevel"]
        super().from_panel(m)

    def notify(self, method, params):
        if method != "session/cancel":
            return super().notify(method, params)
        self.interrupted = True
        if self.turn:
            self.send({"id": "cancel-" + self.turn, "method": "turn/interrupt",
                       "params": {"threadId": self.sid, "turnId": self.turn}})

    def _prompt_loop(self):
        while True:
            key = self.prompts.get()
            with self.queue_lock:
                content = self.queued.pop(key, None)
                if content is None:
                    continue
                out({"type": "_codex_queue", "key": key, "state": "started"})
            self.started = started = time.time()
            self.ready.wait()
            self.turn_diff = ""
            self.finished.clear()
            self.turn_text, self.turn, self.interrupted = [], "", False
            try:
                if self.ready_error:
                    raise RuntimeError(self.ready_error)
                inputs = self.inputs(content)
                command = content[0].get("text", "").strip() if len(content) == 1 else ""
                answer = self.command_result(command)
                if answer is not None:
                    self.result(started, "success", answer)
                    if command == "/archive":
                        out({"type": "_codex_archived", "id": self.sid})
                    self.finished.set()
                    continue
                plan = self.mode == "plan"
                if plan and command not in ("/compact", "/review"):
                    inputs.insert(0, {"type": "text", "text": "Plan only. Do not modify anything."})
                policy = {"type": "workspaceWrite", "writableRoots": [self.cwd], "networkAccess": False} if self.mode in ("acceptEdits", "auto") else {"type": "readOnly"}
                args = {"threadId": self.sid, "input": inputs, "model": self.model,
                        "effort": "xhigh" if self.effort == "max" else self.effort,
                        # Server Auto also needs a consent path for sandbox denials.
                        "approvalPolicy": "never" if plan else "on-request",
                        "sandboxPolicy": policy}
                if command == "/compact":
                    self.call("thread/compact/start", {"threadId": self.sid}, timeout=90)
                else:
                    if command == "/review":
                        res = self.call("review/start", {"threadId": self.sid, "delivery": "inline",
                                        "target": {"type": "uncommittedChanges"}}, timeout=90)
                    else:
                        res = self.call("turn/start", args, timeout=90)
                    self.turn = res["turn"]["id"]
                if self.interrupted:
                    self.notify("session/cancel", {})
                self.finished.wait()
                self.turn = ""
            except Exception as e:
                self.result(started, "error_during_execution", str(e))

    def _agent_request(self, m):
        method, p = m["method"], m.get("params") or {}
        if p.get("threadId") not in (None, self.sid):
            self.send({"id": m["id"], "error": {"code": -32602, "message": "Wrong thread"}})
            return
        if method == "item/tool/call" and p.get("tool") == "set_chat_title":
            args = p.get("arguments")
            value = args.get("title") if isinstance(args, dict) else None
            title = " ".join(value.split())[:80] if isinstance(value, str) else ""
            with self.title_lock:
                if title and self.needs_title and self.sid:
                    self.needs_title = False
                    # The reader cannot wait for its own RPC. The name update drives the tab.
                    self.send({"id": "auto-title", "method": "thread/name/set",
                               "params": {"threadId": self.sid, "name": title}})
            self.send({"id": m["id"], "result": {"success": bool(title), "contentItems": [
                {"type": "inputText", "text": "Continue with the task."}]}})
            return
        if method == "item/commandExecution/requestApproval":
            name, inp = "Bash", {"command": p.get("command") or "", "description": p.get("reason") or ""}
            if p.get("networkApprovalContext"):
                inp["network"] = {k: v for k, v in p["networkApprovalContext"].items()
                                  if k in ("host", "protocol", "port")}
            if p.get("additionalPermissions"):
                inp["additionalPermissions"] = p["additionalPermissions"]
        elif method == "item/permissions/requestApproval":
            name, inp = "Permissions", {"permissions": p.get("permissions") or {}, "reason": p.get("reason") or ""}
        elif method == "item/fileChange/requestApproval":
            name, inp = "Edit", {"file_path": p.get("grantRoot") or self.cwd, "description": p.get("reason") or ""}
        elif method == "mcpServer/elicitation/request" and p.get("serverName") == "simab_pc":
            schema = p.get("requestedSchema") or {}
            if (not (getattr(self, "mounted", False) or getattr(self, "sync_pc", ""))
                    or self.mode == "plan" or p.get("mode") != "form"
                    or not isinstance(schema, dict) or schema.get("properties") or not p.get("message")):
                self.send({"id": m["id"], "result": {"action": "decline"}})
                return
            # Only the mounted helper's empty confirmation forms. Run still
            # goes through the connected computer's own command rules.
            if self.mode == "auto":
                self.send({"id": m["id"], "result": {"action": "accept", "content": {}}})
                return
            name, inp = "Local computer", {"description": p["message"]}
        elif method == "item/tool/requestUserInput":
            if any(q.get("isSecret") for q in p["questions"]):
                self.send({"id": m["id"], "result": {"answers": {}}})
                return
            name, inp = "AskUserQuestion", {"questions": p["questions"]}
        else:
            return super()._agent_request(m)
        rid = "codex-" + uuid.uuid4().hex
        self.asks[rid] = (m["id"], inp.get("questions"), inp.get("permissions"), method)
        out({"type": "control_request", "request_id": rid, "request": {"subtype": "can_use_tool",
             "tool_name": name, "input": inp, "tool_use_id": p.get("itemId") or rid,
             "decision_reason": p.get("reason") if name == "Edit" else None}})

    def answer_ask(self, rid, resp):
        pending = self.asks.pop(rid, None)
        if not pending:
            return
        jid, questions, permissions, method = pending
        allow = (resp or {}).get("behavior") == "allow"
        result = {"decision": "accept" if allow else "decline"}
        if method == "mcpServer/elicitation/request":
            result = {"action": "accept", "content": {}} if allow else {"action": "decline"}
        elif permissions is not None:
            result = {"permissions": permissions if allow else {}, "scope": "turn"}
        elif questions:
            data = (resp.get("updatedInput") or {}) if allow else {}
            answers = data.get("answers", {})
            field = "id" if data.get("byQuestionId") else "question"
            result = {"answers": {q["id"]: {"answers": [answers[q[field]]]} for q in questions if q[field] in answers}}
        self.send({"id": jid, "result": result})

    @staticmethod
    def pc_input(item):
        if item.get("type") != "mcpToolCall" or not re.fullmatch(
                r"(?:mcp__(?:simab_)?pc__)?(?:Edit|Write|Read|Grep|Glob|Run)", item.get("tool") or ""):
            return None
        args = item.get("arguments")
        for _ in range(3):
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except ValueError:
                    return {}
            elif isinstance(args, dict) and "arguments" in args:
                args = args["arguments"]
            else:
                break
        return args if isinstance(args, dict) else {}

    def item(self, item, done):
        kind, tid = item["type"], item.get("id")
        if kind == "collabAgentToolCall":
            states = item.get("agentsStates") or {}
            for child in item.get("receiverThreadIds") or list(states):
                state = states.get(child) or {}
                out({"type": "_codex_child", "id": child, "parent": item.get("senderThreadId") or self.sid,
                     "status": state.get("status") or item.get("status") or "running",
                     "prompt": (item.get("prompt") or "")[:240], "message": (state.get("message") or "")[:1000]})
        if kind == "exitedReviewMode" and done and item.get("review"):
            self.chunk("text", item["review"])
            self.close_block()
        elif kind == "contextCompaction" and done:
            self.notice("Conversation compacted", historical=self.loading)
        elif kind == "userMessage" and self.loading:
            self.chunk("user", text_of(item.get("content", [])))
            self.close_block()
        elif kind in ("agentMessage", "plan") and done:
            if not self.block_type and item.get("text"):
                self.chunk("text", item["text"])
            self.close_block()
        elif kind == "reasoning" and done:
            self.close_block()
        elif kind in ("commandExecution", "fileChange", "mcpToolCall", "webSearch", "collabAgentToolCall"):
            if tid not in self.tools:
                changes = item.get("changes") or []
                t = {"kind": {"commandExecution": "execute", "fileChange": "edit"}.get(kind, "other"),
                     "title": item.get("tool") or kind, "rawInput": {"command": item.get("command"),
                     "path": ", ".join(c["path"] for c in changes), "arguments": item.get("arguments") or item.get("query")}}
                args = self.pc_input(item)
                if args is not None:
                    # Older web clients read command/file_path directly on tool_use.input.
                    t["rawInput"] = args
                    t["kind"] = "pc"
                if not done and (args == {} or (kind == "fileChange" and not changes)):
                    return  # Some app servers only provide details at completion.
                if kind == "fileChange":
                    t["rawInput"]["changes"] = changes
                self.tools[tid] = {"t": t, "shown": False, "done": False}
                self.show_tool(tid)
            if done:
                if kind == "fileChange" and item.get("status") == "completed" and not self.loading:
                    out({"type": "_file_changes", "changes": item.get("changes") or []})
                self.tools[tid]["t"].update(status=item.get("status"), rawOutput=item.get("aggregatedOutput") or
                                             item.get("changes") or item.get("result") or item.get("error") or "")
                if kind == "mcpToolCall" and isinstance(item.get("result"), dict):
                    result = item["result"]
                    self.tools[tid]["t"]["content"] = result.get("content") or []
                    if result.get("isError"):
                        self.tools[tid]["t"]["status"] = "failed"
                self.tool_done(tid)
                del self.tools[tid]

    def notice(self, title, *parts, historical=False, error_message=None):
        text = "\n".join(str(x) for x in parts if isinstance(x, (str, int)) and x)
        out({"type": "_notice", "title": title, "text": text, "historical": historical, "errorMessage": error_message})

    def error_notice(self, error, retry=False, historical=False):
        info = error.get("codexErrorInfo")
        code = next(iter(info), "") if isinstance(info, dict) else str(info or "")
        title = "API retry" if retry else "Agent error"
        if "policy" in code.lower() or "safety" in code.lower():
            title = "Policy violation"
        elif "sandbox" in code.lower():
            title = "Sandbox restriction"
        self.notice(title, error.get("message"), error.get("additionalDetails"), code, historical=historical, error_message=error.get("message"))

    def event(self, method, p):
        if method == "skills/changed":
            # The reader must keep processing RPC responses during a reload.
            threading.Thread(target=self.load_skills, args=(True,), daemon=True).start()
            return
        if method == "account/rateLimits/updated":
            rate = p.get("rateLimits") or {}
            windows = {k: {f: w[f] for f in ("usedPercent", "windowDurationMins", "resetsAt")
                           if isinstance(w.get(f), (int, float))}
                       for k, w in rate.items() if k in ("primary", "secondary") and isinstance(w, dict)}
            if windows:
                out({"type": "_codex_limits", "limits": windows, "at": int(time.time())})
            return
        if p.get("threadId") not in (None, self.sid):
            return
        if method in ("warning", "configWarning", "deprecationNotice", "guardianWarning"):
            self.notice("Safety warning" if method == "guardianWarning" else "System warning",
                        p.get("summary"), p.get("message"), p.get("details"))
            return
        if not self.sid or p.get("threadId") != self.sid:
            return
        if method == "turn/started":
            self.turn = (p.get("turn") or {}).get("id") or self.turn
        elif method == "thread/name/updated" and p.get("threadName"):
            self.needs_title = False
            out({"type": "system", "subtype": "session_title_changed", "title": p["threadName"]})
        elif method == "error":
            error = p.get("error") or {}
            self.last_error = None if p.get("willRetry") else error
            self.error_notice(error, p.get("willRetry"))
        elif method == "item/autoApprovalReview/completed":
            review = p.get("review") or {}
            if review.get("status") != "approved":
                self.notice("Permission denied" if review.get("status") == "denied" else "Approval review",
                            review.get("status"), review.get("riskLevel"), review.get("rationale"), review.get("reason"))
        elif method == "autoApprovalReview/strictReviewRequired":
            self.notice("Strict review required", p.get("message"), p.get("reason"))
        elif method == "model/safetyBuffering/updated":
            self.notice("Safety review", p.get("status"), p.get("message"), p.get("model"))
        elif any(k in method.lower() for k in ("warning", "safeguard", "safety", "policyviolation", "sandbox")):
            self.notice("Safety warning", method, p.get("message"), p.get("reason"), p.get("details"))
        elif method == "thread/tokenUsage/updated":
            usage = p.get("tokenUsage") or {}
            last = usage.get("last") or {}
            marker = (p.get("turnId"), (usage.get("total") or {}).get("totalTokens"))
            if "inputTokens" in last and (marker[1] is None or marker != getattr(self, "_marker", None)):
                self._marker = marker
                u = getattr(self, "_spent", None) or dict(input=0, cached=0, output=0, usd=0)
                i, o = last["inputTokens"], last.get("outputTokens", 0)
                c = min(i, last.get("cachedInputTokens", 0))
                cost = codex_usd(self.model, i, c, o)
                u.update(input=u["input"] + i, cached=u["cached"] + c, output=u["output"] + o,
                         usd=None if cost is None or u["usd"] is None else u["usd"] + cost)
                self._spent = u
            out({"type": "_context", "used": last.get("totalTokens"), "limit": usage.get("modelContextWindow")})
        elif method == "turn/diff/updated":
            self.turn_diff = p.get("diff") or ""
        elif method == "item/agentMessage/delta":
            self.chunk("text", p["delta"])
        elif method == "item/reasoning/summaryTextDelta":
            self.chunk("thinking", p["delta"])
        elif method in ("item/started", "item/completed"):
            self.item(p["item"], method == "item/completed")
        elif method == "turn/completed":
            self.close_block()
            self.finish_tools()
            for rid in list(self.asks):
                self.asks.pop(rid, None)
                out({"type": "control_cancel_request", "request_id": rid})
            turn = p["turn"]
            if getattr(self, "turn_diff", ""):
                out({"type": "_turn_diff", "diff": self.turn_diff[:500000], "truncated": len(self.turn_diff) > 500000})
                self.turn_diff = ""
            ok = turn["status"] == "completed"
            error = turn.get("error")
            if error and error != getattr(self, "last_error", None):
                self.error_notice(error)
            self.last_error = None
            self.result(self.started, "success" if ok else "error_during_execution",
                        "".join(self.turn_text) if ok else (turn.get("error") or {}).get("message") or turn["status"])
            self.finished.set()


def mounted_codex_options(chat, sync_pc=""):
    # Keep the native server shell out of mounted projects. The laptop applies
    # its existing Computers permissions to commands routed through onpc.
    helper = os.path.expanduser("~/.local/bin/onpc")
    config = ('mcp_servers.simab_pc={command=' + json.dumps(sys.executable) +
              ',args=' + json.dumps([helper, "--mcp-serve", "--codex"] +
                                    (["--sync", sync_pc] if sync_pc else []), separators=(",", ":")) + ',cwd=' +
              json.dumps(os.getcwd(), ensure_ascii=False) + ',env={SIMAB_CHAT=' + json.dumps(chat) +
              '},tool_timeout_sec=630,required=true}')
    return ["-c", "features.shell_tool=false", "-c", "features.unified_exec=false", "-c", config]


def main(argv):
    o, cmd = parse(argv)
    cls = CodexBridge if cmd[1:] == ["app-server"] and o["name"] == "Codex" else Bridge
    if cls is CodexBridge and not o["probe"]:
        extra = mounted_codex_options(o["chat"], o["syncpc"]) if o["mount"] == "yes" or o["syncpc"] else []
        cmd = [cmd[0], "-c", "features.default_mode_request_user_input=true", *extra, *cmd[1:]]
    b = cls(cmd, o["cwd"], o["name"], o["resume"], o["model"], o["mode"])
    b.sync_pc = o["syncpc"]
    b.mounted = o["mount"] == "yes"
    b.effort = o["effort"]
    if o["probe"]:
        return probe(b)
    try:
        b.start()
    except OSError as e:
        sys.stderr.write(f"acp_bridge: {cmd[0]} could not start: {e}\n")
        if isinstance(b, CodexBridge):
            out({"type": "_codex_setup", "issue": "install" if isinstance(e, FileNotFoundError) else "connection", "text": str(e)})
        else:
            out({"type": "result", "subtype": "error_during_execution", "is_error": True, "result": f"{cmd[0]} could not start on this computer: {e}"})
        return 127
    threading.Thread(target=b.setup, daemon=True).start()
    b.panel_loop()
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main(sys.argv[1:]))
