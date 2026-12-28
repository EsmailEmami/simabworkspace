"""Read-only Codex rollout browser. Also sent to the project host via remote_python."""
import json
import os
import re
import sqlite3
from pathlib import Path


def records(path, events=False):
    with path.open("rb") as stream:
        for line in stream:
            # Avoid parsing large tool outputs and inline images when browsing transcripts.
            if events and b'"session_meta"' not in line[:256] and b'"event_msg"' not in line[:256]:
                if b'"set_chat_title"' not in line[:512]:
                    continue
            try:
                obj = json.loads(line)
            except (ValueError, UnicodeError):
                continue
            if isinstance(obj, dict):
                yield obj


def active_files():
    # Only open rollouts count. A saved file's recent mtime alone proves nothing.
    found = set()
    if not Path("/proc").is_dir():
        try:
            import psutil
        except ImportError:
            return found
        for process in psutil.process_iter(["name"]):
            if "codex" in (process.info["name"] or "").lower():
                try:
                    found.update(f.path for f in process.open_files() if f.path.endswith(".jsonl"))
                except (OSError, psutil.Error):
                    pass
        return found
    for proc in Path("/proc").glob("[0-9]*"):
        try:
            if proc.stat().st_uid != os.getuid() or "codex" not in (proc / "comm").read_text().lower():
                continue
            for fd in (proc / "fd").iterdir():
                try:
                    name = os.readlink(fd)
                    if name.endswith(".jsonl"):
                        found.add(name)
                except OSError:
                    pass
        except OSError:
            pass
    return found


def titles(home):
    names = {}
    for db in sorted(home.glob("state_*.sqlite"), reverse=True):
        try:
            con = sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.2)
            try:
                names.update(con.execute("SELECT id, title FROM threads WHERE archived=0 AND title <> ''"))
            finally:
                con.close()
            break
        except sqlite3.Error:
            continue
    try:
        for row in records(home / "session_index.jsonl"):
            if isinstance(row.get("thread_name"), str) and row["thread_name"].strip():
                names[row.get("id")] = row["thread_name"]
    except OSError:
        pass
    return names


def topic(first):
    # Older threads may only have the boilerplate-filled prompt as their DB title.
    lines = [re.sub(r"^(?:@\S+\s*)+", "", x.strip()) for x in first.splitlines()]
    intro = re.compile(r"(?i)^(?:طبق|مطابق|فایل مموری|مموری|حافظه|read .*?memory)")
    while len(lines) > 1 and (not lines[0] or intro.search(lines[0])):
        lines.pop(0)
    words = " ".join(lines).split()
    return " ".join(words[:8])[:70] or "Codex"


def messages(events):
    for row in events:
        payload = row.get("payload") or {}
        if not isinstance(payload, dict):
            continue
        if row.get("type") == "response_item" and payload.get("type") == "function_call" and payload.get("name") == "set_chat_title":
            args = payload.get("arguments")
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except ValueError:
                    continue
            if isinstance(args, dict) and isinstance(args.get("title"), str):
                yield "title", " ".join(args["title"].split())[:80]
        if row.get("type") == "event_msg" and payload.get("type") in ("user_message", "agent_message"):
            yield ("user" if payload["type"] == "user_message" else "assistant"), str(payload.get("message") or "")


def browse(roots, query="", watch="", home=None):
    home = home or Path(os.getenv("CODEX_HOME") or Path.home() / ".codex")
    folder = (home / "sessions").resolve()
    projects = {os.path.normcase(os.path.abspath(os.path.expanduser(path))): name for name, path in roots if path}
    names, opened, result = ({} if watch else titles(home)), active_files(), {}
    query = query.casefold()
    for path in folder.glob("**/rollout-*.jsonl"):
        try:
            if watch and not path.name.endswith(watch + ".jsonl"):
                continue
            if path.is_symlink() or folder not in path.resolve().parents:
                continue
            events = records(path, events=True)
            meta = next(events, {})
            if meta.get("type") != "session_meta":
                events.close()
                continue
            info = meta.get("payload") or {}
            sid, cwd = info.get("id"), info.get("cwd")
            if not isinstance(sid, str) or not re.fullmatch(r"[0-9a-fA-F-]{36}", sid) or not cwd or (watch and sid != watch):
                continue
            project = projects.get(os.path.normcase(os.path.abspath(cwd)))
            if project is None:
                events.close()
                continue
            title = str(names.get(sid) or info.get("title") or "").strip()
            first = last = snippet = who = generated = ""
            count = 0
            recent = []
            for role, text in messages(events):
                if not text.strip():
                    continue
                if role == "title":
                    generated = generated or text
                    continue
                if role == "user":
                    last = text[:500]
                    first = first or last
                    count += 1
                if watch:
                    recent.append([role, text[-5000:]])
                    recent = recent[-20:]
                if query:
                    index = text.casefold().find(query)
                    if index >= 0:
                        who = role
                        snippet = text[max(0, index - 65):index + len(query) + 100]
            if not first and not title and not watch:
                continue
            prompt = " ".join(first.split())
            stored = " ".join(title.split()).rstrip("…")
            if not stored or (prompt and (stored == prompt or
                                          (len(stored) >= 40 and prompt.startswith(stored)) or
                                          (len(first) == 500 and stored.startswith(prompt)))):
                title = generated or topic(first)
            if query and not snippet and query not in title.casefold():
                continue
            src = str(info.get("originator") or info.get("source") or "")
            result[sid] = dict(id=sid, proj=project, title=title[:140], first=first, last=last,
                               snippet=snippet, who=who, prompts=count, mtime=path.stat().st_mtime,
                               active=str(path) in opened, source="VS Code" if "vscode" in src.lower() else "Codex",
                               recent=recent)
        except (OSError, ValueError, TypeError, AttributeError):
            continue
    return sorted(result.values(), key=lambda row: -row["mtime"])


if __name__ == "__main__":
    import sys
    print(json.dumps(browse(**json.load(sys.stdin))))
