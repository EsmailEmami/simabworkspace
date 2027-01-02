# Simab Workspace — changes to bring over to the organisation workspace (simabcloud)

Everything built or fixed in Simab Workspace from v1.22.0 on, one section per change,
oldest first. Each section: what the user sees, why, what changed in the code (functions,
routes, scripts, CSS classes), the gotchas that cost time, and the tests.
`git show <commit>` in `/home/esi/simabworkspace` shows the full change.

Local file — not published (listed in `.git/info/exclude`). Kept up to date with every change.

Conventions used below: "server" = the SSH server the projects live on; remote scripts are
Python strings run with `remote_python()` (`python3 -c` over SSH) or locally with `exec`.

---

## 1. Files tab — v1.22.0 · `096fee7`
**User:** project ⋯ → Files (also Search, + menu). Tree of the project, loaded folder by
folder; `.gitignore`d and heavy folders dimmed, `.git` hidden; git status letters on files
(M/N/D/U) and a dot on folders with changes inside; read-only viewer with line numbers,
images previewed, binary/too big noted; "Changes" shows the file's diff; "Ask Claude" puts
`@path` in the project's chat (opens one if needed); "Find file" box. Phone: one panel at a
time with a ← back button.

**Server (`gui/server.py`, section `# ---- file explorer`):**
- `FS_PY` — one script used both ways: exec'd in-process for the local copy (`fs_local()`),
  sent as `python3 -c` for the server. Functions `fs_resolve` (realpath must stay inside the
  project root; `..`, leading `-`, NUL refused; symlinks pointing out refused),
  `fs_list` (≤3000 entries, dirs first, `ignored` via `git check-ignore -z --stdin`),
  `fs_read` (text ≤1 MB, images ≤3 MB as `data:` URL, binary detection), `fs_main`.
- `fs_call(app, project, op, path, where)` picks the side: web → always server; else the
  local copy if it exists.
- Route `GET /api/fs/<project>/list|read?path=`.
- `FilesSession` — a tab without a process (kind `files`) so it lives in the tab list,
  `lastTabs` and reloads like any tab; created in `create_session` before `build_spec`.

**Frontend:** new `gui/static/files.js` (`FilesTab`, `window.SWFiles.askClaude`), loaded after
`chat.js` in `index.html` and in `sw.js` SHELL (bump the cache name). `app.js`: `addTab`
creates `FilesTab` for kind `files`; `openSession` reuses an open Files tab of the project;
`closeTab` never asks for it; `tabMenu` uses `tab.menu` for files too; `kindMark` ▤;
SW exports `gitCode`, `diffEl`, `gitDialog`. CSS prefix `ft-` (`.ft-row`, `.ft-name`…).

**Gotchas:** `git check-ignore` stops at the first path "beyond a symbolic link" — never
send symlinks to it. `.frow`/`.fname` already belonged to the folder picker → use a prefix.
`replaceChildren(a, null, b)` prints "null" in a browser — filter children first.

**Tests:** `tests/test_files.py` (tree, ignore marks, Persian names, binary/image/big,
never leaving the project, the same answers via `python3 -c`, web always server),
HttpServer `test_files_tab_lives_among_the_tabs`, app_test "Files tab: …".

---

## 2. Extra windows (second monitor) — v1.23.0 · `1e9a11a`
**User:** tab menu → Move to new window / Move to window N / Move to main window; drag a tab
out of the window (desktop / other monitor) → new window; drag tabs between windows (tab bar
or a split zone). Each window has its own tabs, splits and layout; extra windows start with
the sidebar hidden; closing one gives its tabs back to the main window.

**Server:** every session class has `win` ('' = main) and `moved` (time), in `info()`.
`App.windows` {wid: {seen, n}} with `window_seen`, `window_closed` (grace), `live_windows`
(expires, gives tabs back, sets `moved`), `set_window`, `tabs()`. `create_session` takes
`win`. Routes: `GET /api/tabs`, `POST|DELETE /api/windows/<wid>`, `POST /api/sessions/<id>/win`.
`state()` returns `windows` and `now`. Constants `WIN_RE`, `WIN_TTL=180`, `WIN_GRACE=6`.

**Frontend (`app.js`):** `WID` from `#w=…&take=<ids>` (kept in sessionStorage), `wkey()` for
per-window localStorage keys (`sw-layout`, `sw-work`), `removeTab(tab, kill)` split out of
`closeTab`, `moveToNewWindow` (window.open popup), `moveToWindow`, `syncTabs()` every 4 s +
on focus + `BroadcastChannel('sw-tabs')`, `leaving{}` (no re-adopt for 10 s), adopt only if
`moved >= S.bootNow`, drag type `application/x-sw-tab`, `takeDropped`, dragend outside the
window → new window. `addTab` never adds an id twice. Extra windows ping every 20 s; on
`pagehide` a `keepalive` DELETE.

**Gotchas:** a reload also fires `pagehide` → the grace time. Hidden windows tick slowly
(TTL 180 s). window.open from dragend works thanks to the drag's user activation. Test fakes
must return distinct session ids.

**Tests:** `tests/test_extra_windows.py`, app_test "extra windows: …".

---

## 3. Chat: never a second Claude on one conversation — v1.23.0 · `f67d71a`
**User bug:** after the app restarted, the chat kept working "in the background", its live
output was not shown, and sending said someone else works on it — a second Claude.

**Cause:** "Reopen last session" did not pass `spec.relay`; History / Continue / the web
version started new relay keys → a second Claude on the same conversation.

**Fix:** the relay (`CHAT_RELAY_PY`) writes `conv` in its folder (on start with a resume id,
or when the app sends `{"type": "_sw_relay_conv", "id": …}` through stdin after learning
the session id); `start` with a conversation finds another live relay folder with the same
`conv` and attaches to it (marker `_sw_relay` carries `key`; `ChatSession._relay_marker`
switches `relay_key`). `chat_relay_command(..., conv)` / `make_argv(relay=(how,key,off,conv))`.
`create_session` returns an already open ChatSession of the same conversation (moves it to
the asking window). `restoreTabs` passes `relay`.

**Tests:** `tests/test_chat_relay.py` `test_opening_the_conversation_again_uses_the_claude_already_on_it`,
`test_a_finished_conversation_starts_a_new_claude`; test_extra_windows open-conversation test.

---

## 4. Chat scroll stays at the end; message box hides while away — v1.23.1 · `345a583`
**User:** switching tabs jumped to the first message; wants the box hidden when not working
in that chat.

**Cause:** re-attaching a scroller to the DOM (layout re-render, move, split, reconnect)
resets `scrollTop` to 0 and fires `scroll` → the chat thought the user scrolled up
(unpinned, loaded older pages).

**Fix (`chat.js`):** trust `scroll` events only within 1.5 s of wheel/touchmove/pointerdown/
keydown (`userScrollAt`); otherwise re-pin (`stick`) or restore `savedTop`. `restoreScroll()`
from `ensureOpen` and `doFit`. Wheel-up at the top loads earlier messages (short chats).
Away: `isPresent()` = hover || focus inside composer || (`S.active === tab` && `document.hasFocus()`);
`updateAway()` on the 1 s timer, hide after `AWAY_MS = 3000`; `.pane.chat.away` hides `.cbox`
(status line stays); never on touch/phone.

**Tests:** chat_test "switching tabs or a layout change never jumps…", "the message box hides…".

---

## 5. macOS: ControlPath with a space — v1.23.2 · `5256669`
**User bug:** "keyword controlpath extra arguments at end of line" → cannot log in.
**Fix:** `control_path()` — `~/.ssh/sw-%C` only if that dir has no whitespace and ≤45 chars
(socket path limit 104 on macOS + 17 temp chars); else `/tmp/sw-<uid>` (0700, must be ours);
else no multiplexing. Used by `ssh_base`. **Tests:** `SshControlPath`.

---

## 6. Servers whose login shell is zsh — v1.23.3 · `14bb2db`
**User bug:** "cannot list server folders: zsh:1: no matches found: …/*/.git".
**Cause:** sshd runs command lines with the user's login shell; zsh stops at a glob that
matches nothing.
**Fix:** `posix_sh(cmd)` = `sh -c '<cmd>'` for every command line with globs / sh syntax
(server folders, find repositories, file list, git). Bash script: `rssh "sh -c '$cmd'"`.
**Tests:** `ZshOnTheServer` (runs the commands through a real zsh).

---

## 7. Git branches — v1.24.0 · `3f22271`
**User:** see the current branch, switch branches.
**Server:** `GitRepo.branches()` (for-each-ref NUL-separated; remote ones flagged `local`
when a local branch exists), `GitRepo.valid_branch` (check-ref-format), `GitRepo.switch(name,
create, track, stash)` (409 when uncommitted changes would be overwritten), routes
`GET git/<p>/branches`, `POST git/<p>/switch`, history kind `git-switch`.
`git_summary_one` adds `branch` (when all repos agree), `branches` (count), `repo` (only repo).
**Frontend:** `.pbranch` label after the project name (click → picker), Git dialog `.gbranch`
button, `branchPicker(p, repo, where, done)` (local / only on the remote / create; stash
question on 409), Search "switch branch…", event `sw-git-changed` refreshes Files tabs.
**Tests:** GitFlow `test_branches_list_switch_create_track_stash`, app_test "branches: …".

---

## 8. Chat on zsh servers: claude not found (exit 127) — v1.24.1 · `8a55db7`
**User bug:** "Claude stopped (exit 127)", details: `no matches found …vscode-server-insiders…`,
`command not found: claude`.
**Cause:** chat runs `$SHELL -lc` (non-interactive on purpose — rc files may print into the
JSON stream); zsh -lc does not read `~/.zshrc`, where installers add `~/.local/bin`; the
fallback search used a glob zsh rejects.
**Fix:** `CLAUDE_FIND` looks in `~/.local/bin`, `~/.claude/local`, npm-global, bun, volta,
`/usr/local/bin`, Homebrew, newest nvm, newest VS Code / Cursor binary; chat and TUI run it
via `sh -c`; `CLAUDE_MISSING` prints a clear line to stderr (shown in the chat's details).
**Tests:** `ZshOnTheServer.test_chat_finds_claude_in_local_bin_with_zsh`, `…missing`, `…terminal_inner…`.

---

## 9. Clean chat details: forwarding warnings, relay crash — v1.24.2 · `0b7a08a`
**User bug:** details showed "remote port forwarding failed for listen port 47123" and
"Fatal Python error: _enter_buffered_busy…".
**Fix:** `ssh_base(forwards=False)` adds `ClearAllForwardings=yes` for background work;
terminals (`build_spec`) and tunnels (`tunnel_argv`) pass `forwards=True` (it would also drop
`-L`). The relay exits with `os._exit(0)` (sys.exit while its stdin thread reads → Python aborts).
**Tests:** `test_background_ssh_skips_forwardings_from_ssh_config`; relay test asserts no
"Fatal Python error".

---

## 10. Add project: browse server folders — v1.24.3 · `ada5543`
**User:** in "From this machine", pick the server folder by browsing.
**Frontend:** `folderPicker(onChange, start)`; `serverFolderDialog(opts)` (Use this folder /
Inside it: <local folder name> / New folder…), `serverFolderField(label, input, opts)`;
"From the server" got a Browse… too (any folder, "Picked: …" line).
**Tests:** app_test "add project from this machine: Browse…".

---

## 11. Git history; .gitignore respected — v1.25.0 · `ff0fd3b`
**User:** list commits and whether they are pushed/pulled; "git does not respect .gitignore".
**Server:** `GitRepo.log()` (`git log --date-order HEAD @{u}` + `rev-list` both ways → state
push / pull / synced / local), `GitRepo.show(hash)` (hex only), `status()` marks tracked files
that `check-ignore --no-index` matches (`ignored`, `ignoredTracked`), `GitRepo.untrack(files)`
(`git rm -r --cached`). Routes `GET git/<p>/log`, `GET git/<p>/show?hash=`, `POST git/<p>/untrack`.
File list for Find file / @: `fs_all` in `FS_PY` (op `all`, also on the server) — git's list
(`ls-files -co --exclude-standard`) inside every repository found while walking (before, a
project folder holding several repos was walked without .gitignore). `REMOTE_FILES_SH`,
`FILE_SKIP` removed; `local_files()` = `fs_all`.
**Frontend:** Git dialog left side `Changes | History` (`.gtab`), `loadHistory`,
`renderHistory` (`.hrow`, `.hm` ↑ ↓ ✓ •, `.hsum`), `showCommit`; header "↑N to push · ↓N to
pull" / "✓ in sync"; banner + "Stop tracking" for ignored-but-tracked files; `agoShort()`.
**Tests:** GitFlow history + untrack tests, ProjectFiles multi-repo test, app_test "git panel: history…".

---

## 12. Claude sessions: see / watch / take over / stop — v1.26.0 · `4e641f3`
**User:** see per project which Claude sessions run (here, VS Code, terminal), stop them,
continue them here, or watch them.
**Source of truth:** `~/.claude/sessions/<pid>.json` written by Claude Code while it runs:
`pid, sessionId, cwd, status (busy|idle), entrypoint (cli | claude-vscode | sdk-cli),
procStart (= field 22 of /proc/<pid>/stat), tmux, name, updatedAt`.
**Server:** `CLAUDE_RUNNING_PY list|stop` (alive + procStart match + not zombie; owner:
entrypoint first, then "simab" only if Claude's DIRECT parent is our relay daemon — its
argv has the relay key); `App.claude_running()` (4 s cache, grouped by endpoint, cwd →
deepest project path, `tab` = open ChatSession by session id or relay key),
`claude_running_one`, `claude_stop` (only a pid that still runs that conversation).
Routes `GET /api/claude-running`, `POST /api/claude-running/stop`.
`WatchSession` (kind chat + `spec.watch`) follows the transcript by byte offset with
`REMOTE_TAIL_PY` (whole lines only); WS handler and `chat_history_page` accept it.
**Frontend:** `.gb.run` ✳N badge (pulses when busy), `claudeSessionsDialog(p)` (Running now:
Show / Open / Watch / Continue here / Stop; Earlier conversations), project ⋯ "Sessions —
running and past…", Search entry, guard in `openSession` → `askRunningElsewhere` (Watch it /
Stop it there, continue here; `force: true` skips), `claudeTakeOver`, `claudeWatch`;
`chat.js` `setWatch` bar (`.watchbar`, `.pane.chat.watching`), `submit` blocked while watching.
**Gotcha:** walking further up the process tree claimed everything started under one of
our chats as "this app". Windows test guard: no `signal.SIGKILL` text in server.py (use 9).
**Tests:** `tests/test_claude_running.py` (real processes: fake relay, terminal, dead pid,
reused pid, stop, mapping, watch), app_test "Claude sessions: …".

---

## 13. Tab marks; project colour frame — v1.26.1 · `e70cffc`
**User:** the tab kept blinking after Claude was ready; wants the project colour around the work.
**Fix (`chat.js`):** `inView()` (active tab of its section + window in front), `mark(kind)`:
`done` (finished while away — steady green dot) vs `bell` (waiting for you — blinks); `bell`
cleared when the last permission/question is answered (`closePerm`, on `result`); a chat in
view is never marked; `ensureOpen` and window focus clear `done`.
**Colour (`app.js paintTab`):** `.pane.colored` + `::after` frame in `--pc`; tabs outlined
(`box-shadow`), the active one fully.
**Tests:** chat_test "finished elsewhere: a steady dot…", app_test colour check.

---

## 14. Chat: server path completion; copy project paths — v1.26.2 · `85b3244`
**User:** typing `~/` or `/home/…` in the chat lists the SSH user's files like `@`; project
⋯ Copy server path / Copy local path.
**Server:** `SERVER_LS_PY` (one folder, dirs first, returns `home`), `App.server_ls(path,
project)`, route `GET /api/server-ls?path=&project=`.
**Frontend (`chat.js`):** `pathToken()` (word before the caret starting with `~/` or `/`; a
leading `/` without a second `/` stays a slash command), `serverDir()` (30 s cache per
folder), item kind `path` (plain path, no `@`; folders keep listing). `app.js`: `copyText`,
`copyServerPath` (expands `~` with the server home, cached in `S.serverHome`); "Copy local
path" in `WEB_HIDDEN`.
**Tests:** chat_test "typing ~/ or /home/…", test_files `ServerPathCompletion`, app_test copy paths.

---

## 15. Server load in the sidebar — v1.27.0 · `4f7d8b1`
**User:** CPU, RAM and disk of the server right now, above the Claude usage.
**Server:** `SERVER_STATS_PY` (`/proc/stat` two samples 0.3 s apart, `/proc/meminfo`
MemAvailable, `statvfs(home)`, loadavg; `top` adds the busiest processes by CPU and RSS from
`ps`, without itself), `App.server_stats(top)` (3 s cache), route `GET /api/server-stats[?top=1]`.
**Frontend:** `#server-stats` button above `#usage` in `index.html` (class `usage sstats`);
`renderStats`, `refreshStats` (every 5 s, skipped while the window is hidden), `statsDialog`
(big meters + process tables `.ptable`, refresh every 4 s); `statMeter`, `gb()`.
Orange from 75 %, red from 90 %.
**Gotcha:** `ps` pcpu is the average since the process started — labelled so.
**Tests:** test_files `ServerStats`, app_test "server load: …".

---

## 16. Agent reports and skill texts folded into their cards — v1.27.1 · `c0c8c9f`
**User bug:** with Agent / Skill the chat showed long texts as if the user had written them
(`<agent-message from=…>` "[Subagent hand-back] …", "Base directory for this skill: …");
they should be closed like a Bash card and open on click.
**Real shape (from the relay's out.log):** a `user` event with `isReplay: true`,
`isSynthetic: true`, `origin: {kind: "peer", from: <agent id>, name: <subagent type>}`,
content string "Another Claude session sent a message: <agent-message from=\"<id>\">…".
The Agent tool's launch result says "Async agent launched successfully … agentId: <id>".
**Frontend (`chat.js`):** `onUser` → `isSynthetic(e, text)` (isSynthetic / isMeta /
origin.kind not human / AGENT_RE / SKILL_RE) → `attachSynthetic`: report into the Agent card
whose result text contains the id (`foldBox('report', …, markdown)`, preamble up to "The report
follows:" and the 2-space indentation removed); skill text into `this.lastSkill` (set in
`toolCard`, `card._name`); otherwise `foldCard(name, summary, content)` (class
`tool-card synthetic`). Checked BEFORE the queued-echo matching (a synthetic replay must not
consume the echo of the user's queued message). CSS `.fold`, `.fold-md`.
**Server:** `REMOTE_HISTORY_PY` / `REMOTE_TAIL_PY` pass `isSynthetic` and `origin` through.
**Tests:** chat_test "an agent report or a skill text is folded into its card…".

---

## 17. "— resumed —" as a big empty box — v1.27.2 · `5daaddb`
**User bug:** a large empty bordered box under "— resumed —" in the chat.
**Cause:** CSS class clash — `chat.js` system lines used class `hist`, which is also the
History dialog's list (`.hist { min-height: 50vh; max-height: 66vh; border… }` in app.css).
**Fix:** `this.system(text, 'mark')` / `'mark top'` instead of `'hist'` / `'hist top'`
(resumed, compacted, restarted, reconnect lines and the top line).
**Lesson for porting:** grep the CSS for a class before reusing a short name.
**Tests:** chat_test "the \"resumed\" line is a thin line…".

---

## 18. Project colours quieter — v1.27.3 · `991aee2`
**User:** the coloured borders of 1.26.1 were loud — tiring and confusing.
**CSS only (app.css, end of file):** `.tab.colored` = `inset 0 2px 0` at 40 % of `--pc`
(no side lines); `.tab.colored.active` = full `--pc` line + 7 % tint; `.pane.colored::after`
1 px at 16 % + 2 px top at 30 %; `.group.focused .pane.colored::after` 26 % / 55 %;
`.pane.chat .cbox` top border mixed 60 % with `--line2`. Keep colours subtle (user rule).

---

## 19. Chat after update / reopen: "reconnecting", then "working" — v1.27.4 · `f84eff1`
**User bug:** after updating or reopening the app, a chat whose Claude kept working showed
"ready" with nothing moving — it looked dead — then suddenly continued.
**Server:** relay (`CHAT_RELAY_PY`) `claude_status(daemon_pid)` — finds the daemon's child in
/proc and reads `~/.claude/sessions/<pid>.json` status; the `_sw_relay` marker carries
`status` when attached. `ChatSession.linking` (set in `_connect` when there is a relay key,
cleared by the marker or by Claude's first line — no python3 = no relay = no marker);
`state()["linking"]`; `_relay_marker` sets `busy` when the status is busy, logs
`{"type": "_reattached", "busy"}` (only for a reopened tab, not for a reconnect) and broadcasts
`{"t": "link", "linking": false, "busy"}`.
**Frontend (`chat.js`):** snapshot with `linking` → phase "reconnecting to Claude on the
server…"; `m.t === 'link'` → setBusy + "working… (picked up again)" or "ready";
`_reattached` → a `mark` line.
**Tests:** test_chat_relay `test_reopened_mid_answer_shows_it_is_still_working` (the fake Claude
writes its sessions file busy/idle), chat_test "reopened while Claude works…".

---

## 20. Starter message per project — v1.28.0 · `59b4fed`
**User:** for project X every session starts with the same text ("read the memory file…"),
then the actual prompt — set it once per project.
**Server:** `Store.set_starter(project, text)` (strip, ≤20 000) in `data["projects"][name]["starter"]`;
`merge` puts `p["starter"]` on every project; route `POST /api/starter/<project>` → `{starter}`.
**Frontend:** `app.js starterDialog(p)` (textarea `.starter-ta`, Save / Remove), project ⋯
"Starter message…" (k "on" when set), Search entry. `chat.js prefillStarter()` after the
snapshot `'s'` and after `'clear'` (new conversation — there also reset `sessionId` and
`info.spec.resume`, the clear arrives before the new info): only when the box is empty, no
messages / session / resume, not watching; caret at the end.
**Choice:** pre-filled (visible, editable) rather than silently prepended.
**Tests:** StoreTests `test_project_starter_message`, chat_test "a project starter message…",
app_test "project menu: starter message…".

---

## 21. All Claude sessions in one place; Claude without a project — v1.29.0 · `70bbca2`
**User:** see the sessions of all projects at once (not project by project), and a sidebar
button that opens a Claude chat not tied to any project.
**Server:** `claude_running()` puts sessions outside every project under `""` (was: dropped);
`claude_stop("")` uses the default server conf.
**Frontend:** `claudeSessionsDialog(null)` = all projects (rows grouped with `.run-proj`
headers, "No project (home folder)" last; earlier conversations fetched for every project with a
server folder plus `''` in parallel, merged newest first, project name in each row; "New chat
(no project)"); `runningTotal()`; Menu item "Claude sessions — all projects…" (k = N running);
Search entries "Claude (no project, home folder)" and "Claude sessions — all projects";
`index.html` footer button `#btn-claude` (✳ Claude) → `openSession({kind: 'chat'})`.
**Tests:** test_claude_running (home-folder session under "", stop without a project),
app_test "all Claude sessions from the Menu…".

---

## 22. Stuck chat after reopen: unanswered questions come again; Interrupt / Restart — v1.29.1 · `e91055e`
**User bug:** a chat hung — every new message stayed "queued"; an AskUserQuestion card above
had no buttons, "— resumed —" / "— reconnected to the same Claude —" under it.
**Cause:** the question (a `can_use_tool` control request) was asked before the app was
reopened; a reopened tab attaches with offset -1 (only NEW output), so it never got it; Claude
waited for the answer for ever.
**Relay (`CHAT_RELAY_PY`):** `reopened = offset < 0`; `inputs()` appends every line starting
with `{"type": "control_response"` to `answers.log`; `unanswered()` scans out.log (requests
since the last `"type":"result"`, minus `control_cancel_request`, minus answers.log); after the
marker of a reopened attach: `say({"type": "_sw_relay", "state": "pending", "event": q})` for
each. `ChatSession._relay_marker`: `state == "pending"` → `_handle_event(event)` (markers are not
counted in `relay_off`). Note: out.log is compact JSON (`"type":"result"`), our stdin lines use
`json.dumps` default separators (`{"type": "control_response"`).
**Frontend (`chat.js`):** `stuckEl` in the status line (Interrupt → `interrupt()`; Restart Claude
→ confirm, drop `echoes`, `restart()`), shown when online, not watching, (phase work or queued
messages) and no event for `STUCK_MS = 60000`; CSS `.cstatus .stuck`.
**Tests:** test_chat_relay `test_reopened_while_claude_waits_for_an_answer_asks_again` (fake
Claude that asks and waits; fails without the fix), chat_test "stuck chat: …".

## 23. Claude's questions step by step (like Claude Code) — v1.30.0 · `6385761`
**User request:** AskUserQuestion with several questions showed them all at once, one under
the other; Claude Code shows them in steps and you can go back and forth.
**Frontend (`chat.js` `P.questionCard`):** state per question `{sel, other}`, `cur` step;
with >1 question: `.q-steps` bar (a `.q-step` per question = header or Q1…, ✓ class `ok`
when answered, `on` = current) + last step "Submit" = `.q-review` (a `.q-row` per question
with its answer, `missing` if none, click → that step). Only the current `.q-block` is
visible. Actions: `.q-back` (hidden for one question), `.q-next` (Next › / Answer on the last
step), Skip. Single choice click → next step (or submit on the last / only question); multi
stays; Enter in "Other" moves on. Submit with an unanswered one → toast + jump to it. Keys on
the card (not inside inputs): ←/→ steps, 1–9 picks option (`.q-num` shown before labels).
`closePerm`: also disables `.q-step, .q-row`; for `.q-card` removes steps/review/count and
un-hides every block so the history shows all questions. Answer format unchanged
(`{answers: {question: "a, b"}}`).
**CSS:** `.q-num .q-count .q-steps .q-step(.ok/.on) .q-review .q-row(.missing) .q-row-q`;
touch: `.q-step` min-height 32px.
**Tests:** chat_test "several questions: one step at a time…", "…submitting with one unanswered
goes to it".

## 24. Chat box on phones: one chip for mode / model / effort — v1.30.1 · `a687a06`
**User bug (phone screenshot):** the composer bar (mode, model, effort selects, +, history, new,
send) was wider than the phone; the send button was pushed off screen.
**Frontend (`chat.js`):** `this.optsBtn` (`.cb-opts`) in `.cbar` after the three selects;
`P.paintOpts()` fills it (`.o-mode .o-model .o-effort .o-car`, class `m-<mode>` from
`modeSel.value`), called on each select change, `setMode`, `setModelValue`, state load, `_effort`.
`P.optsMenu()`: `SW.showMenu` with headers Mode / Model / Effort, current one "✓ ", action sets
the select and sends `{t:'mode'|'model'|'effort', …}` like the selects do; then moves the menu
up so it opens above the chip.
**CSS:** `.cb-opts` hidden by default; `body.compact`: selects hidden, chip shown (pill, 34px,
ellipsis), `.grow` may shrink to 0, send/stop/links/clip `flex: none`; ≤380px hides effort in the
chip. `.menu` got `max-height: calc(100vh - 8px); overflow-y: auto`.
**Tests:** chat_test "phone: one chip for mode / model / effort…".

## 25. Rename a project; closing a working chat keeps it running / never stops it for another device — v1.31.0 · `aa8f053`
**User asks:** (1) a project in the list could not be renamed. (2) A chat ran on the laptop; the
user opened it on the tablet too and wanted to just close it there — the only option was
"close and stop", which stopped Claude for the laptop as well.
**Rename (server):** `Store.set_title(project, title)` → `data.projects[name].title` (spaces
collapsed, ≤80, equal to the name → ""); `remove_manual` drops it. `merge_projects` adds
`p.title` and sorts by `title || name`. Route `POST title/<project>` `{title}` → `{title}`.
The real name never changes (Mutagen session, tabs, settings, cost, activity are keyed by it).
**Rename (frontend `app.js`):** `pTitle(p)`, `renameProject(p)` (promptDlg) — project ⋯ menu
"Rename…" before "Colour…"; sidebar `.proj-name` shows `pTitle(p)` (dir=auto), filter matches
name and title, tooltip gets "name: <real name>"; Claude sessions dialog `pname()` uses it.
**Close (frontend):** `closeTab`: a chat that is busy (not watching, not forced) opens a modal
"Claude is still working" with Cancel / Stop it (`tab.interrupt()`, then close after 400 ms) /
Close tab, keep working (`removeTab(tab, 'keep')` → `DELETE sessions/<id>?keep=1`).
**Close (server):** `App.close_session(sid, keep)` — keep + ChatSession → `kill(remote=False)`
(Claude finishes on the server; idle reaper later). Relay (`CHAT_RELAY_PY`): every attached
relay (start/attach, not replay) creates `clients/<own pid>` in the chat folder, removed on
exit (`leave()`); marker carries `"pid"`; `others(skip)` counts live client pids (cmdline has
`_sw_relay` when /proc exists; stale files removed). In-band `{"type": "_sw_relay_kill"}`
kills Claude only if `others()` is 0; new `{"type": "_sw_relay_stop"}` always kills. `relay kill
KEY SKIP` (SKIP = closing tab's relay pid, -1 = force) leaves everything alone while others are
attached. `chat_relay_command` now passes the offset for kill too. ChatSession: `relay_pid` from
the marker; `_stop_remote(proc, key, force)`; `restart()` forces (Restart really restarts),
`restart(fresh=True)` (New chat in the tab) does not.
**Tests:** test_chat_relay "closing on one device keeps claude for the other", "restart stops
claude even when another device has it"; test_gui_server `test_project_title`; app_test
"a project can be renamed…", "closing a working chat: close only the tab, or stop it".

## 26. Tablet: drag the sidebar edge and section bars with a finger — v1.31.1 · `4d09214`
**User bug:** on the tablet the sidebar could not be made wider/narrower by touch.
**Cause:** `#resizer` (sidebar) and `.gutter` (split bars) listened to mousedown/mousemove/
mouseup only, and are 3 px wide.
**Frontend (`app.js`):** `onDrag(el, start)` — pointerdown (main button only, preventDefault),
`start(e)` returns `{move(e), up()}`; window pointermove/pointerup/pointercancel filtered by
the starting `pointerId`, removed on up. Used by the sidebar resizer IIFE and `gutter()`.
**CSS:** `#resizer` and `.gutter` get `position: relative; touch-action: none`; in
`@media (pointer: coarse)` a `::before` grip 10 px each side (h) / above-below (v), and the
accent colour while dragging.
**Tests:** app_test "sidebar width can be dragged with a finger…"; fake DOM got
`window.removeEventListener`.

## 27. Not synced, per project (edit the Mutagen ignore list) — v1.32.0
**User:** "node_modules is copied from my laptop to the server; I want to set what is not
copied/synced between local and server." Project ⋯ → **Not synced…** (also Sync details →
"not synced … Edit…"): a textarea, one pattern per line (`node_modules` anywhere, `/dist`
only at the top, `*.log`), **Add defaults** appends the script's DEFAULT_IGNORES that are
missing, **Save** restarts the project's sync. Copies made before stay on both sides.

**Why it happened:** the ignore list was only set when the sync was created (DEFAULT_IGNORES
+ extras asked in the terminal wizard); sessions made by hand / older versions had none, and
there was no way to change it later.

**Script (`simabworkspace.sh`):**
- `ignore_set [name] [list|--default|-]` (command `simabworkspace ignore NAME LIST`): reads the
  session (same alpha/beta-side logic as `git_toggle`), tidies the list (split on , and
  newlines, trim, drop empties/repeats, keep order), "No change." when equal, else
  `wait_sync flush` → `mutagen sync terminate` → `create_session` with the new list and the
  same git setting; on failure recreates with the old list.
- `create_session` passes `--ignore` only when the list is non-empty
  (`${ign[@]+"${ign[@]}"}` — safe under `set -u` on bash 3).
- `git_toggle` / `move_project` no longer replace an empty list with DEFAULT_IGNORES (an
  intentionally empty list stays empty).

**Server (`gui/server.py`):** `default_ignores()` reads `DEFAULT_IGNORES="…"` from the script
(fallback `FALLBACK_IGNORES`); `sync_details()` returns `defaultIgnores`;
`App.set_ignores(name, list)` validates (≤200 items, no commas/control chars, ≤300 chars,
dedup) and runs `run_script(["ignore", name, csv], timeout=900)`; route
`POST /api/sync/<name>/ignores {ignores:[…]}` (web: blocked via `("POST","sync")`).

**UI (`app.js`):** `ignoresDialog(p)`, menu entry `Not synced…` after "Stop syncing .git",
link `.ign-edit` in the Sync details "not synced" row.

**Gotcha:** the script sends mutagen/create output to /dev/null, so bash test stubs must
write to stderr.

**Tests:** `BashMoveAndInstall.test_ignore_*`, `test_create_session_ignores_flag`,
`SyncDetailsAndConflicts.test_set_ignores_runs_the_script`, JS `not synced: edit the list…`,
`sync details: Edit… opens the not-synced list`.

### 27b. Delete copies already there (server / this machine) — v1.32.0
**User:** "if I take a folder out of the sync, can I also delete it on the server?" — both
sides asked for. Save in **Not synced…** with new entries → step 2 lists, per side, what those
new entries already name (path, size, total, "N found"; up to 30 shown) with two unticked
checkboxes **Delete them on the server** / **Delete them on this machine**; Save becomes
**Save and delete** (danger) when one is ticked; **Back** returns to the list. Removing entries
only, or nothing found → saves at once.

**Server:** `PRUNE_PY` (section `# ---- prune`), exec'd locally / `python3 -c` over SSH via
`prune_call(app, project, where, op, patterns, paths)`. `prune_compile`/`prune_match`: no "/" →
by name at any level; "/x" or "a/b" → from the top; trailing "/" → folders only; `*`,`?`,`[..]`
in a name, `**` across folders; "!"/"#" skipped. `prune_find` never enters `.git`, never
follows links, stops a matched folder (counts its size), caps 500 items / 400k entries
(`truncated`). `prune_delete` re-finds and deletes only the intersection with the paths the
user saw; realpath of the parent must be inside the root; links unlinked, folders rmtree'd.
`App.ignores_preview(name, list)` → `{added, server, local}` (per-side `error` if
unreachable); route `POST /api/sync/<name>/ignores/preview`. `App.set_ignores(name, list,
delete={"server":[…],"local":[…]})` deletes **only after** the script recreated the session
(otherwise Mutagen would copy the deletion to the other side) and only for *newly added*
patterns; returns `deleted: {side: {deleted, errors}}`; activity `sync-prune`.

**UI:** `ignoresDialog` steps 1/2, CSS `.ign-side`, `.ign-list`; reuses `.check`.

**Tests:** `PruneScript.*` (patterns, delete only listed+matching, links, `python3 -c`),
`SyncDetailsAndConflicts.test_preview_and_delete_only_what_is_new_and_ticked`, JS
`not synced: edit the list…` (step 2 + tick) and `not synced: removing an entry saves at once…`.
Fake DOM: read `type` with `getAttribute`, fire events with `el.dispatch('change')`.

## 28. Stars — starred commands (Ctrl+Shift+P) and project ⋯ menu entries come first — v1.33.0
**User:** "I mostly use a few items; let me star commands in Ctrl+Shift+P so they show on top
every time, and entries of the ⋯ menu too."

**What the user sees:** a ☆ at the right of every palette row (not on open-tab rows) and of
every project ⋯ menu entry; faint/hidden until hover on desktop, always visible on touch;
★ (amber) when starred. Clicking the star toggles it without running the entry; palette
stays open (focus back to the input), menu is shown again in place. Palette: starred hits
first (usual order), also while filtering, a thin line after the last starred. ⋯ menu:
a "Starred" section on top, then a line, then the usual menu without those entries. Menu
stars are per entry kind (one star → in every project's menu); palette stars are per
command (project name is part of it).

**Settings:** new list setting `starred` (DEFAULT_SETTINGS); `Store.update_settings` accepts
list defaults: list of str, trimmed, ≤200 chars, dedup, ≤300. Keys: `cmd:<id|label>` and
`menu:<id|label>`. Entries whose label changes got a stable `id`: palette tunnel
(`<p>: tunnel <name>`), run command (`<p>: command <id>`), switch branch; menu `Sync details…`,
`Pause / resume sync`, `.git sync`.

**UI (`app.js`):** `starredList/isStarred/toggleStar/starBtn/starKey/starrable` (section
`// ---- stars`, next to menus); `showMenu(x, y, items, opts)` / `menuAt(btn, items, opts)` with
`opts.star = 'menu'` (only `projectMenu` uses it); palette `render()` sorts. Star glyph is
drawn by CSS `::before` so `textContent` of entries is unchanged (tests and lookups by label);
`.star`, `.star.on`, `.star.none`, `.palette .res.last-star`; menus with stars always render
the `.k` span (keeps the star at the right edge).

**Gotchas:** a star `<span>` inside the menu `<button>`: stopPropagation on click and
mousedown. JS tests: `openPalette` refuses while `modalStack` has entries — close earlier
dialogs with Escape (`dispatchEvent({type:'keydown', key:'Escape'})`), not by emptying
`#modal-root`.

**Tests:** `test_starred_setting`; JS `stars: a starred project-menu entry comes first…`,
`stars: starred commands come first in Ctrl+Shift+P…`.

### 28b. Stars: drag to reorder — v1.33.1
**User:** "I can't move the starred items up and down with drag and drop."

**What the user sees:** with 2+ starred entries, starred rows (palette rows / ⋯ menu "Starred"
block) get a ⠿ grip on the left. Mouse: press anywhere on the row and drag (5 px threshold,
so a plain click still runs it); finger/pen: drag only by the grip (`touch-action: none`), so
the list still scrolls. The row is moved live; on release the order is saved and the
list/menu re-rendered. The click that ends a drag is ignored (`justDragged()`, 400 ms).

**Code (`app.js`, `// ---- stars`):** starred entries are now shown in the order of the
`starred` list (`starSort(prefix, items)`), not the menu's own order. `setStarOrder(keys)`
writes the new order of the shown keys into the slots those keys had in the full list (other
stars — e.g. palette vs menu, other projects — keep their places), POSTs only on change.
`dragStar(row, box, done)` — window pointermove/pointerup/pointercancel filtered by
`pointerId`, target row found by `getBoundingClientRect` of the `.starred` siblings,
`box.insertBefore(row, before ? r : r.nextSibling)`; rows carry `data-star=<key>`.
CSS: `.grip` (glyph via `::before`), `.starred.dragging`, `body.star-drag` (grabbing cursor,
no text selection), `.starred { user-select: none }`.

**Gotcha (tests):** the 400 ms click guard swallows the next test's click if it runs right
after a drag test — wait 450 ms at the end of drag tests. Fake DOM: give rows their own
`getBoundingClientRect`.

**Tests:** JS `stars: drag starred menu entries to reorder…`, `stars: a dragged order in
Ctrl+Shift+P is kept, other stars keep their places`.

---

## 29. Rail (activity bar) — v1.34.0
**User:** sidebar footer buttons replaced by a vertical rail on the left beside the projects
(like VS Code's activity bar); shows Terminal, Claude, Files, Search, History, Usage, Menu.

**What the user sees:** a 54 px column on the far left with icon+label buttons; on phones it
becomes a horizontal row along the bottom of the open drawer. The workspace button (`sb-remote`)
sits at the top (hidden until a Simab Cloud workspace connects). Sidebar drag now measures from
the sidebar's own left edge, not the window edge.

**Code (`index.html`):** removed `<footer class="side-foot">` / `.fbtn`; added `<nav id="rail">`
before `<aside id="sidebar">`. **`app.css`:** removed `.side-foot`, `.fbtn`, `.statusbar`,
`--sbar`; added `.rail`, `.rbtn`, `.rail-ws`, compact/phone overrides.
**`app.js`:** `setRemote()` renders first-letter avatar + live dot; `showStatusbar()` shows
`#sb-remote` instead of a bar; `serverTerminal()` and `serverFiles()` functions; bindings for
`btn-terminal`, `btn-files`, `sb-remote`; sidebar drag fix (`e.clientX - sidebar.left`).

**Tests:** `app_test.js` checks for `.rail` and `.rbtn` elements.

---

## 30. Files panel in the sidebar — v1.34.0
**User:** a "Files" section in the sidebar shows the active project's file tree. When you
drag files from the OS and drop them onto a folder, they are uploaded to the server.

**What the user sees:** below the projects list a collapsible "Files" section appears when a
project tab is active; it shows the file tree (folders expand lazily, git marks); click a file
→ opens a full Files tab; drag a file from the OS onto any folder → uploads it and refreshes.

**Code (`index.html`):** `<div id="side-files">` between `#projects` and `#server-stats`.
**`app.css`:** `.side-files`, `.side-sec-head`, `.sf-row`, `.drop-over` etc.
**`app.js`:** `activate()` calls `sideFilesPanel.onActivate(tab)`; init creates
`window.sideFilesPanel = new window.SideFilesPanel()`.
**`files.js`:** `SideFilesPanel` class — `onActivate`, `_load`, `_loadGit`, `_toggle`,
`_render`, `_upload` (POST `/api/fs/<project>/upload?path=…&name=…`).
**`server.py`:** `fs_upload_call(app, project, query, data)` and
`POST /api/fs/<name>/upload` route (before the generic POST fs route); also `upload` op in
`FS_PY` for remote side.

**Gotcha:** upload route must be registered before the generic `POST /api/fs/<name>/<op>`
route, or the path is consumed as op=upload without the right handler.

**Tests:** `test_files.py` upload test.

---

## 31. Claude names the conversation (tab title) — v1.35.0
**User:** "in the VS Code extension Claude itself names each session; here I don't see that
name and I lose my sessions" → the chat tab now shows Claude's own title, like VS Code.

**What the user sees:** a new chat tab starts as `Claude · <project>`; a few seconds after the
first message it becomes Claude's name for the conversation (e.g. "Login page focus on mobile
Safari"). Resumed / restored chats show that name at once. Renaming a chat tab renames the
conversation in Claude too (`/rename` in Claude renames the tab). The Sessions/History lists use
the same name (user's rename wins over Claude's).

**How (the VS Code extension's protocol):** stream-json control requests —
`{"subtype":"generate_session_title","description":<first prompt>,"persist":true}` → response
`{"title": "..."}` and Claude writes `{"type":"ai-title","aiTitle":…}` into the transcript;
`{"subtype":"rename_session","title":…,"source":"host","session_id":…}` writes
`{"type":"custom-title","customTitle":…}` and emits `{"type":"system","subtype":"session_title_changed","title":…}`.
Sessions started with `-p`/SDK (our chats, `entrypoint: sdk-cli`) never get an ai-title on their
own — the client must ask. The extension asks on the first message, retries on the next ones up
to 3 times while no title came back, never for a conversation that already has one.

**Code (`server.py`):** `CHAT_NAMED`, `TITLE_TRIES`, `clean_title()`; `ChatSession`:
`_ask_title()` after each sent message (skips `/commands`, uses `title_hint` = the first
prompt of an old untitled conversation), `set_title()` (broadcast `{"t":"title"}` +
`on_change` so the tab list keeps it), `rename()` / `_send_rename()` (`rename_later` when Claude
is not running, sent after `initialize`), handles `session_title_changed` (not shown);
`spec["named"]` = `ai`|`custom` (kept by `build_chat` for restored tabs); new chat (restart
fresh) resets the name. `App.rename()` calls `ChatSession.rename()`. `REMOTE_HISTORY_PY` returns
`title`, `custom`, `first`; `REMOTE_LIST_PY` prefers custom-title over ai-title.
**`chat.js`:** ws message `t:'title'` → `info.title`, `applyInfo()`, `SW.renderTitle()`
(exported from app.js).

**Tests:** `ChatProtocol` title tests + `TranscriptTitles` (test_gui_server.py; the fake Claude
answers generate_session_title / rename_session), chat_test.js "the tab shows the name…".

---

## 32. Tablet: the message box of inactive chats hides — v1.35.0
**User:** "on the laptop the chat box of tabs I'm not in hides, on my Android tablet it does
not — fix it in the web version too."

**Cause:** `ChatTab.isPresent()` returned true for every touch screen (`this.touch`).
**Now:** phones (`body.compact`, one section) still never hide it; on touch screens only the
active chat keeps its box (hover is ignored — a tap leaves an emulated `mouseenter`); a
`pointerdown` on the chat pane re-checks at once so the box is back right after the tap.
**Tests:** chat_test.js "the message box hides after 3 seconds away…".

---

## 33. Run commands: Browse… for the folder, Suggest on the server, "Server" shown in the web — v1.35.1
**User:** "in the web it is not clear the command runs on the server; Suggest says not supported
in the web" + "put a Browse next to the folder field so I can pick among the server folders".

**Now:**
- Run commands editor: the folder field has **Browse…** (`pickCmdFolder(p, rel, done)` in
  app.js): `GET browse?path=<p.remote>` gives the project's real path (root), then
  `serverFolderDialog` starts at root/rel; the picked folder is stored relative to the root
  ("" = root); outside the project → toast "Pick a folder inside the project". Disabled when the
  project has no server folder (`hasRemote`).
- Web: the Local/Server select is shown **disabled on "Server"** (was hidden), the help text says
  commands run on the server, ▶ rows' tooltip says "runs on the server / on this computer".
  New rows default to server in the web or when there is no local copy.
- **Suggest**: `suggestions()` became the script `SUGGEST_PY` (exec'd locally, `_SUGGEST`
  namespace; `python3 -c` on the server via `remote_python`). `project_suggestions(app, p)`:
  local copy (installed app) → local; else server folder → every suggestion `where: server`.
  `("GET","suggest")` removed from `WEB_BLOCKED`.

**CSS:** `.cmd-edit .cwd-browse { flex: none }`, disabled select keeps full opacity.
**Tests:** `Suggestions.test_read_from_the_server_folder` (test_gui_server.py), web_test.js
"run commands: run on the server, suggested from the server folder, folder picked on the server".
**Commit:** a2c2936

---

## 34. Chat connection state is clear; a chat survives an app restart — v1.35.2
**User (phone screenshot):** after the web service restarted, the chat said "Connection lost —
Reconnecting…" while the status line still counted "running · quiet for 2m", and the message
box stayed active — "I can't tell if it is connected or working".

**Causes:** (1) behind ArvanCloud the phone's WebSocket stayed "open" after the origin closed it —
the browser never fired `onclose`, nothing ever pinged; (2) after a restart the session id is
gone and the tab only said "no longer running"; (3) `_reconnect` (server's ssh to Claude
dropped) only added a line, the phase stayed "working"; (4) on narrow screens `.st-extra`
(nowrap) squeezed `.st-text` to zero width.

**Now:**
- `heartbeat()` in app.js (every 2 s + on visibilitychange/online, exported `SW.heartbeat`):
  a tab with nothing received for 15 s sends `{"t":"p"}` (server already answers `{"t":"p"}`
  for chat and terminal sockets); no message within 10 s after the ping → `dropWs(t)` closes it
  and calls the old `onclose` (the normal reconnect). Tabs keep `lastRx` / `pingAt`.
- ChatTab `reopen()`: session missing from `GET state` → `POST sessions {kind:'chat', project,
  resume: sessionId, relay: spec.relay, title, win}` → rebinds the same tab (`id`, `info`,
  `SW.saveLayout()`), connects; 4xx → ended ("not running"), 5xx/network → retry in 3 s.
- `renderStatus`: conn text `no connection — reconnecting…` / `not running`; `.chat-composer.offline`
  (box dimmed, `sendBtn.disabled`); `submit()` refuses while offline (toast, text kept) — checks
  moved before the turn counters reset.
- `_reconnect` → phase "reconnecting to Claude on the server…"; `_reconnected` restores it.
- CSS: `.cstatus .st-text { flex: 0 0 auto; max-width: 65% }`, `.st-extra` shrinks with ellipsis,
  `.stuck { flex: none }`, `.chat-composer.offline .cbox { opacity: .5 }`.

**Tests:** chat_test.js "no connection: the box says so; after an app restart…", "a new chat with
no conversation yet just ends…"; web_test.js "a connection that died silently… noticed by a ping".
**Commit:** 38d5a86

---

## 35. A restart keeps the tabs (chat, Files, Changes) — v1.36.0
**Why:** restarting the web service (or an update) dropped every tab; chats said "no longer running".
**Server:** `App._save_live()` (called first in `shutdown_sessions`, once per App) stores
`db["live"] = {at, tabs:[{id, win, title, spec}]}` for kinds `LIVE_KINDS = chat|files|changes`
(chats only with a conversation id). `App.restore_live(wait=False)` (local `serve()` after
start; web `WebGate._app()` when the workspace is first used): consumes the record; installed
app only if younger than `LIVE_MAX_AGE` 600 s, web always; runs `_restore_one` in a thread →
`_create_session(body, sid=<old id>, ready=True)` (chat: resume + relay + mode/model/effort/named,
or watch), sets `win`. `_restored` Event: `state()`, `tabs()`, `get()` (only for a missing id) and
`_create_session` wait for it (60 s) so a reconnecting browser never gets "gone".
**Tests:** test_extra_windows.py `TabsSurviveARestart` (note: that file has its own `load_tests` —
add new classes there!). Commit 7883cbf.

## 36. Browser script errors → app log — v1.36.0
`reportClientError(msg, where, stack)` in app.js (window error, unhandledrejection without
`status`, ChatTab.reportError via `SW.reportError`): each message once per page, max 20 →
`POST client-error {message, where, stack, page, ua, size}`. Server `App.client_error`: max 30/min,
one line `CLIENT ERROR [user@host] msg @ where | size | ua` + stack (log_line → gui.log / journal).
Tests: `HttpServer.test_browser_errors_go_to_the_log`, web_test "a script error…". Commit fd68b73.

## 37. Phone notifications (Web Push) — v1.36.0, web version only
**User sees:** Settings → "Notifications on this device" Turn on / Test / Turn off; when Claude
finishes a turn or asks permission/a question and no page of the workspace is on screen, the
phone shows "Claude finished · <chat name>"; a tap opens that chat.
**Crypto:** stdlib has no EC → pure-Python P-256 (`_ec_add`, `_ec_mul`, `p256_public`,
`es256_sign`, `es256_verify`), VAPID JWT ES256 (`Pusher.auth`: aud = push origin, exp 12 h, sub =
repo URL). Key in `<web root>/vapid.json` (0600). Checked against openssl and live FCM (bad JWT →
403, valid JWT + dead token → 410). **No payload** (would need ECDH+AES-GCM): SW `push` event →
`POST /api/push/pending {endpoint}` (POST because GET from a SW has no Origin header and the gate
wants one) → shows the messages this endpoint has not seen (`seen` seq per subscription).
**Server:** `PUSH_HOSTS` allow-list (`push_endpoint_ok`, no SSRF), subs in `db["push"]` (max 10),
`App.push_notify(sess, kind, detail)` ← `ChatSession.on_notify` (`_notify`: skipped within 3 s of a
relay (re)attach = replay; "done" only if the turn was seen busy; a question once per request_id);
skipped if `last_visible` < 8 s (`GET tabs?vis=1` from visible pages every 4 s); 404/410 → sub
removed. Routes `GET push`, `POST push`, `push/remove`, `push/pending`, `push/test`.
**Client:** `pushRow()`, `pushEnable/Disable`, sw.js `push` + `notificationclick` (postMessage
`open-tab` or `/#open=<id>`), CACHE simab-shell-3. iPhone: only from an installed (Home Screen) app.
**Tests:** tests/test_push.py. Commit cd61d3b.

## 38. Two-step sign-in (TOTP) and signed-in devices — v1.36.0, web
`totp_code(secret, step)` RFC 6238 (SHA1, 6 digits, 30 s; vectors tested). Table `web_totp(ws,
secret, enabled, last_step)`; `web_sessions` gained `ua`, `created` (ALTER TABLE, ignored if there).
`WebGate.login(ip, body, ua)`: after the password, if on → `NeedCode` (401 + `{code: true}`) without
code / wrong code (counted as a failure); a code works once (`last_step`), ±1 step. Setup:
`POST /api/account/totp/setup` → `{secret, uri}` (otpauth link + key shown, no QR); `POST
/api/account/totp {code, on}` enables (only with a right code) / disables. Devices: `GET /api/account`
→ `{totp, devices:[{id (hash prefix 16), ip, device: ua_label(), created, last, current}]}`, `POST
/api/account/signout {id | "others"}` (never the current one). Handler `_account()` in the web
dispatch. Login form: code box appears on `code: true`, password kept.
Tests: `WebTwoStep` (test_docker_tunnels_usage.py), web_test login. Commit 801a4b3.

## 39. Run commands: shared .simab.json, last result, printed address — v1.36.0
- `clean_commands()` (module level, was Store.set_commands body). `.simab.json` in the project
  root: `SHARED_PY` read/write (keeps other keys; local copy via `python3 -I -c`, else on the server
  via `remote_python`); `shared_clean` skips bad entries, id = `shared_id` (s + sha1(name\0cmd)[:9]),
  `shared: true`. `App.shared_commands(p)` from a 30 s cache, refreshed in a background thread
  (`invalidate()` when changed); `App.command(project, id)` = own or shared; `App.set_commands`
  splits rows by `shared`. `create_session` strips client `_cmd`, sets the resolved one;
  `build_spec` uses `spec["_cmd"]`. Web: shared rows keep their `where`.
- Client: editor checkbox "shared with the project (.simab.json)", ⇄ in the tag; `lastRun()` →
  ✓ / ✗code next to the command; `Tab.scanUrl` on run output (`URL_RE` localhost/127.0.0.1/0.0.0.0)
  → `.urlbar` Open ↗ (local) / "Forward to this computer…" (`tunnelsDialog(p, pre)`, server,
  installed app); ↗ next to a running local command.
Tests: `SharedRunCommands` (test_extra_windows.py), app_test "run commands: the address…". Commit b673ff7.

## 40. Changes tab + "N files changed" after a Claude turn + Ctrl+P — v1.36.0
- `FilesSession(…, kind="changes")`, `create_session` branch for kind changes; `GitRepo.discard(files)`
  (status-checked: tracked → `checkout HEAD --`, added → `rm -f`, untracked → `clean -f`; conflicts
  refused) + route `POST git/<p>/discard`.
- `ChangesTab` in files.js (isFiles + isChanges): list of changed files per repo with checkboxes,
  diff on the right (`SW.diffEl`), Open / Ask Claude / Discard, commit only ticked files (files=null
  when all of a repo), pull/push, `focusOn` (absolute paths matched by suffix). Opened from ⋯
  "Changes — review, commit", palette, the Files tab ⎇ button, chat line. openSession reuses it.
- chat.js: `toolCard` remembers Write/Edit/MultiEdit/NotebookEdit paths in `turnFiles`;
  `turnFilesLine()` after the result line: "N files changed: names… Review changes".
- Ctrl+P (`quickOpen`, `projectFiles` cache 30 s, `fileScore`): not when the active tab is a
  terminal (shell's previous-command key); palette "Go to file…"; opens it in the Files tab.
Tests: `GitFlow.test_discard_changes`, `test_changes_tab_is_kept_too`, app_test "Changes tab…",
"Ctrl+P…", chat_test "after a turn…". Commit 9a5a33e.

## 41. Changes tab: commit history + per-hunk staging — v1.37.0
- `ChangesTab` mode toggle ("Changes" / "History" pills, `switchMode`); history mode: `fetchHistory`
  → `GET git/<p>/<repo>/log`, renders `ch-hist-row` rows; `showCommit` → `GET git/<p>/<repo>/show?hash=...`
  shows diff; Hunks toggle button in `show(x)` caches `_lastDiff`.
- Per-hunk: `diffHunksEl(diff, key)` parses unified diff into hunks with checkboxes (`ch-hunk`), tracks
  `pickedHunks`; `getHunkPatch(key, diff)` builds reduced patch from selected hunks; `commit()` sends
  `patches` dict for partially-selected files.
- `GitRepo.apply_cached(patch)`: `git apply --cached --whitespace=fix --recount` via stdin.
- `GitRepo.commit(message, files, patches=None)`: for each key in patches runs `apply_cached` then
  resets unneeded staged changes; route `POST git/<p>/<repo>/commit` passes `patches` from request body.
- CSS: `.ch-mode-toggle`, `.ch-hist-row`, `.ch-hist-state.push/.pull/.sync`, `.ch-hist-hash`,
  `.ch-hist-subj`, `.ch-hist-date`, `.ch-repo-row`, `.ch-repo-sel`, `.ch-hunk`, `.ch-hunk-head`,
  `.ch-hunk-box`, `.ch-hunk-off`, `.ch-hunks`.
Tests: `GitApplyCached` (3 tests), chat_test "commit history mode…". Commits 2ffdebd, 26c2b81.

## 42. Git dialog: discard selected files — v1.37.0
- `gitDialog`: `discard(files)` shows confirmation then calls `POST git/<p>/discard`; danger button
  `btns.discard`; `oncontextmenu` on file rows also triggers discard for that file; `setBusy` and
  `allBox` updated to sync discard button state.
Tests: covered by existing `GitFlow.test_discard_changes`. Commit 26c2b81.

## 43. Markdown incremental rendering during streaming — v1.37.0
- `text_delta` calls `liveMarkdown(el, text)` instead of `type(el, text)`.
- `P.liveMarkdown`: accumulates `el._fullText`, throttled 80 ms `setTimeout` re-renders
  `markdown(el._fullText)` into element; `SWChat.instant` bypasses the timer.
- `P.flushTyping`: handles `_mdTimer`/`_fullText` flush in addition to `_pending`/`_timer`.
- `onAssistant` condition: includes `draft._mdTimer`.
Tests: chat_test "text is typed out live…". Commit aea4f58.

## 44. Chat: single send/stop button; sidebar cleanup — v1.37.0
- `actionBtn` replaces separate `sendBtn` + `stopBtn`; `_stopMode` flag; `_updateActionBtn()` called
  from `setBusy()` and `ta` input: shows ■ (stopbtn class) when `busy && !ta.value.trim()`, else
  shows ↑ (send class).
- Sidebar project row: removed open-tab count badge (was `h('span', { class: 'count' }, ...)`).
Tests: chat_test sendBtn → actionBtn references updated. Commit aea4f58.

## 45. Skills Registry — v1.37.0
- `Store.skill_repos()` / `Store.set_skill_repos(repos)`: read/write `skillRepos` key in SQLite store.
- `SKILL_LIST_PY`, `SKILL_WRITE_PY`, `SKILL_DELETE_PY`: remote Python scripts for list / write / delete
  `.claude/skills/*.md` in a project's remote folder.
- `App.skill_repos()`, `App.set_skill_repos(repos)`: delegate to store; set_skill_repos validates list
  of `{url, name}` dicts (strips empties, truncates, caps at 50).
- `App.fetch_github_skills(repo_url)`: GitHub tree API → list of `{name, path, repo}` for `.md` files.
- `App.fetch_skill_content(repo_url, path)`: raw.githubusercontent.com download.
- `App.list_project_skills(name)`, `App.install_skill(name, skill_name, content)`,
  `App.uninstall_skill(name, skill_name)`: remote_python wrappers; install validates `.md`-only, no `/`.
- Routes (all under `parts[0] == "skills"`): GET/PUT `repos`, GET `list/<b64_url>`,
  GET/POST/DELETE `installed/<project>[/<skill>]`.
- `skillsDialog(p)` in app.js: two-column `wide` modal — left: repo add/remove + installed list;
  right: skill list with Install/Uninstall buttons. Accessed via "Skills…" in project `⋯` menu.
- CSS: `.sk-body`, `.sk-left/.sk-right`, `.sk-repos/.sk-skills/.sk-inst`, `.sk-repo-row.sel`,
  `.sk-skill-row`, `.sk-inst-row`, `.sk-empty`, `.sk-status.ok/.err`, `.sk-section-head`, `.sk-add-row`.
Tests: `SkillsRegistry` (5 tests). Commit TBD.

## 45. Sync progress: size-first format, items vs files — v1.38.0
- Progress bar format: `92% · 52.2 MB / 56.5 MB · 2096/8839 items` when bytes available;
  `92% · 2096/8839 items` otherwise. Bytes come first (more accurate); "items" because folders
  are counted alongside files.

## 46. Sync: reconnect button + disconnect toast — v1.38.0
- `syncDetails`: shows "Reconnect" (calls `mutagen sync resume`) instead of "Sync now" when
  `d.state === 'err'`; adds a hint line explaining the button.
- `refreshProjects`: fires one error toast when sync transitions from non-err to err state.
  State tracked in `S.syncStates`.

## 47. Project sidebar: drag-drop reorder — v1.38.0
- `Store.project_order()` / `store.set_project_order(order)`: reads/writes `"projectOrder"` list in db.
- `App.projects()`: applies saved order after `merge_projects` (by sorting with `idx` map).
- Route `PUT projects/order`: saves new order and invalidates cache.
- `projEl`: `el.dataset.proj = p.name`; `proj-head` gets `draggable="true"`.
- `setupProjDrag(root)`: event delegation on `#projects`; dragstart/dragend/dragover/dragleave/drop;
  optimistic `S.projects` reorder + `renderProjects()` before API call.
- CSS: `.proj.dragging` (opacity .4), `.proj.drop-before`/`.proj.drop-after` (box-shadow accent line).

## 48. Add project: "Not synced" list in the dialog — after v1.38.0
**User:** Add project → From the server / From this machine now shows a "Not synced" box
(one pattern per line), pre-filled with the default ignores; edit it before the first
sync so e.g. `node_modules` is never uploaded. (Before, the window always used the
defaults and the list could only be changed afterwards in ⋯ → Not synced….)
- Script: `add-local` / `add-server` take `--ignores LIST` (comma separated; replaces
  `DEFAULT_IGNORES`; `--ignores ""` = sync everything). Given → no "extra patterns" question.
- `App.add_project`: body `ignores` (list, optional) → `_clean_ignores` → `--ignores a,b`.
- `App.state()` returns `defaultIgnores` (`default_ignores()`); client keeps `S.defaultIgnores`.
- `addManualProject`: textarea `ign` next to the .git checkbox (`gitRow()` now returns a list,
  forms use `.concat(gitRow())`); POST sends `ignores` split on newline/comma.
- Tests: `BashAddLocal.test_upload_creates_remote_folder_and_sync` (defaults / given / empty),
  `test_add_project_runs_the_script_without_questions`, JS add-project tests check `ignores`.

## 49. Sync progress: the whole transfer, not the current file + time left — after v1.38.0
**User:** the bar showed `25% · 101.9 MB / 405.8 MB · 7/15269 items` — percent and sizes were
of the ONE file being copied (Mutagen `stagingProgress.receivedSize/expectedSize`), so there was
no idea how much of the whole project was left.
- `sync_progress(session, now=None)`: picks the endpoint (`alpha`/`beta`) that has
  `stagingProgress` = receiver; the other = sender. Bytes so far = `totalReceivedSize`
  (Mutagen 0.18; whole cycle). Total = sender `totalFileSize` − receiver `totalFileSize`,
  never less than `got + (expectedSize − receivedSize)`. Percent capped at 99 until all files.
  No `totalReceivedSize` (old Mutagen) → percent by files only, bytes 0.
- Time left: module `_RATE[session id] = [(t, bytes)]`, last 60 s, speed = Δbytes/Δt (≥5 s) →
  `eta` seconds (or null).
- Client `progressLabel(pr)` / `fmtEta(sec)` used by the sidebar bar and Sync details:
  `25% · 200 MB / 800 MB · 5 min left · 7/15269 items`.
- Tests: `test_transfer_progress` (upload, download, ETA, lower bound), JS progress test.

## 50. Files: drag-and-drop upload fixed — after v1.39.0 (commit aa4cfad)
**User:** dropping a file from the computer on a folder in the Files tab said "Uploading" twice,
then `TypeError: SW.token is not a function (files.js:557)`; nothing uploaded. Sometimes no error
and still nothing.
- Causes: `SW.token` is a string (FilesTab called `SW.token()`); FilesTab sent no `X-SW: 1`
  (web version answers 403); the row `drop` bubbled to the tree's `drop` (its check
  `ev.currentTarget === self.tree` was always true) → every file sent twice, the second to the
  project root. Same bubbling in the sidebar file panel. A dropped folder had no bytes and failed silently.
- Now one helper `uploadDropped(project, dataTransfer, folder)` in files.js for FilesTab
  and SideFilesPanel: files one after another, `body: file` (no FileReader), headers
  `X-Token` + `X-SW`, folders (`webkitGetAsEntry().isDirectory`) refused with a toast,
  > 50 MB refused before sending, one sticky "Uploading … to folder/…" toast removed at the end,
  then "Uploaded N files to folder/" and one error toast listing what failed.
  Row drops call `stopPropagation()`. Sidebar: dropping on a file row = into its folder.
- `toast()` returns its element; `opts.sticky` = no timeout.
- Tests: JS Files-tab test (drop on folder → 2 requests, X-SW, stopPropagation, folder refused, server error shown).

## 51. Add project: "First copy" — N connections at once — after v1.39.0 (commit aa4cfad)
**User:** the first upload/download of a project is very slow; wants to choose before syncing
how much goes at once.
- Mutagen has no parallelism: it sends one file after another over one connection.
- Dialog: select "First copy" (One by one (sync only) / 2 / 4 / 8 / 16 at once, default 4,
  kept in localStorage `sw-copy-streams`); POST add-project gets `streams`.
- Script: `add-server` / `add-local` take `--paused`; `create_session` 6th arg → `mutagen sync create --paused`.
- server.py section `fast first copy`: `COPY_LIST_PY` (PRUNE_PY matcher + `copy_list(root, patterns, git)`
  → files/links not ignored, VCS dirs skipped when git off), `copy_buckets(files, n)` (by size),
  `FastCopy` job: upload = Python `tarfile` `w|` into `ssh … "mkdir -p R && cd R && tar -xf -"`;
  download = `ssh … "cd R && tar -cf - --null -T -"` (list fed on stdin) → `tarfile` `r|` extract
  (`filter="data"`). Each stream its own ssh (no ControlMaster, `Compression=no`). Best effort:
  failures are listed, then `mutagen sync resume` always — Mutagen checks/copies the rest.
- `App.start_copy` (paths from the Mutagen session), marker file `<config>/copying/<name>`;
  `_copies_leftover()` on first `projects()` resumes sessions whose copy never finished (app closed).
  While copying, `projects()` shows sync `busy` / `copying ×N` with the job's progress (same
  shape as `sync_progress`); `sync_action` → 409 while copying. Activity `copy` line at the end.
- Tests: `tests/test_fast_copy.py` (real tar streams, ssh replaced by `sh -c`).

## 52. Tasks — your to-do list, kept on the server — v1.41.0 (commit 7d00dad)
**User:** a "Tasks" item in the sidebar; tasks stored on the server so the web version (or
anywhere) shows the same list; add, tick done, which project, priority, move up/down.
- Storage: NOT the app's SQLite (that is per laptop / per web user). `TASKS_PY` (server.py section
  `tasks`) runs on the server via `remote_python(app.conf, …)` with one JSON op on stdin, file
  `~/.config/simabworkspace/tasks.json` `{tasks:[{id,text,project,prio 1|2|3,done,at,doneAt}], rev}`,
  `fcntl.flock` on `tasks.json.lock`, atomic replace, `rev` +1 per change. Ops: list / add / update
  (text, project, prio, done) / delete / move (`before` | `after` id) / order (`ids` keep their slots,
  for Sort by priority) / clear (done ones, optional `project`). Answer = whole list + rev.
- `clean_task_op()` validates before anything goes to the server (ids `[0-9a-f]{12}`, text ≤1000,
  prio 1–3, unknown fields dropped). `App.tasks(op=None)`. Routes `GET tasks`, `POST tasks` (allowed on web).
- Tab: kind `tasks` = `FilesSession(sid, "", "Tasks", kind="tasks")`, in `LIVE_KINDS` (back after restart).
  `openSession` reuses an open Tasks tab; `kindMark` ✓.
- Frontend `gui/static/tasks.js` (`window.SWTasks = {TasksTab, open(project), openCount(project)}`), loaded
  after files.js, in sw.js SHELL (cache `simab-shell-4`). Tab has `isFiles` + `isTasks`.
  Optimistic: each change is drawn at once, ops go one after another (`chain`), the server's list
  replaces ours; answers with a lower rev are ignored; polls (15 s while visible, on activate) are
  skipped while an op is pending. Done tasks fold under "Done · N" (newest first) with Clear.
  Click text = edit (desktop), ⋯ menu = Edit / Done / Ask Claude / priority / Project… / Move up / down /
  top / Delete; drag rows on desktop. Filter select (All / No project / each project with open count,
  kept in localStorage `sw-tasks-filter`); new task's project = the filter's, else last picked.
  Ask Claude = new chat in the task's project, task text in the message box (not sent).
- Entry points: rail button `#btn-tasks` (with `.rcount` open count), project ⋯ "Tasks" (k = N open),
  new-tab menu, palette "Tasks — your to-do list" and "<project>: tasks". `SW.projectColor`, `SW.openTasks` exported.
- CSS `.tk-*` (touch: rows 40px, check hit area enlarged with `::after`).
- Tests: `tests/test_tasks.py` (script run for real with HOME = temp dir, 12 parallel adds lose nothing,
  validation, restart, HTTP routes; own `load_tests`), JS app_test "Tasks: …".

## 53. Tasks become a board — v1.42.0 (commit f8260c1)
**User:** the 1.41.0 list looked bad (inputs and selects stacked in the middle). Wants a + button
that opens a dialog, the tasks grouped by state — Backlog («فقط ساختمش»), To do («می‌خوام انجام بدم»),
In progress («دارم انجام می‌دم»), Done — and drag-and-drop between the states.
- Server (`TASKS_PY`): every task has `status` backlog|todo|doing|done (`done` bool kept = status=='done',
  `doneAt` set when it becomes done). Old lists get a status on read. `add`/`update` take `status`
  (`done` from old clients maps to done/todo); `move` takes an optional `status` + `before`/`after`
  (no ref = end of the array = end of that column). `clean_task_op` checks `TASK_STATUSES`.
  A column's order = the order of the whole array filtered by status.
- tasks.js rewritten: `.tk-top` (project filter as a round chip, "N open", `.tk-new` "+ New task"),
  `.tk-board` of four `.tk-col[data-status]` (header: dot, name, count, `+` adds into that column;
  Done has Clear), `.tk-card` (text clamped to 4 lines, High/Low pill, project chip with its colour, ⋯).
  Dialog via `SW.openModal` (exported now): textarea + Status / Project / Priority; edit adds Delete
  and Ask Claude. Enter saves (Shift+Enter new line; touch: button only).
- Drag: own pointer code, not HTML5 DnD (Android tablets): mouse = pointerdown + 5 px move, touch =
  hold 380 ms (vibrate) then touchmove with preventDefault (passive:false). `dragStart/dragMove/dragEnd`:
  faded card stays, `.tk-ghost` follows, `document.elementFromPoint` finds column/card, marks
  `.drop` / `.drop-before|after`, auto-scrolls board and column at the edges. The click after a drag is
  ignored (`justDragged`, 300 ms); polls/renders wait while dragging or while the dialog is open.
  Menu "Move to" a column puts the card on top there.
- Phones: one column per screen width, scroll-snap sideways.
- Tests: test_tasks `test_board_columns`, `test_lists_from_1_41_0_get_a_status`; JS "Tasks board: …"
  (stubs `document.elementFromPoint`).

## 54. Git lists only real repositories — v1.42.1 (commit 30284a0)
**User:** the Git dialog showed the project folder (avahesab-backend, "23") as a repository next to
its sub-repositories, but that folder has no git of its own.
- Discovery listed every folder holding a `.git` (dir or file). An empty/broken `.git` makes git use
  a repository further up; a stray `git init` with no commits in the project folder lists every
  sub-repository as an untracked file (the "23").
- `local_repo_ok(root, rel)`: `git -C dir rev-parse --show-toplevel` must equal the folder (realpath),
  else not a repository; then `rev-parse -q --verify HEAD` = has commits. `real_repos(found)` drops
  the root "" when it has no commits and other repositories exist. `REMOTE_FIND_REPOS` does the same
  in sh after find (prints `nohead:` before repos without commits); `git_repos` parses it.
- Tests: test_repositories_inside_a_project, ZshOnTheServer.test_server_folders_and_repos_and_files_with_zsh.

## 55. History shows Claude's conversation titles — v1.42.1 (commit deadaf1)
**User:** in History, Claude rows show only the typed prompt; wants the title Claude gave the
conversation, like in Claude sessions.
- Activity rows keep only `text` + `session`. `historyDialog` after loading `activity` calls
  `loadTitles()`: for each project (and home '') with prompt/chat/claude-tui rows that have a session
  (max 15 projects), `GET claude-sessions/<p>` (last 40 conversations, `title` = custom-title or
  ai-title) → `titles[id]`, re-render. Row: `.htext.titled` = `.httl` (title) + `.hsaid` (the prompt, dimmed).
  Search includes the title; Open uses it for the tab title (`historyActions` gets `it.title`).
- No server change. Test: JS "history lists what you did…" (`extraSessions` in the fake server).

## 56. Dictation (speech to text) in the chat and every text field — v1.43.0 (commit 0b3749c)
**User:** wanted speech-to-text in the chat (sent a long generic spec: a round mic next to every
free-text field, Web Speech API, no backend, fa-IR default).
- No server change, no dependency. New `gui/static/voice.js` (loaded before app.js in index.html,
  added to `SHELL` in sw.js, cache name `simab-shell-5`), global `SWVoice`, four parts:
  1. `Speech` (one shared, `SWVoice.speech()`): `start(opts) → stream` of snapshots
     `{final, interim, error?, ended?}`; a new start aborts the previous owner (its stream ends with
     `aborted`). Auto-restart on `end` while wanted, backoff 300/600/1200/2000 ms (reset on a result);
     `start()` throwing → restart later. Fatal: not-allowed, service-not-available, network,
     audio-capture, language-not-supported, bad-grammar, unsupported. `gen` counter + nulled handlers
     → callbacks of old recognizers ignored. `stop()` waits for the last finals + `end`, forced after
     1500 ms. onresult rebuilds from ALL results. `preferLatin` picks the first Latin alternative.
     Tiny replay stream (late subscriber still gets the synchronous "unsupported").
  2. `Attachment(el, hooks{speech, notify, onCommit, onWrite, button}, settings{lang, preferLatin,
     append, enabled})`: with no `button` → floating `.vtt-btn` (28 px, position:fixed, z-index 200)
     appended to body, shown while focused AND hovered (focus alone on `(pointer: coarse)`), hidden
     160 ms later; placed outside the right edge (+6), else outside the left, else inside the right,
     centred on the first 40 px; scroll(capture)/resize/ResizeObserver only while visible.
     pointerdown+mousedown preventDefault (no blur). Writing: `base` + new finals → native value
     setter + `input`/`change`; interim only in the DOM (no events). If the field changed under it
     (user typed, chat sent) it rebases on the new value — sent text is never written back.
     Right-click (long press) = Persian ⇄ English (`localStorage sw-voice-lang`), toast, restarts.
  3. `isEligible(el)`: textarea, input text/search/url/no type, contenteditable≠false; refuses other
     types, inputmode numeric/decimal/tel, autocomplete otp/tel/cc/username/passwords, name/id/
     formcontrolname tokens (ID words incl. host/path/dir/cwd/branch/user/url/port…, number/date
     words) + ID prefixes (shomare…, code…), and anything inside `SKIP_SELECTOR`
     (`[data-voice-to-text="off"]`, `.xterm`, `.mono`, `.files-edit`, `.palette`, combobox/listbox,
     rich/code editors).
  4. `attachAll(root, opts)`: initial scan + MutationObserver (childList, subtree), batched per rAF,
     dedup contained nodes, >200 added → full rescan, never descends into skipped subtrees, skips
     `data-voice-to-text="1"`, destroys attachments of disconnected fields.
- app.js `start()`: `S.voice = SWVoice.attachAll(document.body, {notify: toast warn})` (covers
  #modal-root / #menu-root dialogs). Opt-outs: `#proj-filter`, terminal Find, branch finder, repo URL.
- chat.js: `this.micBtn` (`.cb-mic`) in `.cbar` right before Send; `SWVoice.attach(this.ta, {button,
  onWrite: autosize + _updateActionBtn})`; `submit()` → `voice.abort()` after clearing the box;
  `dispose()` → `voice.destroy()`.
- CSS: `.vtt-btn`, `.cb-mic`, `.vtt-rec` (red + `vtt-pulse`, off under prefers-reduced-motion), `.vtt-unsup`.
- Gotchas: Chromium on Linux has the API but no Google key → `network` error (message says so);
  Google Chrome / Edge work. Needs a secure context (https web version, 127.0.0.1 app are fine).
  UI text stays English (project rule) although the spec asked for Persian strings.
- Tests: `tests/js/voice_test.js` (own fake DOM with closest/matches, fake clock, fake recognizer:
  eligibility lists, restart/backoff/commit, stop grace, takeover, unsupported, attachment writing,
  visibility, placement, attachAll), chat_test "composer mic…", `FrontendJs.test_voice`.

## 57. Sounds per chat state — v1.43.0 (commit 13cd478)
**User:** an option in Settings to hear when a chat's agent finishes ("task done" by voice), when
Claude has a question, etc. — a sound per kind, to know the state of every chat.
- No server change. New `gui/static/sounds.js` (index.html after voice.js, sw.js SHELL, cache
  `simab-shell-6`), global `SWSound`: `KINDS` done/question/permission/plan/error, `MODES`
  off/chime/voice, `get()/set()` in `localStorage sw-sounds` (per device; defaults chime, lang en),
  `play(kind, name, {mode, lang}?)` → 'chime'|'voice'|'off'. Tones: Web Audio oscillators per
  `TUNES[kind]`, queued with `nextFree` so several never overlap. Voice: `speechSynthesis` +
  `PHRASES.en|fa` ("shop: task done" / "shop: کار تموم شد"), project name with -_./ → spaces;
  fa without a fa voice → English; no speechSynthesis → the tone. First pointerdown/keydown
  resumes the AudioContext (autoplay rule).
- app.js: `sound(kind, tab)` (exported as `SW.sound`) → project title; `soundRows()` in
  `settingsDialog` (both app and web bodies, after bellNotify): `.snd-row` per kind with a select +
  ▶ (`.snd-try`, plays the unsaved choice), Voice language + hint when no Persian voice; saved in
  the Save handler (`snd.save()`), not sent to `/api/settings`.
- chat.js: `onResult` → `SW.sound(err ? 'error' : 'done')` inside `if (this.mark('done'))`;
  `onPermission` bell → 'permission'; `alertUser(text, kind)` → 'question' / 'plan'. So it plays
  only when the chat is not in view (same rule as toasts/marks).
- Tests: tests/js/sounds_test.js (fake AudioContext + speechSynthesis), chat_test "sounds: …",
  app_test "settings: a sound or a voice…", FrontendJs.test_sounds.

## 58. Sounds speak by default — v1.43.1 (commit c249be1)
**User:** the sounds should say something in English, e.g. "your task is done".
- sounds.js: `DEFAULTS` all 'voice'; storage key `sw-sounds-2` (1.43.0 saved tune defaults ignored);
  `PHRASES` are templates with `{in}` → " in <project>" / " توی <project>" or nothing:
  "Your task{in} is done", "Claude has a question for you{in}", "Claude needs your permission{in}",
  "Your plan{in} is ready", "Your task{in} stopped with an error".
- Tests: sounds_test phrases/defaults, app_test settings defaults.

## 59. One socket per tab — no doubled chat — v1.43.2
**User:** a chat "crashed": every message, tool call and thought showed twice.
- Cause: two reconnect paths — the socket's own `onclose` timer and `connectionBack()` /
  heartbeat `dropWs` in app.js — could both call `connect()`, so two live WebSockets fed the
  same tab and every event was rendered twice (terminal output too).
- chat.js `connect()` and app.js `Tab.prototype.connect()`: return if the current socket is still
  open/connecting (and not marked `swDead` by its onclose); retire the old socket (all handlers
  null + close) before opening a new one; onopen/onmessage/onclose and the delayed reconnect act
  only when `self.ws === ws`.
- Test: chat_test "a dropped connection reconnects with ONE socket…".

## 60. Read an answer aloud (text to speech) — v1.44.0
**User:** an option to press on the chat output and have its text read aloud.
- No server change. sounds.js: `SWSound.read(markdown, onEnd)` → false (no speechSynthesis) or the
  pieces; `plainText()` drops code blocks, URLs, images, table/heading/list marks, keeps link
  words; `chunks()` ≤220 chars at sentence ends (Chrome stops long utterances ~15 s);
  `langOf()` per piece (Persian letters ≥ 1/3 of Latin → fa-IR + a fa voice if any, else en-US);
  `stopReading()` (cancel + onEnd), `isReading()`. One reading at a time.
- chat.js: `renderBlock` text keeps `turnSpeech[]` (text blocks only, not tools/thoughts) and
  `el._md`; `onResult` adds `.rl-read` "▶ read" / "■ stop" to the result line (only if
  speechSynthesis exists), `lastSpeech`; `readAloud(text, btn)` toasts once if no Persian voice;
  `speechAt(target)` = the `.amsg` under the pointer; `menu(x, y, extra, target)` starts with
  Read aloud / Read the last answer aloud / Stop reading. dispose stops a reading of the tab.
- app.css `.rl-read`. Tests: sounds_test "read aloud: …" (2), chat_test "read aloud: …".

## 61. Dictation does not die on English words — v1.44.0
**User:** we are programmers, many words are English; dictation does not get them, then it is as if
it crashed and writes nothing more.
- voice.js `Speech`:
  - `STALL_MS` 4 s: an interim with no further result → kept as text (`_keepSession`), recognizer
    dropped and restarted (`_armStall` on every result, cleared on end/finish).
  - `_ended` keeps the last interim too (was dropped → words vanished).
  - `FLAKY` network / service-not-available: once something was heard, retried up to
    `FLAKY_TRIES` 3 in a row (reset by any result) instead of ending dictation.
  - finals that repeat the previous final (Android: "a", "a b") are not doubled.
  - `techWords(text)` (opts.techWords, default on, only for fa-*): Persian-letter spellings of
    English terms → English (`TECH` list: git/commit/push/React/Docker/API/endpoint/database/
    Claude…; longest first, space ≈ ZWNJ ≈ nothing, whole words only — Persian letter class
    excludes «،؟»). Persian loanwords (سرور، فایل، باگ، تست) are not in the list on purpose.
- Tests: voice_test "tech words…", "a guess that never becomes final…", "a network drop…",
  "Android repeating…"; chat_test composer mic now expects "Claude".

## 62. Git dialog for projects with many repositories — v1.45.0 (66f09bf)
**User:** a project with 7+ repositories: the Git dialog is confusing — pushed or not, up to date
or not, should I pull or not. Make it professional, clean, useful, still minimal.
- server.py: `git_fetched(app)` = `app._git_fetched {"name\0repo\0where": epoch}`;
  `GitRepo.key()`, `mark_fetched()` (after `fetch()`, a successful/conflicting `pull()`, and the
  watcher's quiet fetch in `git_summary_one(fetch=True)`); `status()` returns `fetched` (or None).
- app.js:
  - `gitState(st)` → `{cls: ok|push|pull|both|local|err|none, text, act:{a, label}}` — one plain
    sentence ("↓2 to pull — 2 new commits on origin/main", "Up to date with …", "Branch not on the
    remote yet") and the one fixing action: Pull ↓N / Push ↑N / Pull & push (a:'sync' = pull then
    push) / Publish branch; no action while there are conflicts.
  - `gitPills(st)` → the sidebar's `.gb` badges per repository (+ `.gpill` ✓ / local).
  - `gitDialog`: left `.grail` (only when ≥2 repos): `.grepo.s-<cls>` rows = coloured `.gdot`,
    name, `⎇ branch`, pills; header ⟳ `.gfetch-all` (all repos in parallel); foot
    `.gall-pull` "↓ Pull N repos" / `.gall-push` "↑ Push N repos" (one after another, repos with
    conflicts or without upstream left out; one toast "Pulled 5 of 6" + errors per repo).
    Opens the repo needing most attention (conflicts > changes > behind > ahead > unpublished).
    Header `.ghead.s-<cls>` card (coloured left border): branch button, → upstream, ⟳ Fetch,
    primary `.gsync-btn`; second line `.gstate` sentence (spinner + "Pushing…" while busy),
    "· N files not committed", `.gfetched` "checked 3m ago" / "not checked yet".
    Fetch/Pull/Push removed from the footer; footer = Discard… · message · Commit.
  - modal class `wide gitdlg`.
- app.css: `.gwrap/.gmain/.grail*` (rail `contain: size` so it is as tall as the right side and
  scrolls), `.grepo*`, `.gdot`, `.gpill`, `.ghead.s-*`, `.gstate.s-*`, `.gfetched`; compact:
  rail on top (max 30vh), list above diff. Old `.grepos/.gcount/.gab/.glast` gone.
- Tests: app_test "git panel: the repository list says what each one needs…"; fake server
  answers `status?repo=` per repo and pull/push/fetch; test_gui_server
  `GitFlow.test_status_says_when_the_remote_was_last_asked`.

## 63. Code block inside a list item — v1.45.1 (694fdc6)
**User (screenshot):** a bash command Claude put under a list item showed as raw ``` text, no copy.
- chat.js `markdown()`: in the list loop, a line `^(\s+)(```+|~~~+)lang` (not a list marker) is a
  fence: lines up to the closing fence, each with up to the fence's indent of spaces removed →
  `codeBlock(code, lang)` appended to the last `li` (the list goes on after it). Before, any
  line indented ≥2 was appended to the item as inline text. Top-level fences also drop their
  own indent from the code lines.
- Test: chat_test "markdown: a code block inside a list item is a code block with copy, not text".

## 64. VS Code on the server: ~ folders, and the copy git runs on — v1.45.2 (faf1687)
**User (screenshot, conflict in the Git dialog):** Open in VS Code opens VS Code but not the project,
as if Remote-SSH did not connect.
- server.py `App.full_remote_path(p)`: "~" / "~/x" → home from `server_ls("~/")` (cached per
  endpoint in `_server_homes`; no absolute home → ApiError 502, VS Code not started);
  `open_editor` passes it to `code --remote ssh-remote+<alias> <folder>` (was the raw "~/x").
- app.js gitDialog: conflict banner + diff header "Open in VS Code" → `openEditor(p, st.where)`
  (git ran on this machine, but openCode opened the server copy over Remote-SSH).
- Tests: test_gui_server `OpenInVSCode`; app_test git panel checks POST editor where=local.

## 65. @ / Find file: repositories inside a repository — v1.45.3 (c43ac8d)
**User:** @ seems to search only one level; tax-baskool shows twice in the list.
Cause: the project root is a git repo holding other repos. `fs_all` used only the root's
`git ls-files -co`, which names a nested repo as "name/" (new) or "name" (gitlink) — never its files;
`with_dirs` then added "name/" a second time.
- FS_PY `fs_git_tree(folder, prefix, limit, depth)`: ls-files; an entry that ends with "/" or is a
  directory, with a .git inside (depth < 5) → recurse with prefix "name/"; other "…/" entries
  dropped. `fs_all` uses it at the root and for repos found while walking.
- `with_dirs` drops entries ending "/" first (folders only come from the file paths).
- Test: test_gui_server `ProjectFilesNestedRepos` (local + FS_PY over "ssh").

## 66. Narrow chat pane: one chip for mode / model / effort — v1.45.4 (4ab2aec)
**User:** the phone fix (#24) was missing on tablet / laptop: in a narrow chat pane the bar overflowed.
- chat.js: `ResizeObserver` on `.chat-composer` → `P.fitBar()` toggles `.cb-narrow` when width < 600px.
- app.css: every `body.compact .cbar…` / `.cb-opts…` chip rule is now `:is(body.compact, .cb-narrow) …`.
- Test: chat_test "narrow chat pane (tablet / laptop split) also gets the one chip".

## 67. Git dialog: commit under the branch; git errors stay in the dialog — v1.45.5 (8b39966)
**User (VS Code screenshot):** put commit up next to the branch, nicer button; a git error (push rejected) was not shown there.
- app.js gitDialog: `.gcbox` (1-row textarea, placeholder 'Message (Ctrl+Enter to commit on "branch")', `.gcommit-btn`) right after `.ghead`; footer removed; Discard… (`.gdiscard`) moved into the `.gall` row.
- `showErr(e, verb)` / `clearErr()`: `.gerror` box under the commit box (title "Push failed", git's text in `.gerror-msg`, × dismiss). Text matching rejected / fetch first / non-fast-forward → hint "Pull first, then push" + Pull & push button (action 'sync'). Cleared on a new action, commit or repo switch. Replaces the toast for action / commit / discard errors.
- app.css: `.gcbox`, `.gcommit-btn` (✓ via ::before, hover/active, muted when disabled), `.gerror*`; `.gcommit` gone.
- Test: app_test "git panel: commit sits under the branch; a git error stays in the dialog with the fix" (fake server: `global.gitFail`).

## 68. Git dialog: resolve merge conflicts in place, like VS Code — v1.46.0 (7208ca5)
**User (screenshot of a pull conflict):** wants to fix conflicts in the dialog the way VS Code does, not only "Open in VS Code".
- server.py GitRepo: `run(..., prog="git")` (server side can run `cat`); `merging()` (MERGE_HEAD); `conflict(path)` → {text with markers, code, exists, binary, big, merging} (local: open(), server: `cat`); `resolve(path, text=None, side=None)`: side ours/theirs → `checkout --ours|--theirs` + `add` (side deleted it → `rm`); text → refuse leftover `<<<<<<<`/`>>>>>>>`, `hash-object -w --stdin --path`, `update-index --index-info` "mode sha 0\tpath" (stage 0 replaces stages 1-3), `checkout-index -f`; `merge_abort()` (merge or rebase). `status()` adds `merging`. `commit()` during a merge commits without pathspec (git refuses a partial commit in a merge).
- Routes: `GET git/<p>/conflict?path=`, `POST git/<p>/resolve {path, text|side}`, `POST git/<p>/merge-abort`; activity kinds git-resolve / git-merge-abort.
- app.js: `parseConflicts(text)` (keeps \r, diff3 base, unclosed markers left as text), `conflictResult`, `mergeText`; gitDialog `showDiff` → `mergeView(f)` for conflict files: per block links Accept Current | Accept Incoming | Accept Both | Edit (textarea), Undo; head: "N conflicts left", All current / All incoming / ⋯ (whole file, VS Code) / Mark resolved (disabled until all picked). No markers/binary/deleted → Take current file / Take incoming file. Banner: Resolve (opens first conflict) + Abort merge (confirm); after all resolved "commit to finish the merge".
- app.css: `.gmerge .gl.gmours/.gmtheirs/.gmbase/.gmres/.gmhead`, `.gmbar`, `.gmedit`, `.gmacts`, `.gmleft`, `.gmerge-none`.
- Tests: test_gui_server GitFlow `test_resolve_conflict_with_picked_text`, `test_resolve_conflict_by_side_and_abort`; app_test "git panel: merge conflicts are resolved in place, like VS Code".

## 69. Same projects and open tabs on every device (installed app ↔ web) — v1.46.0 (5aff949)
**User:** the projects of the laptop app should be in the web version too, and tabs open here should open (and stay in sync) there.
- Shared file on the SERVER `~/.config/simabworkspace/devices.json` (+ `.lock`, flock), script `SHARE_PY` via `remote_python`: `{devices: {id: {name, at, projects}}, tabs: {key: {spec, title, at, by}}, closed: {key: {at, by, keep}}}`. One op per round: `{device, name, projects, add, remove}`; add clears the tombstone; tombstones kept 7 days, devices 60 days, ≤60 tabs.
- `share_tab_key(spec)`: chat on the server with a conversation → `chat:<conv>` (not watch); `files:<p>`, `changes:<p>`, `tasks`. Terminals / run / docker / local tabs are not shared.
- App: `device_id()` (db `deviceId`), `device_name()` (Web / hostname), `share_on()` (setting `shareDevices`, default on), `_share_projects_mine()` (projects with a server folder on the DEFAULT server only — no endpoint or the same user/host/port), `_share_tabs_mine()`, `share_sync()`, `share_loop()` (6 s while a page is visible, else 60 s; `_share_kick` on every `_remember`).
- Rules (why): removals are only explicit closes (`close_session` puts the key in `_share_keep`), never "missing here" — quitting or a restart next morning must not close the web's tabs. First round only reads: tabs known to the shared set become `seen`, the rest is added next round; tombstoned ones still open here are closed (`close_session(share=False, keep=tombstone.keep)` — a chat closed with "stop" stops Claude once nobody else is on it). Shared tabs not here are opened with `_create_session` (chat: `where=server`, resume = conv → the relay attaches to the same Claude) and get `moved = now` so open pages add them; skipped when the project does not exist here.
- `projects()`: other devices' projects not here (by name or remote path) appended as `source: "shared"`, `local: ""`, `sharedFrom`; title/colour/commands set on this device override. No "Remove from list" for them (only for manual).
- `tabs()` returns `gone` (ids closed because another device closed them, 2 min); app.js `syncTabs` removes those tabs without DELETE.
- `shutdown_sessions` sets `_share_stop` first. Threads started next to git/docker loops (main + WebGate app).
- app.js: Settings checkbox "Same projects and tabs on every device" (app + web); project tooltip "from: <device>".
- Tests: `tests/test_devices.py` (two Apps, one fake server home); app_test extra windows: tab `gone` is removed.

## 70. ▶ read: Persian voice made on the server — v1.47.0
- Why: most devices (Chrome on Windows/Linux, many tablets) have no Persian voice and nothing to install, so a Persian answer was read with the English voice.
- `gui/server.py`: `TTS_IMAGE`/`TTS_SERVE`/`TTS_DOCKERFILE`/`TTS_PY`/`clean_tts`, `App.tts()`, route `POST /api/tts {engine: piper|edge, text, voice?}` → `{audio: base64, mime}` or `{installing: true}`. Allowed on web.
- On the server (via `remote_python`): image `simab-tts:1` (python:3.12-slim + `piper-tts==1.8.0` + `edge-tts==7.3.1` + Piper voice `fa_IR-gyro-medium`). First call writes `~/.cache/simab-tts/build/` and starts `docker build` detached (log `build.log`; a build younger than 15 min is not started again) and answers "installing". Then a container `simab-tts` (`--restart unless-stopped`, 1 GB) keeps the model loaded and answers HTTP on the unix socket `~/.cache/simab-tts/run/tts.sock` (no port). An old-image container gets replaced. Piper ≈0.7 s per piece, Microsoft ≈2.6 s.
- Privacy: Piper keeps the text on the server; `edge` sends it to Microsoft (that's why Piper is the default).
- `sounds.js`: setting `faVoice` (`piper` default / `edge` / `off`, per device), `setServerVoice(fn)` (set by app.js → `/api/tts`), `serverEngine()` (`''` when the device has a Persian voice). `read(md, onEnd, onNote)`: when it uses the server → `readMixed`: Persian pieces fetched ahead one at a time, played with `Audio` in order, English pieces with the device voice; installing/failed → one `onNote`, then the device voice. `stopReading` pauses the audio.
- `chat.js` readAloud: toasts for onNote; the "no Persian voice" warning only when there is no server voice. `app.js` Settings → Sounds: row "Persian ▶ read" (`.snd-fa`) + hint.
- Tests: `tests/test_tts.py` (TTS_PY with a fake `docker` on PATH and a fake socket server), `tests/js/sounds_test.js`, `tests/js/app_test.js`.

## 71. History: remove entries, a conversation, or clear — v1.48.0
- Why: the user wanted to delete sessions from History or clear it all.
- `gui/server.py`: `Activity.list()` items now carry `id`; `Activity.delete(ids, session, clear, project)` (rows by id; every row whose `extra.session` matches; or all / all of one project). Route `POST /api/activity-delete {ids?|session?|clear?, project?}` → `{deleted}`. Only the History list is touched — Claude's own conversation files are kept.
- `app.js` `historyDialog`: × on each row (shows on hover; on touch always faint) — a Claude row removes the whole conversation, others only that row; **Clear** button beside the project filter (with confirm): with search text → the matching entries, else the chosen project or everything.
- `app.css`: `.hrow .hdel`.
- Tests: `tests/test_gui_server.py` `ActivityLog.test_delete_rows_conversation_and_clear`.

## 72. WSL: window opens even when Windows cannot reach 127.0.0.1 — v1.48.1
- Why: on WSL, `simabworkspace gui` opened Edge on `http://127.0.0.1:<port>` and got ERR_CONNECTION_TIMED_OUT — WSL2 localhost forwarding is broken by VPNs/firewalls.
- `gui/server.py`: `wsl_vm_ip()` (eth0 IPv4, only in 172.16/12 = WSL NAT; mirrored mode's LAN address is never used); `serve_wsl_alt(app)` — second listener on that address, same port/handler/token; its `ip:port` goes into `App.alt_hosts`, accepted by `_host_ok` and the websocket origin check. State file gets `wslIp`. `windows_reaches(port)` asks PowerShell for a 1.5s TCP connect to 127.0.0.1; `open_window` uses the WSL address when that fails.
- Tests: `tests/test_gui_server.py` `test_wsl_vm_ip_only_nat_range`, `test_wsl_window_falls_back_to_vm_ip`, `test_wsl_alt_host_is_accepted`.

## 73. Chat: background agents stay in the "agents working" list — v1.48.2 (commit c058df4)
- Why: Claude now starts agents with `run_in_background: true`; their Agent tool result ("Async agent launched…", `tool_use_result.isAsync`) comes back at once and the turn ends, so the list removed them and the user saw nothing while they worked.
- `chat.js`: new `onTask(e)` for stream-json `system` events `task_started` / `task_progress` (`usage.tool_uses`, `usage.duration_ms`, `last_tool_name`, `summary`) / `task_notification` (removes it); keyed by `tool_use_id` (falls back to `task_id`); `task_type: 'local_bash'` ignored. `onUser`: an async launch result marks the agent `bg` instead of removing it. `clearAgents(all)`: the turn's end keeps `bg` agents, `_exit` clears all. `renderAgents`: row with no card (started before reconnect) is not clickable; `.ag.bg` class.
- Tests: `tests/js/chat_test.js` "background agents stay listed after the turn until Claude says they are done".

## 74. Computers: builds on the user's own computers (onpc) — v1.49.0 (phase 1) (commit 341178d)
- Why: Claude stays on the server, but the shared server should not build/run the projects; each server user connects their own computers (Windows / Mac / Linux / WSL) and chooses per project "Builds run on: Server | My computers". With My computers and none connected (or the user only on the web) the build is refused — never falls back to the server.
- Link: the installed app (Settings menu → Computers → Connect this computer) runs `pc_link_argv`: `ssh -N -R <home>/.cache/simabworkspace/pc/<id>.sock:127.0.0.1:<app port>` (`StreamLocalBindUnlink`, `ExitOnForwardFailure`), reconnects like `Tunnel`. Before each connect `PC_SETUP_PY` (stdin JSON) installs `~/.local/bin/onpc` (`ONPC_PY`, 0755), writes `<id>.json` (name, os, port, secret, since; 0600) in the 0700 folder, returns server home + real paths of projects. Only this server user (and root) can open the socket; every request also carries the computer's secret (`X-PC`).
- `onpc CMD…` (server): picks the newest connected computer (`--on NAME` to choose, `--list`), POSTs `/pc/run {cwd, cmd}` over the socket; answer frames `o`/`e` + len + bytes, `x` + exit code. Not synced there → tries the next computer, then exit 255; none connected → 255 "NOT run… do not run it on the server"; denied → 126. SIGTERM/closing onpc kills the command on the computer.
- `PcHub.serve_run` (server.py, route before the token check, own secret): `map_path` server folder → local copy (real path or ~ + home; projects on another server skipped), `pc_decide` (allowed projects, deny list on every part of `a && b | c`, modes every/new/all, allow list, remembered per project, allow-all 1 h), ask (`PC_ASK_WAIT` 120 s, answers once/always/hour/deny), Mutagen flush before and after, login shell (`pc_shell_argv`: $SHELL -lc, Windows Git Bash), output tail kept for the Recent list.
- Claude learns it: `chat_remote_script` runs `"$HOME/.local/bin/onpc" --hint` in the project folder and adds `--append-system-prompt "$H"` only when the project is marked (`~/.cache/simabworkspace/pc/projects.json` {real path: "computers"}, written by `PC_ADMIN_PY builds`). No CLAUDE.md is edited.
- API: `GET/POST pc` (config: on, name, mode, allow, deny, projects, always, output chat|panel), `GET pc/asks` (asks, recent runs, output), `POST pc/answer`, `GET pc/run/<id>`, and (also on the web) `GET pc/devices`, `POST pc/remove`, `POST pc/builds`. `state().pc.on`.
- Frontend `gui/static/computers.js` (new, in index.html + sw.js cache v8): Computers dialog (this computer, your computers with live state + Remove, Builds run on per project, permission rules, remembered commands, output, recent commands + output), the permission question in every window of the app (2 s poll while on), live output box (`output: panel`). Entries: ⚙ menu "Computers…", project ⋯ "Builds run on…". CSS `.pc-*`.
- Not yet (next phases): one-time-code "Connect a computer" from the web; permission question on the web/phone; dev servers (`onpc --bg/--logs/--stop`).
- Tests: `tests/test_onpc.py` (rules, scripts with a fake HOME, end to end through a unix-socket forwarder: output/exit code, ask/always, deny, turned off, not synced, no computer, stopping), `tests/js/app_test.js` "Computers: …".

## 75. Computers: reconnect fix, clearer dialog, where each project builds — v1.49.1 (commit 6ec0f2b)
- Bug (user's Mac): "remote port forwarding failed for listen path …/pc/<id>.sock". The socket of the last link stays on the server (computer slept / app restarted) and sshd does not replace it — `StreamLocalBindUnlink` on the ssh CLIENT only affects -L; the server side default is off. Fix: `PC_SETUP_PY` (runs before every connect) removes `<id>.sock`. Reproduced on this server with a stale socket + `ssh -R`.
- Dialog (`computers.js`) redesigned: cards (This computer: editable name, status pill, Connect/Disconnect, error box; Your computers; Builds run on with a Server | My computers switch and a status line per project — "Builds run on laptop" / "No computer of yours is connected — Claude will not build this project"; permission rules in a two-column grid; recent commands). Modal size `pcm`.
- Where a project builds is visible: sidebar mark `.gb.pcb` only on "My computers" projects — green "⌂ PC" when a computer is connected, red "⌂ off" when none (click opens Computers at that project); project ⋯ "Builds run on…" shows Server / My computers / My computers · none on. `computers.js` loads `GET pc/devices` every 30 s (server caches it 10 s: `App.pc_devices(cached=True)`), re-renders the sidebar only on change (`SWComputers.badge`, `menuLabel`, `buildState`).
- Tests: `tests/test_onpc.py` (stale socket removed), `tests/js/app_test.js` "Computers: …" (switch, status line, sidebar mark ok/bad, menu label).
- (same version, 2nd commit) The permission question is a card in the chat, not a dialog: `chat.js` `P.pcAskCard(a, answer)` (perm-card style `.pc-perm`, stored in `this.perms['pc:'+id]` so the tab's bell/closing work; no 1/2/3 keys). `computers.js` `ask()`: the busy chat tab(s) of that project, else any chat of it; none → dialog, only in the main window (`SW.wid()` empty). Answered elsewhere / timed out → the card says "Not run on this computer" or "Answered — running…" (from the run's state).
- Modes like Claude's (segment buttons): `chat` "same as chat" (new default; server asks like `new`, the window answers `once` by itself when that chat is in auto/bypassPermissions and writes a ⌂ line in the chat), `every` "ask", `new` "ask new", `all` "auto". `pending()` returns `mode`.

## 76. Computers: the question goes only to the chat that ran the command — v1.49.2 (commit 197e979)
- Bug (user): a question popped up over any tab, even of another project (dialog fallback when no matching chat in that window; project match picked other chats).
- `chat_remote_script(..., chat)` exports `SIMAB_CHAT=<relay key>` (only a real `RELAY_KEY_RE` key) before Claude starts; `make_argv` passes `relay[1]`. Claude's Bash children inherit it; `ONPC_PY` sends `chat`; `serve_run` keeps it on the run/ask; `PcHub.pending()` adds `session` = the App session (tab id) whose `spec.relay` is that key.
- `computers.js` `chatsFor(a)`: only the tab with `info.id === a.session`; not in this window → nothing; chat not open in this app at all (web/another device) → one toast in the main window, click → the dialog; old chats without a key → only a working chat of that project. No dialog by itself any more.
- `chat.js` `pcAskCard`: plays the permission sound also when the chat is in view (user wants to hear it); tab bell as before.
- Tests: `test_onpc.py` (SIMAB_CHAT reaches commands; bad key not put in the script; ask has chat + session), `app_test.js` (not in another chat of the same project, tab rings, other window → nothing, not open → one toast → dialog).

## 77. Computers: link survives a failing RemoteForward from ~/.ssh/config — v1.49.3 (commit fc9e1f6)
- Bug (user's Mac): "remote port forwarding failed for listen port 47123". Not our forward (ours is a socket path): a `RemoteForward 47123 …` in the Mac's ~/.ssh/config failed on the server, and our `ExitOnForwardFailure=yes` ended the whole link. Reproduced on this server with a config holding a failing RemoteForward. `ClearAllForwardings` is no way out: it also drops our command-line -R.
- `pc_link_argv`: no ExitOnForwardFailure. `PcHub._verify()` after 2.5 s: `PC_ADMIN_PY list` on the server — "connected" only when our `<id>.sock` answers there; otherwise error "the server cannot reach this computer through the link", ssh is stopped and retried with the growing pause.
- Note: tunnels (`tunnel_argv`, -L with ExitOnForwardFailure) would die the same way with such a ~/.ssh/config; not changed.
- Tests: `test_onpc.py` `test_link_argv`, `Link.test_setup_then_ssh_r_and_api` (connected only after the check; socket missing → error → reconnects).

## 78. Local only projects (files only on the user's computer) — v1.50.0 (commit 15df90d)
- Why: very weak servers should only run Claude; all files and resources belong to the user's computer. Claude keeps ALL its own tools.
- How: Add project → 4th choice "Local only" (installed app, computer connected): `POST pc/local {name, local}` → `App.pc_add_local`: manual project with remote `~/.simab-mnt/<name>`, `projects[name].localOnly = <computer id>` (merge_projects exposes `localOnly`), `PC_ADMIN_PY builds <path> local`, mount. Remove (DELETE manual) → `pc_forget_local`: unmount + builds server (files stay).
- Files: `SftpServer` (server.py, SFTP v3, stdlib) on this computer serves ONLY the project folder (paths normalised, symlinks out of it refused, posix-rename/fsync/hardlink extensions, uid/gid of the server user). Route `POST /pc/sftp` (own secret) → `PcHub.serve_sftp`. On the server `PC_MOUNT_PY mount|umount`: `sshfs pc: <dir> -o ssh_command="python3 ~/.local/bin/onpc --sftp <dev> <name>",reconnect,dir_cache,dcache_timeout=3,max_conns=1`; sshfs = system one or our own unpacked copy (`apt-get download sshfs` + `dpkg-deb -x` into ~/.local/lib/simabworkspace/sshfs — no root; libfuse3 must be there); dead mount (ENOTCONN) is unmounted and done again; a non-empty folder is never covered. Mounted after every (re)connect (`PcHub.mount`), unmounted when the user turns the computer off. Nothing is stored on the server's disk.
- Claude: `chat_remote_script` asks `onpc --local` (projects.json value "local"): prints `--settings` JSON with a PreToolUse Bash hook (`onpc --hook` → `updatedInput.command = onpc '<cmd>'`), exit 3 = not mounted → the chat refuses with exit 98 (chat.js message). `PC_LOCAL_HINT` as system prompt. Works for chats started on the web too (decided on the server). In `serve_run` a Local only project skips our own rules (Claude's modes decide); server mount paths in the command → local folder, and back in the output (`_exec(paths)`).
- Run commands of projects built on the computer ("My computers" or Local only): `build_spec` forces `where=local`; sidebar shows them as loc (`app.js` `onPc`). `App.projects()` adds `buildsOn`. Local only: Claude TUI and Server terminal disabled; Terminal opens locally.
- Computers UI: mark/menu "Local only" (green while its computer is connected, red otherwise), dialog row with mount problem + Try again (`POST pc/mount`). Question card: the computer's mode select right in the card (`pcAskCard(a, answer, modes)`); switching to auto (or same-as-chat with an auto chat) runs the waiting command (user: saved mode from 1.49.0 was "ask new", asked every time).
- Tests: `test_onpc.py` `LocalOnly` (REAL sshfs mount through the link: read/write/rename/mkdir, link out refused, hint, hook, command with paths both ways, unmount, chat refuses unmounted, non-empty folder), `LocalOnlyApp` (add/remove, run commands where); `app_test.js` (Add project Local only, mark, run commands loc, mode in card).

## 79. Different marks: Local only vs builds on the computers — v1.50.1 (commit 84e68d2)
- User: "⌂ PC" was the same for a project that only BUILDS on the computer (files on the server, synced) and a Local only one (files only on the computer) — very different things.
- `computers.js` `badge`: Local only → "⌂ local" (class `lo`, light-blue when its computer is connected), My computers → "⚒ PC" (class `bd`); " off" appended when it cannot work now (red). Titles already said "Lives on …" / "Builds run on …". CSS `.gb.pcb.lo.ok`.
- Tests: `app_test.js` (exact mark texts for both kinds).

## 80. Chat shows where its work runs; live output inside the Bash card — v1.50.2 (commit 2220a8e)
- User: in a Local only chat it was not clear where commands run, and the live output box floated over other tabs.
- `PcHub.pending()` runs carry `session` (the chat tab, from the relay key like asks). `computers.js` `showInChat`: a run of a chat tab here → `ChatTab.pcRunView(run, out, who)` (chat.js) puts "⌂ running on <computer>… / ran on / failed on · exit N" + the output tail (6000 chars, follows the end) inside the newest unfinished Bash card of that chat (unfinished = `_status` without ok/err); runs from before the window opened are ignored. The floating box (`output: panel`) stays only for runs without a chat tab here.
- `ChatTab.setWhere(text, title, cls)` — a chip next to the status: "⌂ local" (Local only) / "⚒ builds on PC", " · off" (red) when its computer is not connected; `SWComputers.decorate()` every 5 s + on info changes.
- Tests: `test_onpc.py` (runs have session), `app_test.js` (chip text, output in the Bash card, no floating box).

## 81. Link quality in the sidebar (5 bars + live ↓/↑) — v1.50.3 (commit 321740c)
- User: for Local only projects this computer's internet matters; show WiFi-like bars and live download/upload next to "simab".
- `PcHub._net_loop` (starts when the link is connected, ends with it): every second the bytes over the link per second from `PcHub.meter` [from the server, to the server] — counted in `SftpServer._read/_send` (meter passed by `serve_sftp`) and in `serve_run` frames; every 3 s `pc_rtt(host, port)` = TCP handshake time to the server's ssh port, median of the last 3. `net_info()`: bars 5 (<60 ms) 4 (<120) 3 (<250) 2 (<500) 1, 0 = not connected. `GET pc/net`.
- `index.html` `#pc-net` in `.side-head` after the brand; `computers.js` `pollNet` every 1 s (tab visible), shown only in the installed app, computer connected and at least one Local only project; colours by quality; title = ms + speeds.
- Note: speeds = what goes over the link now (Claude reading/writing files, command output), not a speed test.
- Tests: `test_onpc.py` `LinkQuality` (rtt, bars, rates, reset), LocalOnly (sftp traffic counted), `app_test.js` (bars + text, hidden without Local only).

## 82. Local only: Claude's own files stay on the server — v1.50.4 (commit 03a0742)
- User: in a Local only chat Claude ran `ls ~/.claude/projects/…/memory/` — the hook sent it to the computer, where that folder does not exist. Claude's memory, plans, settings and task outputs live on the SERVER.
- `ONPC_PY` `hook()`: a command that mentions `~/.claude`, `$HOME/.claude`, `${HOME}/.claude`, `<server home>/.claude` or `/tmp/claude-` is NOT rewritten (runs on the server). `PC_LOCAL_HINT` tells Claude: its own files are on the server — use Read/Write/Glob for them; temporary files for commands go inside the project folder, not /tmp.
- onpc on the server is rewritten on every connect (`PC_SETUP_PY`), so the fix arrives after the app update + reconnect.
- Tests: `test_onpc.py` LocalOnly (three such commands are left alone by the hook).

## 83. Tiny PC / server tag on Bash cards — v1.50.5 (commit 53cdc18)
- User: in a Local only chat each Bash card should say where it ran.
- `chat.js` `P.whereTag(name, input)` in the tool card head (Bash only) → `SWComputers.bashWhere(tab, cmd)` (computers.js): project Local only → "pc", unless the command is about Claude's own files (`~/.claude`, `$HOME/.claude`, `/.claude/`, `/tmp/claude-` — same rule as onpc's hook) → "server"; project "My computers" → "pc" only for commands starting with onpc; server projects → no tag. CSS `.where-tag.pc` (light blue) / `.server` (grey).
- Tests: `app_test.js` (PC tag, server tag for ~/.claude, none on Read).

## 84. Dev servers on the computer + "computer dropped off" in the chat — v1.51.0 (commit b94afc2)
- Dev servers: `onpc --bg NAME CMD` / `--logs NAME [N]` / `--stop NAME` / `--ps` (ONPC_PY `bg()`) → `POST /pc/bg {op, name, cmd, cwd, chat}` (own secret) → `PcHub.serve_bg`: map folder, rules + question like a run (Local only: none; paths translated), Mutagen flush, `start_bg` (login shell, own process group, stdout+stderr, ANSI stripped, tail 200 KB, first URL by `PC_URL_RE`, 0.0.0.0/[::] → localhost), waits up to 15 s for a URL; dies at once → 422 with its output. Kept by the app: they survive link drops; `stop_bg()` on app shutdown. The hook rewrites a leading `onpc ` to the full path (server PATH may lack ~/.local/bin). Hints tell Claude to use it and never run a dev server in the foreground.
- `pending()` adds `bg` (list) and `link` (this computer's state). App API `POST pc/bgstop {name}`, `GET pc/bglog/<name>`.
- `chat.js` `setDevServers(list, act)`: chips above the message box "on your computer ● web :8050 ↗ ■" (exited ones red with ✕; name → output dialog). `computers.js` `devServers()` per chat of that project.
- `computers.js` `linkWatch(state)`: connected → not, while a chat of a Local only / My computers project is working → red line in that chat + toast; back → "✓ connected again" with a Continue button (sends a continue message).
- Tests: `test_onpc.py` `test_dev_server_in_the_background` (real http.server through the link: URL, ps, logs, stop, already running, dies at once), `app_test.js` (chips only of this project, ↗ href, ■ stops, drop warning + Continue).

## 85. "My computers" works like Local only (every command on the computer) — v1.52.0 (commit e2f1854)
- User: with PC on, a project should behave exactly like Local only — ALL commands on the computer — except the files stay on the server (synced) and Claude works on the server's copy.
- `onpc --local` now prints the Bash-hook settings for "computers" projects too (no mount check; exit 3 only for Local only not mounted) → every Bash command of such a chat goes to the computer (Claude's own files excepted, as before).
- onpc sends `hooked: true` when the folder is a Local only / My computers project (`project_on`); `serve_run` then skips our own question rules (Claude's modes decided) and translates paths both ways (server folder ↔ synced copy), like Local only. Mutagen flush before/after each command stays.
- `PC_HINT` rewritten (files here = synced server copy; every Bash command runs on the computer; ~/.claude stays here; cd does not carry over; dev servers via onpc --bg).
- UI words: "Commands run on" (card, project ⋯ "Commands run on…", states "Commands run on <pc> (files synced with the server)" / "Claude cannot run its commands"), chat chip "⚒ runs on PC", Bash tag PC/server with the same rule as Local only.
- Tests: `test_onpc.py` (`--local` hook for computers projects; hooked command runs without a question with paths both ways), `app_test.js` texts.

## 86. Connect a computer from the web version with a one-time link — v1.53.0 (commit 7a5e639)
- Web version → ⚙ Computers → "+ Connect a computer" → `POST pc/pair` (web only) → `pair_new(conf)`: 32-char code in memory (`PAIRS`), 10 minutes, one use, bound to this server user's conf. Dialog shows one line per OS: `curl -fsSL <release>/install.sh | SIMAB_PAIR='<origin>/pair/<code>' bash` or `$env:SIMAB_PAIR='…'; irm <release>/install.ps1 | iex`, Copy, countdown.
- Gate route `/pair/<code>` (before the origin check — a script, not a browser; the code is the secret): GET → {user, host, port}; POST {pubkey} (`PUBKEY_RE`) → consumes the code, `remote_python(conf, ADD_KEY_PY)` appends it to that user's ~/.ssh/authorized_keys (once, 0600) through the web version's own login.
- New computer: install.sh / install.ps1 with SIMAB_PAIR run `simabworkspace pair <link>` (bash `pair)` → `run_gui_cmd` → `server.py pair`) → `pair_computer`: ~/.ssh/id_ed25519 (made if missing), GET, POST the public key, `write_server_conf`, Computers on (`pc.on`), then the window. `SIMAB_PAIR_INSECURE=1` for a web version with a self-signed certificate.
- Tests: `test_onpc.py` `Pairing` (real HTTP through the gate: pair_computer end to end, once only, bad keys refused, expiry, ADD_KEY_PY once + 0600), `app_test.js` (web dialog lines for both OSes).

## 87. Local only chats reopen with their history — v1.53.1 (commit 8a2068e)
- Bug (user): reopening a Local only chat: "Earlier messages could not be loaded … ~/.claude/projects/---simab-mnt-localonlytest/<id>.jsonl". `claude_project_dir("~/.simab-mnt/x")` turned "~" into "-", but Claude names the folder after the FULL path: `-home-esi--simab-mnt-x`.
- `claude_project_dir` returns a "~…" path unchanged; `PROJ_DIR_PY` (prepended to REMOTE_LIST_PY / REMOTE_HISTORY_PY / REMOTE_TAIL_PY) expands it on the server and makes the name there. Absolute paths unchanged.
- Tests: `test_onpc.py` `ClaudeFolderOfLocalOnly` (history, tail and list find the conversation of a ~ project).

## 88. Permission questions of the computers on the web and the phone — v1.54.0 (commit 8275ba4)
- `PC_BRIDGE_PY` (runs on the server as the user): `asks` → asks every connected computer over its socket (`POST /pc/remote {op: asks}`, own secret) → {asks (+dev, devName), online}; `answer DEV ID ANSWER` → `{op: answer}`. Hub `serve_remote`.
- Web App: `GET pc/remote-asks` (`pc_remote_asks`: each ask gets `session` = this workspace's chat tab with that relay key), `POST pc/remote-answer {dev, id, answer}`. `pc_watch_loop` (started per web workspace with the other loops): every 6 s while push subscriptions exist (60 s when no computer is connected) → new question → `push_notify(…, "ask", "run on <computer>: <cmd>")` (phone notification; skipped while a page is in view).
- `computers.js`: `webPoll` every 3 s in the web version → the same in-chat card (`ask`), answers through `sendAnswer` (web: remote-answer), no mode select on the web (the mode is the computer's); the card says "on <computer>".
- Tests: `test_onpc.py` `test_web_and_phone_see_and_answer_the_question` (real socket: bridge asks → web session mapping → bridge answer → the command runs), `app_test.js` (web card + answer with dev).

## 89. Open a dev server when it is up — v1.54.1 (commit f02e8be)
- `computers.js` `devUp(list, auto)` on every poll of the installed app: a dev server (onpc --bg) that newly has a URL → sticky toast "<name> is running at <url> — click to open", or with the setting it opens in the browser by itself (+ a short toast). Servers already running when the window opened are not "new".
- Setting `autoOpen` (PC_DEFAULT, `PcHub.update`, returned by `pending()`): Computers → Permission card → "Open dev servers in the browser by themselves".
- Not done: opening a computer's dev server from the web/phone (it listens on that computer's localhost).
- Tests: `test_onpc.py` Link (autoOpen saved, in pending), `app_test.js` (offered once; opened by itself with the setting).

## 90. Choose the computer of a project — v1.54.2 (commit 477e96d)
- A "My computers" project can be tied to one computer: `~/.cache/simabworkspace/pc/pins.json` {real path: computer id}, written by `PC_ADMIN_PY builds PATH computers [DEV]` (server / no DEV removes it); `list` returns `pins` {project: id}; `POST pc/builds {…, dev}`.
- onpc `pinned(cwd)`: runs (and `--bg` starts) only on that computer; when it is not connected: "<name> (chosen for this project) is not connected — NOT run" (no other computer, never the server). `--on NAME` still overrides.
- UI: Computers → "Commands run on" row of a My computers project, with 2+ computers: select "Any connected" / each computer. `buildState` says "Commands run on <name> (chosen…)" or "<name> (chosen for this project) is not connected".
- Tests: `test_onpc.py` (pins written/listed/removed; refused on another computer, runs on the chosen one), `app_test.js` (select posts dev; state text).

## 91. Port tunnels survive a failing RemoteForward of ~/.ssh/config — v1.54.3 (commit 232f996)
- Same cause as §77 (user's Mac): `tunnel_argv` had `ExitOnForwardFailure=yes`, so a failing `RemoteForward` from ~/.ssh/config ended every tunnel. Now without it; `Tunnel` gets `listening(port)` (default: the local port is taken = our ssh listens) and after 2.5 s: listening → "up", else "local port N did not open", ssh stopped, retried with the growing pause.
- Tests: `test_docker_tunnels_usage.py` (argv without ExitOnForwardFailure; port not open → error → tries again; existing up/drop test with `listening`).

## 92. Setup check — v1.55.0 (commit 6d7e383)
- ⚙ → "Setup check…" (app + web), and once at start until all needed items are fine (`localStorage sw-setup-ok`). `GET setup-check` → `App.setup_check()` items {id, ok, optional, title, detail, fix}: server connection (`status(force)`), Claude Code on the server + signed in (`SERVER_CHECK_PY`: PATH + the usual install dirs; ~/.claude/.credentials.json, ANTHROPIC_API_KEY or oauthAccount in ~/.claude.json), tools on this computer (`prereqs`), this computer in Computers (optional), sshfs on the server (optional: system / own copy / apt to fetch).
- Fix buttons (`computers.js` `setupCheck`): Settings… (connection, tools), Open server terminal + copies `curl -fsSL https://claude.ai/install.sh | bash`, Sign in (Claude in a server terminal), Connect (pc on), Prepare now (`POST setup-check/sshfs` → PC_MOUNT_PY fetches sshfs). `SW.settingsDialog` exported.
- Tests: `test_onpc.py` `SetupCheck` (server script; items with mocks), `app_test.js` (rows ✓ ✗ ○, sshfs fix, Sign in opens a claude tab); app_test sets sw-setup-ok so the dialog does not pop up in other tests.

## 93. Saved prompts — v1.56.0 (commit e459140)
- Kept on the server: `~/.config/simabworkspace/prompts.json` {rev, prompts: [{id, name, text, project}]} (`PROMPTS_PY get|put`, put refuses an old rev → 409 "changed on another device"); `GET/POST prompts` (`clean_prompts`: ≤200, name ≤60, text ≤20000, project "" = all). Shared by the app and the web version.
- New `gui/static/prompts.js` (`SWPrompts.match/dialog/load`; index.html, sw.js cache v9, syntax test list): the dialog (⚙ → "Saved prompts…" or "★ saved prompts…" in the / list): name, All projects / one project, text, delete, + New, + Add examples (tests / review / run).
- `chat.js` slash popup: `/name` lists matching saved prompts of this project + general ones first (★ /name — text), then Claude's commands; picking puts the TEXT in the message box; `/` alone also offers "★ saved prompts…".
- Tests: `test_onpc.py` `SavedPrompts` (server file, conflict, validation), `app_test.js` (/ list, other project's not shown, text goes in, dialog saves with rev).

## 94. Search inside every chat — v1.57.0 (commit 840afef)
- History → "Search in chats" (or Enter in the search box): `GET chat-search?q=&project=` → `CHAT_SEARCH_PY` on the server: the newest 800 conversation files under ~/.claude/projects (only the chosen project's with a project filter), a quick substring test per line, then the text of user / assistant messages (not meta, not tool output); first hit per conversation → {project (from the projects' server paths, ~ paths expanded on the server), dir, id, title (first user message), snippet, who, mtime}; up to 40.
- `app.js` historyDialog: results list (title · project · how long ago, snippet with the word marked, you/Claude); click → `openSession({kind: chat, project, resume: id})`; a conversation of a folder that is not a project is shown dimmed (cannot be opened).
- Tests: `test_onpc.py` `ChatSearch` (assistant text, ~ project, other folder, meta skipped, project filter), `app_test.js` (results, mark, open resumes).

## 95. Health — everything at a glance — v1.58.0 (commit 3bedd77)
- ⚙ → "Health — everything at a glance…" (`app.js` `healthDialog`, exported `SW.healthDialog`): one row each with a green / amber / red dot, refreshed every 5 s, a row with › opens its details: Server (CPU ≥60/85 %, memory ≥75/90 %, disk ≥80/92 %, load → statsDialog), Computers (connected / total; Local only / My computers projects that cannot work now → Computers), This computer ↔ server (the sidebar bars + speed, when shown), Sync (conflicts red, not-ok amber → syncDetails of the first), Containers (with problems → dockerDialog), Claude (running sessions, highest limit %, today's API-price cost → usageDialog). Only data the app already has (`server-stats`, `usage`, `pc/devices` via `SWComputers._info()`, S.projects, S.docker).
- Tests: `app_test.js` (rows, server red at 92 % CPU, opens server details).

## 96. Speed test (this computer ↔ server) — v1.59.0 (commit f360878)
- `ssh_speed(conf)`: one warm-up ssh call, then `head -c 8 MB /dev/zero` from the server (down) and 4 MB into `cat >/dev/null` (up) over the same multiplexed ssh that sync / mounts / onpc use; Mbit/s + `pc_rtt` ms. `POST pc/speed` (installed app).
- `computers.js` `speedTest()`: dialog with Start → three tiles (↓ / ↑ Mbit/s, round trip ms) + "Slow: Local only projects will feel slow" (< 5 Mbit/s down or > 250 ms) / "Good enough". Opens from a click on the sidebar bars (#pc-net) or ⚙ → "Speed test — this computer ↔ server…" (not in the web version).
- Tests: `test_onpc.py` `SpeedTest` (commands, upload really sent, numbers, failure), `app_test.js` (tiles).

## 97. Run commands of the computer from the web / phone — v1.60.0 (commit e8d22ef)
- Web version, sidebar: a "loc" run command (or any command of a Local only / My computers project) is no longer greyed out when one of your computers is connected: tag "pc", click → `POST pc/remote-run {project, id}` → `PC_BRIDGE_PY call "" {op: run}` (each connected computer until one has that project + command) → `PcHub.serve_remote` op run: the computer's own command (`App.command`, its cwd inside the project), started like a dev server (`start_bg`, name `run-<id>`, kept by the app there). Not connected → greyed "pc off".
- Output dialog (`computers.js` `remoteLog`): live output every 1.5 s (`remote-log` → op log), state / exit code, its URL "(on that computer)", ■ Stop (`remote-stop` → op stop). A running one shows ■ in the sidebar (from `bg` in `remote-asks`, which now also lists the computers' running processes) and opens the output instead of starting twice.
- Tests: `test_onpc.py` `test_phone_runs_a_command_of_this_computer` (real socket: unknown command, start, already running, listed, log, stop), `app_test.js` (pc off → ▶ → output + stop → ■ not started twice).

## 98. A terminal of the computer in the web version / on the phone — v1.61.0 (commit 22d2b8b)
- Web: project ⋯ → "Terminal on your computer" (disabled while no computer is connected) → tab kind `pcterm` (`build_spec`): `ssh -tt user@server 'exec python3 ~/.local/bin/onpc --term <project>'` — a normal terminal tab of the web version.
- `ONPC_PY term()`: tries the connected computers (`POST /pc/term {project, cols, rows}`, 404 = not there), puts its tty in raw mode, sends keys as `b"d"+len+bytes` and its size on SIGWINCH as `b"r"+cols+rows`, writes back what comes.
- `PcHub.serve_term`: the app's own local shell (`local_shell_argv(local_shell(settings))`; ConPty on Windows, openpty elsewhere) in the project's folder there (home without a project), output → the link, frames → keys / resize; ends with either side (`pc_kill`). Counted in the link meter.
- Tests: `test_onpc.py` `test_terminal_of_this_computer` (real pty: prompt, pwd = the computer's folder, exit), `test_terminal_tab_of_the_computer` (build_spec), `web_test.js` (menu item shown, disabled without a computer).

## 99. Phone: the tools are the drawer's left column — v1.61.1 (commit e47deb5)
- User: on the phone the rail (Terminal, Claude, Files, Tasks, Search, History, Usage, Menu) was a row at the bottom of the open drawer; it should be beside the projects like on the laptop / tablet.
- `app.css`: `body.compact.side-open .rail` = fixed left column (54 px, full height, safe-area padding, scrolls when short); `body.compact.side-open #sidebar` moves right by 54 px (width min(330px, 92vw − 54px)); the closed drawer is unchanged (left 0, translated out). The bottom-row rules are gone.
- Tests: `app_test.js` (CSS: left column, sidebar moved, no row).

## 100. Computers: "checking…" first — v1.61.2 (commit 7250f81)
- User: the Computers dialog first showed an old "offline" (or connected) and only then the real state.
- `computers.js` dialog: `checking` is true until `GET pc/devices/fresh` answers (also on Refresh): amber dot + "checking…", no "last connected"; then connected / offline. `pc_api` devices: `fresh` skips the 10 s server cache (the sidebar keeps using it).
- Tests: `app_test.js` (checking… before the answer, fresh URL, then connected).

## 101. Sidebar marks: checking first, never an old "off" — v1.61.3 (commit 65d609a)
- User: the sidebar showed "⚒ PC off" for every project while the computer was connected (5 bars): the list was asked at start, before the link was up, and only again 30 s later.
- `computers.js`: `infoFresh` false until the first `pc/devices/fresh` answer → marks "⚒ PC …" / "⌂ local …" grey (`.gb.pcb.chk`), chat chip the same. `linkWatch`: this computer's link connected ↔ not → asked again at once (fresh). `isOn(x)`: a device is on when the server says so OR it is this computer and its own link is connected now (`buildState` uses it).
- Tests: `app_test.js` (… first; link comes up → fresh request; this computer on although the old answer said offline).

## 102. Computers: phone access with the computer's own MFA code; rules the server cannot bypass — v1.62.0 (commit 62584e4)
- Why (security review, user): anything running as the server user (Claude in a chat, a prompt injection, a stolen web session) could read `<id>.json`'s secret and drive the computer: `hooked: true` skipped every rule, `/pc/term` had no check, remote-run took `.simab.json` commands, `/pc/remote` answers could allow their own questions. User decided: rules = "Permission on this computer"; the phone unlocks with MFA and then has no limits; the computer shows who is in with Disconnect.
- Rules: `pc_guard` (allowed projects + deny list) runs on EVERY command, hooked ones too. Hooked commands follow the chat ("same as chat", no question) only when the mode is "chat" AND the project is Local only or in `pc.trusted` — set only on this computer (`PcHub.trust`, from `POST pc/builds` in the app; once, from an older version, filled with the server's current "computers" projects). Otherwise `pc_decide` (ask / ask new / auto) as for any command.
- MFA: the computer has its own TOTP key (`pc.mfa`, `mfaOn`, `mfaStep`; never in `public()`): `POST pc/mfa {op: setup|on|off, code}`. `/pc/remote` op `unlock {code, by}` → token (sha256 kept here), 1 h (`PC_UNLOCK_TTL`), 5 wrong codes / 15 min → 429. Ops that need the token (`toks: {dev: token}` in the body): `run`, `ticket` (one-time terminal ticket, 60 s, per project), `answer` (except deny). `/pc/term` needs a ticket (`onpc --term P --ticket T`). `lock` ends it.
- Web App: `POST pc/unlock {dev, code, by=UA}` / `pc/lock {dev}`; tokens only in memory (`App._pc_unlock`), sent with `pc_call` over STDIN to `PC_BRIDGE_PY call DEV` (never argv/ps); `remote-asks` adds `unlocked {dev: until}`; pcterm tab: `pc_ticket(project)` → `spec._ticket` → `--ticket` in the ssh command (not in the saved spec).
- Who is in: `PcHub.unlocks / terms / runs (bg with unlock)`; `GET pc/access` (app) → also the log `pcAudit` (db, last 300: unlock, unlock-failed, lock, term, term-end, term-refused, run, answer, mfa); `POST pc/disconnect {id|all}` → `lock_out`: terminals killed, run commands stopped.
- UI `computers.js`: app → card "Phone access" (Turn on… with key/otpauth link + code, Turn off…, rows with Disconnect, Disconnect all, "Remote activity"); web → device row Unlock… / Lock, `ensureUnlock` before ▶ remote run and "Terminal on your computer", `sendAnswer` asks the code before allowing.
- Tests: `test_onpc.py` `PhoneAccess` (key stays here, code once, wrong codes limited, expiry, tickets once/per project, trust from this computer, web token over stdin, pcterm ticket), EndToEnd updated (run/terminal/answer locked until unlock; Disconnect closes the terminal; hooked: server mark alone asks, deny list holds, ask mode asks); `app_test.js` (web code before allowing, Phone access card + Disconnect).

## 103. Share on your domain: ports of your computer on the internet — v1.63.0 (commit 39e22e9)
- User view (web version → Settings → Share on your domain): add a domain (its CDN/DNS origin = this web server, like the workspace's own domain; HTTPS from the CDN), then Project + Name + Port (+ Public). Link `https://DOMAIN/<project-slug>/<name>` = that port of the computer the project runs on (pinned computer, else the first online). Private (default) = only after a sign-in of the same workspace; Public = anyone with the link. Works while the computer is on and the port runs. The first time a port is used, the computer asks (Allow always / once / deny — the normal onpc question card); "always" kept in `pc.always[project]` as `share port N on the internet`.
- Why: Local only / Build on PC projects run on the laptop; the user wants to open them from the tablet/phone or give a link, without using server ports or a public IP of the laptop. Many projects on ONE domain, path-based, must never mix.
- Server (`server.py` section "share"): `ShareHub` (one per `WebGate`, `gate.share`), gate.db tables `web_share_domains(domain, ws, main)`, `web_shares(ws, slug, name, project, port, public)`, `web_share_tokens(hash, ws, domain, exp)`. `_web_dispatch` first: Host is a share domain → `ShareHub.handle`. Routes there: `/__simab/sw.js` (static `share-sw.js`, Service-Worker-Allowed /), `/__simab/shim.js`, `/__simab/auth?c=&to=` (one-time code → cookie `__simab_share`), `/__simab/p/<slug>/<name>/<path>` (proxy; `X-Simab-SW: 1` from the worker, `X-Simab-Nav: 1` for pages), `/<slug>/<name>/…` (browser page → entry page that installs the worker; API clients → proxied straight, Location prefixed), other pages → small page that sends the tab back through its entry (sessionStorage `__simabT`), other requests → cookie `__simab_last` (browsers without service workers).
- Main domain: `GET /__simab/share-auth?d=&to=` (signed in to the workspace that owns d → 302 to `https://d/__simab/auth?c=…`). Account API: `GET account/share`, `POST account/share/domain {domain, on}` (main = Host of that request; refuses the workspace's own host, a domain of another workspace = 409), `POST account/share/port {project, slug?, name, port, public, on, old?}`.
- Way to the computer: `PC_ADMIN_PY link ID` → `{sock, secret, port}`; `ShareHub.link` keeps one `ssh -N -L <gate root>/share/<hash>.sock:<server socket of the computer>` per (workspace, computer), closed after 10 min with no connection (`reap`, counts active connections so HMR WebSockets stay). `dial` → `POST /pc/proxy {port, project}` with X-PC secret → after 200 raw bytes. Computer: `PcHub.serve_proxy` (127.0.0.1 then ::1; never its own app port) + `share_allowed` (one question for all parallel requests).
- Proxy rewrites (`_serve`/`_answer`): Host → `localhost:PORT`, Origin/Referer of the share domain → `http://localhost:PORT`, cookies: only `<slug>.<name>.*` with the prefix taken off (sign-in cookie never sent), Set-Cookie gets the prefix + Path=/ and loses Domain; pages: Accept-Encoding identity, gzip undone, CSP dropped, `<script src="/__simab/shim.js" data-t="slug/name">` first in <head>; 3xx through the worker → 200 + `X-Simab-Location` (worker turns it into a redirect). WebSocket upgrade → raw pipe (`share_pipe`). Methods PUT/PATCH/HEAD/OPTIONS now reach the handler (405 outside share domains).
- Frontend: `gui/static/share-sw.js` (tab → project by client id; `simabClaim` = the page about to open, one tab at a time per URL; asks a page after a worker restart `simabWho`; workers by script URL), `share-shim.js` (sessionStorage, WebSocket → `/__simab/p/T/…`, `document.cookie` and `localStorage` per project, the page's own `serviceWorker.register` is a no-op). `app.js` `shareRows()` in web Settings.
- Gotchas: address bar shows the app's own paths (`/products`), the shared link stays `/<project>/<name>`; a reload goes server page → entry → page (two short hops). nginx in front must pass Host + Upgrade (already does) and accept any server_name. IndexedDB/Cache Storage are not split per project.
- Tests: `tests/test_share.py` (helpers, settings, link argv/0700, reaper, admin op, end-to-end through a real desktop App + socket forwarder + dev server: pages, assets, cookies, bodies, chunked, redirects, WebSocket, private sign-in flow, the computer's question, non-HTTP port, wrong secret), `tests/js/share_test.js` (shim + worker under node).

## 104. Dev servers: every port they serve, not only the first — v1.63.2 (commit 158ea7c)
- User view: the chip above the message box ("on your computer ● avahesab :6000 ↗ :6001 ↗ ■") shows one `:PORT ↗` link per local address the dev server printed (API + panel …), up to 8; each opens its own URL.
- Server: `pc_urls(text, seen)` (next to `PC_URL_RE`) = local URLs, one per port (0.0.0.0/[::] → localhost, no port → 80/443). `start_bg` keeps `x["urls"]` (searches only the new output + 300 chars), `x["url"]` = first (older UIs). `onpc --bg` start text and `ps` list all URLs.
- UI `chat.js` `setDevServers`: `x.urls || [x.url]` → `<a class="pc-port">:PORT ↗</a>` each; stopped → plain `:PORT`.
- Tests: `test_onpc.py` `Rules.test_dev_server_urls_one_per_port`, `chat_test.js` "dev server chip shows every port it serves".
- Follow-up in 1.63.0 (commit f61026f): HTTPS ports (`web_shares.tls`, checkbox "HTTPS"; the web side wraps the stream to the computer in TLS without checking the localhost certificate). A page that calls `http(s)://localhost:PORT` (its API, as on the computer) → the worker asks `GET /__simab/ports?t=` ([{port, t}], this project first, private ones only with the sign-in cookie) and sends it to that share with `X-Simab-From: <page share>`; the server then makes Origin/Referer `http(s)://localhost:<page port>`. The shim gets the same map in `data-p` for WebSockets to localhost:PORT. Cookies: one jar per PROJECT (`<slug>.name`), like localhost where cookies ignore the port.
- "Ask me" access (1.63.0, commit 460652d): `web_shares.ask` → access `private | ask | public` (`POST account/share/port {access}`; UI select "Who": Only me / Ask me / Anyone). A visitor without the sign-in gets a waiting page (`SHARE_WAIT_JS`): `POST /__simab/ask {t}` → id (one per ip+UA+link; ≤20 open per workspace, ≤5 per IP), `GET /__simab/ask?id=` → waiting | allowed (+ cookie `__simab_g.<slug>.<name>` once, Max-Age = 1 h / 24 h / 400 days) | denied | gone; 5 min (`SHARE_ASK_WAIT`). The owner is told by Web Push (`push_msgs` "Someone wants to open your link") + a modal in every open web window (`computers.js` `guestAsks`, polls `GET account/share/asks` every 3 s) + the computer itself: `POST /pc/guest {op: ask, id, text, until}` held until answered (PcHub `guests`, in `pc/asks` → modal + sound; app answers `POST pc/guest {id, answer}`), `{op: drop}` when answered elsewhere. Answers: deny / hour / day / always. Table `web_share_guests` (hash, ws, slug, name, label, ip, created, exp 0 = until revoked, last); Settings lists them with Revoke (`POST account/share/revoke {id = hash[:16]}`). Tests: `test_share.py` ask_me_* / owner_and_others.

## 104. Share: one answer per port — v1.63.1 (commit 61a2367)
- Bug (user screenshot): the computer asked "share port 6001 on the internet" again for every request of the page: only "always" was remembered. `PcHub.share_allowed` now also lets through `self.hour[project]` ("Allow all 1 hour") and `share_ok[(project, port)]` = 1 h after any yes ("Allow once" too, and the chat-in-auto automatic yes). Test: `test_share.py` test_a_new_port_is_asked_on_the_computer_first (once / hour → 4 requests, no new question).

## 105. QR code in the authenticator setup dialogs — v1.63.2 (commit 158ea7c)
- User complaint (screenshot): "Phone access" and "Two-step sign-in" only showed a button + the key, no QR. New `gui/static/qr.js` (no library): `SWQR.matrix/svg/dataUrl(text)` — QR byte mode, level M, versions 1–40, best of 8 masks. Both dialogs (`computers.js` mfaSetup, `app.js` totpSetup) now show `<img class="totp-qr" src=SWQR.dataUrl(d.uri)>` first, then "or open it in the app, or type the key". Loaded in `index.html` before app.js; added to `sw.js` SHELL (cache simab-shell-10); CSS `.totp-qr` 200px. CSP already allows `img-src data:`.
- Test: `tests/js/qr_test.js` decodes the drawn matrix with its own reader (finders, timing, alignment, format copies, RS syndromes per block, byte text) for v1…v10; run by `test_gui_server.py` FrontendJs.test_qr.

## 105. Share settings in the app too, one list for app + web, live state — v1.63.1 (commit 36c3976)
- Why (user): "I must be able to set everything myself" — the list was only in web Settings (and I had filled it in the database by hand).
- Storage: `~/.config/simabworkspace/share.json` of the server user (`SHARE_CFG_PY get|put`, 0600; `SHARE_PY` is another script, the devices sync) = the truth; `share_clean`, `share_edit(data, sub, body, host, hosts)` validate. App API (both app and web): `GET share`, `POST share/domain {domain, on}`, `POST share/port {project, slug?, name, port, access, tls, on, old?}`, `GET share/status` → `{status: {"slug/name": on | port-off | pc-off}}`. Web App gets `share_hook` (→ `ShareHub.sync(ws, data, host, check)`: refuses a domain of another workspace / the workspace's own address, then rewrites its tables) and `share_probe` (→ `ShareHub.probe`: `POST /pc/probe {ports}` on each computer → `{open}`, a connect test only). The web version reads share.json when a workspace loads and every 30 s (`ShareHub.pull` / `pull_loop`); the first time it writes its own tables there (migration). `main` (where private links sign in) = the Host of the last web edit (`ShareHub.mains`), else the one stored with a domain.
- Desktop app: `port_open(port)` for the state; Settings → "Share on your domain" (same `shareRows()` in app.js, guests/Revoke only on the web). Dots: green open now / amber computer connected, port not running / grey computer not connected; "Check again".
- Tests: `test_share.py` SharedSettings (app edits → web follows, migration, other workspace's domain, state here), EndToEnd test_status_through_the_computer.

## 106. Settings in tabs — v1.63.2 (commit 158ea7c)
- Why (user, screenshot): Settings had grown into one long page; the Share rows broke (the access select took the whole width and squeezed the text into a narrow column). «هر بخشش رو ببر توی یدونه تب جدا».
- `app.js` `settingsTabs(nodes)`: every `.sec` heading of the Settings body starts a tab — rail on the left (`.set-rail` / `.set-tab`), one `.set-group` shown (`.set-pane`); the chosen tab is kept in localStorage `sw-set-tab`. Phones (≤640 px): the rail becomes a scrolling row on top. Modal size `settings` (860 px). Share rows: `.share-who` select is `width:auto; flex:none`.
- Test: `tests/js/app_test.js` "settings shows prerequisites…" (tabs, one group shown, remembered).

## 107. One apps address for everybody: https://APPS/<user>/<project>/<name> — v1.64.0 (commit e9a32c8)
- Why (user): every user setting up a domain in the CDN was wrong. Not the workspace's own domain (asked first): apps there would run on the workspace's origin and could use its API with the visitor's sign-in cookie, and its own /sw.js, /api, /assets clash. So: one separate address set ONCE by the server's admin; it serves only the shared ports (no sign-in page, API, files).
- `web --share-domain apps.example.com` → `WebGate(share_domain=…)` → `ShareHub.host`; `is_host(Host)` first in `_web_dispatch`. Paths `/<user>/<project>/<name>/…`, worker `/__simab/p/<user>/<project>/<name>/…`, target t = "user/project/name" everywhere (shim: cookie prefix `user.project.`; worker caches ports per `user/project`). `ShareHub._split` → (user, project, name, rest); `SHARE_USER_RE`; user → workspace = newest `workspace.json` with that user (`_users`, 30 s cache), `user_of(ws)`, `base(ws)` = `https://APPS/<user>`.
- Sign-in cookie per user on the apps address: `__simab_share.<user>`; guests `__simab_g.<user>.<project>.<name>`; `__simab_last` = user/project/name. Private links → `https://<main>/__simab/share-auth?u=<user>&to=…` (the signed-in workspace must be that user's) → code → `https://APPS/__simab/auth`. `main_host` = Host of the last signed-in web API request (`note_main`, table `web_share_meta`).
- Settings: no domain list any more (`share/domain` → 404); "Your links: https://APPS/<user>/<project>/<name>"; share.json gets `base` from the web version (`pull`), so the app shows the links too. Per-user domain tables stay unused.
- Gotcha: all users' apps share the one apps origin — isolated from the workspace, not from each other (a hostile app of user A could read user B's private link if B opens A's app in the same browser). Per-user subdomains (wildcard DNS) would fix that.
- Deploy here: service ExecStart + `--share-domain cloud.simabt.com`; CDN record apps → same origin as the workspace.
- Tests: test_share.py updated (paths with the user, apps address, main host kept, SharedSettings base).

## 108. Computers dialog in tabs like Settings; the Permission tab tidied — v1.64.0 (commit 96a488b)
- Why (user, screenshot): Computers was one long page of cards; «مثل settings تب بندی کن» and everything from "Projects that may run here" down looked poor (bare checkboxes in a wrapped line, remembered commands as loose text).
- `computers.js` `open()`: no `.pc-card` any more — tabs This computer / Your computers / Commands run on / Permission / Phone access / Recent commands (web: only Your computers + Commands run on), same `.set-tabs/.set-rail/.set-tab/.set-pane/.set-group` classes as Settings, modal size `settings pcm`; chosen tab in localStorage `sw-pc-tab`; `open(project)` always starts on Commands run on.
- Permission: projects in a framed `.pc-box` ("All projects" + hint; untick → a grid of `.pc-proj` chips, ticked = accent border); remembered commands in a framed list (`.pc-tag` project + command + ✕, `.pc-empty` when none); Save row with a top divider (`.pc-save`).
- Tests: `tests/js/app_test.js` "Computers: in tabs like Settings…"; the Phone access test looks for `.set-group`. Tests close the dialog with `md.close()` (replaceChildren leaves Escape handlers that break the Ctrl+P test).

## 109. Dev servers in the sidebar: every port, live output, stop — v1.64.0 (commit 96a488b)
- Why (user): they build and run projects on their own computer now and want to see, for each project in the sidebar, which ports are running, read the output and stop them.
- `computers.js`: `poll()` keeps `S.localBg` (the `bg` list of `GET pc/asks` = dev servers started with `onpc --bg`, also `run-<id>` ones started from the phone) and calls `SW.renderProjects()` when name/state/urls change; `webPoll()` key now has the urls too (`S.remoteBg`).
- `SWComputers.devLines(p)` → `.cmd.dev-line` rows under the project (after the share lines in `projEl`, app.js): ● name, one `.dev-port` per URL (`:5173`, a link in the app; plain text on the web = localhost of that computer), ■ stop (`.dev-stop`); a server that stopped by itself shows ✗code and ✕ hides it (same `dismissed` map as the chat chips). Web: `run-<id>` of a run command is skipped (its run command row shows it already).
- Click → `devLog(x)`: live output every 1.5 s (`GET pc/bglog/<name>`) + ■ Stop (`POST pc/bgstop`); web → the existing `remoteLog` (`pc/remote-log` / `pc/remote-stop`, after `ensureUnlock`).
- `SWComputers.devBadge(p)`: closed project head shows `● :5173 :9090` (`.gb.dev`).
- No server change. CSS: `.dev-line …`, `.gb.dev` at the end of app.css.
- Tests: `tests/js/app_test.js` dev-server part of the Computers chat test (ports, href, other project, log dialog, ■ stop); fake `GET /api/pc/bglog/…`.

## 110. Shared links in the sidebar: who asks, who is online, who is let in — v1.64.0 (commit 96a488b)
- Why (user): see under each project what is on the internet and to what, and manage requests and the people connected.
- Sidebar (`app.js` `shareLines(p)` in `projEl`): one row per shared port of the project: dot (open / port not running / computer off, from `share/status`), "⇡ name → :port", "N ?" open requests, "N online", who may open it. Click → `shareDialog(x)`: link + Copy, "→ http(s)://localhost:PORT on your computer", Who select, Asking now (Deny / 1 hour / 24 hours / Always — web: `account/share/answer`, app: `pc/guest`), Online now (device · IP · you / let in / public link · since / last), Let in (Revoke → `POST share/revoke {id}`), Stop sharing. Refreshes every 5 s while open; `loadShare` every 30 s (status every 60 s).
- Server: `ShareHub._allowed` → "" | you | guest | anyone; `saw()` remembers (ws, link, ip, device, who) → first/last seen; `live(ws)` = {asks, guests, active (last 5 min, `SHARE_ONLINE`), at}. Web App: `share_live` / `share_revoke` hooks; `GET share` adds `live`. The app (no access to the web tables): `pull` writes `share-live.json` (`SHARE_CFG_PY live-put`, every 30 s and after revocations) and the app reads it (`live-get`); app revocations go into share.json `revoke` [ids], done and emptied by the next `pull` (the app hides them at once).
- Tests: `test_share.py` test_revoke_from_the_app_and_live_for_the_app, "online now" in the private sign-in test; `tests/js/app_test.js` "sidebar: links of a project on the internet…".

## 111. Script errors of a shared page in the server log — v1.64.0 (commit 96a488b)
- Why: a shared Angular panel showed a black page; nothing visible from the server. `share-shim.js` sends `error` / `unhandledrejection` (message, file:line, failed resource; ≤20 per page) with `navigator.sendBeacon('/__simab/log', {t, at, msg})`; `ShareHub.handle` logs `share page <t> <path>: <msg>` (≤60 a minute, control chars removed). Tests: share_test.js (beacons), test_share.py test_page_errors_go_to_the_log.

## 112. Local only project with its computer off: short error + hatched in the sidebar — unreleased
- Why: Files of a Local only project showed the whole `ssh … python3 -c <FS_PY>` command when the computer was off (`str(TimeoutExpired)` contains the command).
- Server: `remote_python` → TimeoutExpired = 504 "cannot reach the server: no answer in Ns"; other OSError/SubprocessError = strerror / class name, never the command. New `fs_remote(project, conf, args, **kw)` wraps it for Files list/read/change: a `localOnly` project + 502/504 → 503 "offline: the computer this project lives on is not connected".
- Sidebar: `.proj.pc-off` (hatched background, name dimmed + struck) when `p.localOnly` and `SWComputers.buildState(p.name).ok` is false — only after the first fresh answer (`SWComputers.fresh()`), never an old "off".
- Tests: `tests/test_offline_files.py`.

## 112. Share: new tabs of an app stay on its project; link window redesigned — v1.64.1 (commit 50807dc)
- Bug (user screenshot): after logging in, the Angular panel opened `/portal` in a NEW tab → no sessionStorage there → "Nothing is shared at this address". `SHARE_LOST_JS` now falls back to the `__simab_last` cookie (last project opened in this browser): `ShareHub._lost_js(h)` fills `@@LAST@@`.
- `shareDialog` redesigned: a head card (link in accent mono, state pill, "→ http(s)://localhost:PORT", Open ↗ / Copy link), "Who can open it" as a 3-button segmented control (`.seg` / `.seg-b.on`) with a one-line explanation, sections Asking now / Online now / Let in with count badges (`.share-sec`, `.share-n.some`) and row cards (`.share-row`).
- Tests: test_share.py (lost page with/without the cookie), app_test.js (badges, segmented control).

## 113. Revoke at once; question windows close only by their answer — v1.64.1 (commit f7c5727)
- Bug (user): after Revoke the guest could reload and still use the link. From the app the revocation waited for the web version's next read (30 s), and open connections (Angular/Vite WebSocket) stayed. Now: `ShareHub.guest_ok` → guest id (hash[:16]); `_allowed` sets `h.share_gid`; `dial(..., guest)` sends `{guest}` to `/pc/proxy`; `ShareHub.revoke` deletes the row, closes the guest's open sockets (`conns[gid]`) and drops it from "online". The computer: `pc.shareRevoked` (PC_DEFAULT, ≤500) refused in `serve_proxy` ("your access to this link was taken back"), `PcHub.share_revoke(gid)` closes its connections (`share_conns`); the app's `POST share/revoke` calls it at once (+ share.json `revoke` for the web tables).
- Bug (user): questions vanished when a finger touched beside them. `openModal({sticky: true})` ignores a mousedown on the overlay; used by "Run on this computer?" (`askModal`) and "Someone wants to open your link"; the toast "Claude … wants to run … click to answer" is sticky too.
- Tests: test_share.py (computer refuses a revoked guest, conns closed, online cleared), app_test.js (sticky modal stays on an outside touch).

## 114. Share: clean list in Settings; share a port from the project ⋯ menu — v1.64.1
- User complaint: Settings › Share on your domain was a broken narrow column (each row: link, a `select`, words wrapping one per line) and a crowded inline form. Now `shareRows` (app.js) draws one `share-row share-item` per link: status dot, `project · name → localhost:port`, the link, who tag, Manage (opens `shareDialog`), ✕ (stop). No inline form, no per-row select (who is changed in Manage).
- New `shareAddDialog(project, done)`: Name, Port, "The port speaks HTTPS", who as a segmented control, live preview of the link (`S.share.base/<project>/<name>`). Without a project it asks which one (Settings "+ Share a port"); from the project ⋯ menu ("Share a port on your domain…", `k` = count of that project's links) the project is preset. Same `POST share/port` as before.
- CSS: `.share-set`, `.share-item`, `.share-link`, `.share-add-row` (app.css, after `.share-empty`).
- Tests: app_test.js "share: a port is shared from the project ⋯ menu, project preset".

## 115. Share a port from a project: the dialog lists what that project shares already — v1.64.2
- `gui/static/app.js` `shareProjList(project, close)`: in `shareAddDialog` opened from a project's ⋯ menu, a "Shared now" list above the form (name → :port, link, who, Manage → closes and opens `shareDialog`). Hidden when nothing is shared.
- `gui/static/app.css` `.share-proj` spacing. Test: `tests/test_share.py` `ProjectDialog`.

## 116. Stop a shared port's program; see its output when the workspace started it — v1.64.2
- `gui/server.py`: `pc_port(url)`, `port_pids(port)` (lsof → fuser; Windows `netstat -ano`), `port_kill(pids)` (TERM, 3 s, KILL; Windows `taskkill /T /F`), `PcHub.stop_port(port)` (stops its dev server if ours, then the listeners; 404 if nothing).
- Routes: `POST pc/portstop {port}` (the app on the computer; 403 in the web version — never the server's processes), `POST pc/remote-portstop {port, dev?}` → computer op `portstop` (needs the MFA unlock, audited).
- `gui/static/app.js`: `shareDev`/`sharePortStop`/`shareProgram` — Manage dialog shows "Runs as NAME" + ▤ Output (`SWComputers.devLog`) + ■ Stop, or for a program started elsewhere ■ Stop only (no output to show); sidebar share line gets ■ while the port is on. `computers.js` exports `devLog`, `portOf`.
- Test: `tests/test_share.py` `PortStop`.

## 117. Windows: the app runs in Python UTF-8 mode ("'charmap' codec can't decode byte 0x90") — v1.64.3
- Cause: on Windows `open()`/`read_text()`/`subprocess(text=True)` without `encoding` use cp1252, so reading any UTF-8 file (Persian text, emoji) crashed requests with "internal error".
- `gui/server.py`: after `IS_WIN`, `os.environ["PYTHONUTF8"] = "1"` (every python started from the app); `ensure_running` starts `serve` with `-X utf8`; `main` `serve` without `sys.flags.utf8_mode` on Windows re-runs itself with `-X utf8` (`subprocess.call`).
- Test: `tests/test_windows.py` `Utf8Mode`.

## 118. Remove any project from the sidebar: list only, or also delete it on the server / this computer — v1.64.4
- Before: only hand-added (manual) projects had "Remove from list"; synced ones could only "Stop syncing…".
- `gui/static/app.js` `removeProjectDialog(p)`: project ⋯ → Remove… (every project except `shared`). Two checkboxes "Delete the folder on the server too" (not for Local only — its server folder is the computer's mount) and "…on this computer too" (desktop app, folder exists). Nothing ticked = list only. History kind `project-remove`.
- `gui/server.py` `App.remove_project(name, server, local)` + route `POST remove-project/NAME {server, local}`: synced → `mutagen sync terminate` FIRST (so a delete does not travel across), then forget Local only mount, drop manual entry, per-project settings and order; then delete. Delete errors come back in `errors`, the project is still removed from the list.
- `RMDIR_PY` / `rm_project_dir(path)`: same code runs locally (exec) and on the server (`remote_python`); refuses empty, `/`, home or any parent of home, paths with < 2 parts, mount points.
- Test: `tests/test_gui_server.py` `RemoveProject`.

## 119. Files tab looks like VS Code: coloured file icons, folder icons, indent guides, coloured code — v1.64.4
- `gui/static/files.js` (section "look"): `fileIcon(name, isDir, open)` — files get a small coloured badge by exact name (`ICON_NAME`: package.json, Dockerfile, CLAUDE.md, README.md, .gitignore…) or extension (`ICON_EXT`: GO, TS, JS, {}, PY, #, M↓…), default `≡`; folders get a CSS folder shape (`.ft-folder`, `.open` = outlined) coloured by name (`FOLDER`: src, node_modules, .git, .vscode, .claude, tests, dist…, default #dcb67a). Used in the tree rows and in Find file matches.
- Tree row: `.ft-guide` lines per depth level (left `13 + level*14`px), the caret is a CSS chevron (`.ft-caret.d`, `.open` rotates), rows 22px / 13px, selection = blue fill + border.
- File view: `highlight(text, path)` → spans from `tokenize(text, L)`; one small scanner, languages by extension (`EXT_LANG` → `LANGS`: c-like, go, py, sh, sql, yaml/toml/ini, json, css, html/xml/vue/svg, md). Classes `t-c` comment, `t-s` string, `t-n` number, `t-k` keyword, `t-x` control keyword, `t-f` call, `t-t` Type, `t-a` key/attr, `t-p` tag punctuation, `t-h` heading, `t-b` bold; colours = VS Code Dark+ in `app.css`. Files > 300 KB or unknown types stay plain. Joined tokens are always exactly the input text.
- `SW.codeTokens(text, path)` / `SW.fileIcon` are exposed for tests.
- Also fixed: `app.js` Share settings put `null` into `replaceChildren` when no program runs on the shared port (showed "null") → `|| ''`.
- Test: `tests/js/app_test.js` "Files tab…" (icons, guides, tokens for go/json/html/py/md).

## 120. Files tab: the file is edited right where it is shown, like VS Code (no Edit / Cancel mode) — v1.64.5
- Before: Edit swapped the coloured view for a plain textarea (no colours, no line numbers).
- `gui/static/files.js` `P.codeEditor(text, path)` (used by `P.content` for every text file, also empty ones): `.ft-nums` gutter + `.ft-stack` = `.ft-curline` (current line frame) + coloured `pre.ft-text` + a see-through `textarea.ft-input` on top with identical metrics (`12.5px/19px` mono, padding 8px 14px, tab-size 4, `white-space: pre`); only its caret and selection show (`color/-webkit-text-fill-color: transparent`). The textarea is as big as the `pre` (pre gets an extra `\n`), so only the outer view scrolls. On input: re-colour at once (< 100 KB, else after 120 ms), line numbers when the count changes. A last empty line shows after a final newline.
- Keys: Ctrl/⌘+S save, Tab inserts a tab, Enter keeps the line's indent (+1 step after `{ [ ( :`), via `execCommand('insertText')` so Ctrl+Z still works (fallback: set value).
- Header: Save + Revert only while there are unsaved changes (path gets ` •`). `P.edit` now only focuses the editor. `P.refresh(quiet)` no longer reloads the open file while it has changes or the editor has focus.
- `voice.js`: `.ft-input` gets no floating mic.
- Test: `tests/js/app_test.js` "Files tab…" (type, Enter indent, Ctrl+S write, quiet refresh keeps typing, Revert).


## 121. Windows: "Bad owner or permissions on C:\Users\…/.ssh/config" no longer stops the connection — v1.64.6
- Windows OpenSSH (and Git for Windows' ssh) refuse to read `~/.ssh/config` when its owner/ACL is "wrong" and fail every connection. A file given with `-F` is not checked.
- `gui/server.py` `win_ssh_config()` (Windows only, else `[]`): copies `~/.ssh/config` (or an empty file when there is none) to `config_dir()/ssh_config` when it differs, returns `["-F", that path]`. The user's Host/Include/Proxy lines keep working.
- Used right after `"ssh"` in `ssh_base()` (so also `remote_python` and the Computers link `pc_link_argv`), the ssh-copy-id fallback and the password key install (`["ssh", *win_ssh_config(), …]`).
- Not covered: mutagen's own ssh (it reads `~/.ssh/config` itself).
- Test: `tests/test_windows.py` `WinSshConfig`.

## 122. Builds on my computers: git commands run on the server (the computer's copy may have no .git) — v1.64.6
- Before: a synced project without ".git" on the computer → every `git …` from Claude failed: "not a git repository".
- `ONPC_PY` `hook()` → `git_stays_here(cmd, cwd)`: a command whose every part (split on `&& || ; | newline`) starts with `git` or `cd head tail grep wc sort echo true cat`, with at least one `git`, and a `.git` above `cwd` on the server, stays on the server. Not when a mount point is passed on the way up (Local only = sshfs mount of the computer's folder). `ONPC_PY` now imports `re`.
- `PC_HINT` tells Claude git commands run on the server.
- Test: `tests/test_onpc.py` `GitStaysOnServer`.

## 123. Computers window never scrolls sideways — v1.65.0
- `gui/static/app.css` after `.modal.pcm .set-title .muted`: `.set-pane` `overflow-x: hidden; overflow-wrap: anywhere`; `:where(.modal.pcm .set-pane *)` `min-width: 0; max-width: 100%` (zero specificity, own rules still win); rows `.pc-dev/.pc-build/.pc-actions/.setup-row` wrap; `.pc-this-main` min `min(200px,100%)`; buttons/pills/seg/tags `flex-shrink: 0`; `pre/code/.mono` wrap.
- Test: `tests/test_onpc.py` `ComputersModalNoSideScroll`.

## 124. Local only + heavy projects: heavy folders hidden from the server, request counter, faster mount — v1.65.0
- Before: Claude on the server scanned a Local only project through sshfs, one internet round trip per file; `git status` of Claude's start-up + its scans walked every file (node_modules, .git …) on every message → even "hi" was slow on big projects / weak internet.
- `SFTP_HIDE` + `sftp_hidden(parts)` (above `class SftpServer`): `node_modules __pycache__ .venv venv .gradle .next .nuxt .angular .turbo .parcel-cache .pytest_cache .mypy_cache .tox .dart_tool .pub-cache` at any depth (case-insensitive) → `SftpServer.local()` raises FileNotFoundError; `op_opendir` leaves them out. `.git` is listed but empty (nothing inside is reachable) → no repo on the mount (git does not cross the mount's filesystem), ripgrep still honours .gitignore. Bash runs on the computer, so commands still see everything.
- Stats: `sftp_stats()` {n, ms, hidden, dirs}; `SftpServer(stats=)` counts every request in `handle()` (`finally`), `self.last` = first two path parts set in `local()`; `dirs` capped at 500 keys. PC link: `self.fsstats` shared by all mounts, `_net_loop` → `net["ops"]` per second; `net_info()` adds `ops` + `files` {n, hidden, ms (avg here), busy: top 5 [path, count]}. `computers.js` `fsLine()` adds them to the `#pc-net` tooltip.
- Mount (`PC_MOUNT_PY`): `SSHFS_OPTS` tried in order — first `dcache_timeout=3,dcache_dir_timeout=20,dcache_link_timeout=60,max_conns=4`, then the old plain set (older sshfs that refuses an option). Stat cache stays 3 s because Bash changes files on the computer behind sshfs.
- `PC_LOCAL_HINT`: tells Claude the heavy folders are not shown, .git looks empty, git / looking inside them go through Bash; narrow Grep/Glob.
- Test: `tests/test_sftp.py`.

## 125. Local only: Claude's Grep / Glob run on the user's computer (like VS Code Remote) — v1.65.0
- Why: Claude stays on the server (never installed on personal computers); Grep/Glob over the sshfs mount = one internet round trip per file → minutes on big projects. Now one request per search; only the answer crosses the link. Read/Edit/Write stay on the mount (a few round trips per file).
- Server, `ONPC_PY`: `onpc --mcp` (Local only cwd) prints `{"mcpServers":{"pc":{stdio: python onpc --mcp-serve}}}`; `mcp_serve()` = MCP over stdio JSON lines (initialize echoes protocolVersion, tools/list = `MCP_TOOLS` Grep + Glob with Claude's own argument names, tools/call → `fs_call`, ping; notifications ignored). `fs_call(op, args)` → pinned/online computer → `POST /pc/fs {cwd, op, args}` → `{text}` or `{error}`; an old computer app (404 "not found") → "update it there; search with Bash meanwhile".
- `onpc --local` for Local only adds `permissions: allow mcp__pc__Grep/Glob, deny Grep/Glob`. `chat_remote_script`: `M=$(onpc --mcp)` → `${M:+--mcp-config "$M" --disallowedTools Grep,Glob}`.
- Computer: `PcLink.serve_fs` (same X-PC check, `map_path`, only `localOnly` projects) → `pc_grep` / `pc_glob` (module level, above `sftp_stats`). `pcfs_base` maps Claude's server path (or relative) to the local folder, refuses outside the project and SFTP_HIDE folders. `pc_files`: `rg --files --hidden -g !.git` → `git ls-files -co --exclude-standard -z` → os.walk; SFTP_HIDE/.git always out. `pc_grep`: ripgrep (`--hidden --max-columns 500`, -i -U -A/-B/-C --type -g, -l / -c / content) else Python `re` (count = matching lines, like rg -c); head_limit/offset; answer capped `PCFS_MAX` 200k chars. `pc_glob`: `glob_regex` (** / * ? {a,b} [..]), newest first, 100 max + Claude's truncation line. `NO_WINDOW` subprocess kwargs (no console flash on Windows). Counts go into `fsstats`.
- Chat UI: `chat.js` tool card name `mcp__pc__Grep|Glob` → `Grep|Glob` (same card). `PC_LOCAL_HINT` tells Claude to search with them.
- Test: `tests/test_sftp.py` `GlobRegex`, `PcGrepGlob`, `OnpcMcp`.

## 126. Local only: Read / Edit / Write on the computer too + compressed link — v1.65.0
- Goal (user): fastest result even on weak internet; Claude stays on the server. Every file tool = one request to the computer; the sshfs mount stays only for what Claude reads by itself (CLAUDE.md, .claude settings) and NotebookEdit.
- Computer: `pc_read` (numbered `"%6d\t"` lines, offset/limit, 2000 lines, line cut at 2000 chars, >256 KB without offset/limit → error, png/jpg/gif/webp ≤3.7 MB → `{image, mime}`, binary/PDF → error), `pc_edit` (exact + unique unless replace_all; CRLF file: Claude's \n turned into \r\n; empty old_string = new/empty file), `pc_write` (creates folders; keeps CRLF of an existing CRLF file); all write in place (`_put`, utf-8, newline=""), non-UTF-8 → "edit with Bash". `pcfs_base(heavy_ok=True)` for one-file tools (node_modules files readable). `PCFS_OPS` table; `serve_fs` reads its own body up to 30 MB (not `_body`'s 1 MB).
- onpc: `MCP_TOOLS` + Read/Edit/Write (Claude's argument names), `annotations.readOnlyHint` for `MCP_RO` (Grep Glob Read); image answers as MCP image content. `--local` allow adds `mcp__pc__Read`. Launch: `--disallowedTools Grep,Glob,Read,Edit,Write,MultiEdit`.
- Permissions: `pc_edit_verdict(tool, mode)` — `mcp__pc__Edit/Write`: acceptEdits/auto/bypass → allowed, plan → denied, default → the user is asked (like Claude's own Edit). Used in the chat session's `can_use_tool` branch (`answer_permission`).
- Link: `pc_link_argv` adds `-o Compression=yes` (all traffic: files, Bash output, sftp).
- Chat UI: `chat.js` `pcTool()` maps `mcp__pc__Grep|Glob|Read|Edit|Write` → Claude's names for cards, permission cards, phase line, agent lines (same diff views).
- `PC_LOCAL_HINT`: use mcp__pc__ tools, not cat/grep/sed in Bash.
- Test: `tests/test_sftp.py` `PcReadEditWrite`, `PcEditPermission`.

## 127. Choose the computer per chat + a default computer for all projects — v1.65.0
- Order onpc follows (`ONPC_PY pinned(cwd, why)`): this chat → the project (`pins.json` {path: id}) → the default (`pins.json["*"]`) → any connected. Messages name the reason (`CHOSEN`: "chosen for this chat" / "…project" / "your default computer"). Used by run, `--bg` start and the `pc` MCP file tools.
- The chat's choice reaches onpc two ways: `SIMAB_PC=<id>` exported by `chat_remote_script(…, pc)` when Claude starts (make_argv gets `pc` only when set), and `~/.cache/simabworkspace/pc/chatpins.json` {relay key: id | ""} written at once on a change (`PC_ADMIN_PY chatpin KEY DEV`, max 300). A key present in chatpins wins over SIMAB_PC ("" = back to the project's choice).
- `PC_ADMIN_PY default DEV` ("" removes); `list` returns `default`; API `POST pc/default {dev}`; `pc_devices()` passes `default`.
- Chat: ws `{t: "pc", pc: id | ""}` → `ChatSession.set_pc` (spec.pc, chatpins over ssh in a thread, `_pc` event, `Store.set_chat_pc(project, conversation, id)` → `projects[p].chatPc` max 200; also saved when the conversation id first appears). `build_chat` takes `spec.pc` or the remembered one of the resumed conversation.
- UI: the chat's ⚒ chip shows the computer name; with 2+ computers it is clickable (`chatPcMenu`): "Project setting (…)" / each computer. Computers → Commands run on: a "Default computer" row (`select.pc-default`) above the projects. `buildState(name, d, chatPc)`.
- Tests: `test_onpc.py` (order chat/project/default, admin ops, SIMAB_PC in the script, Store), `app_test.js` (chat state text, default select posts).

## 127. Chat result line shows the model's share; Local only tool calls run side by side — v1.65.1
- `chat.js` `onResult`: `4.2s (model 3.6s)` from `duration_ms` / `duration_api_ms` (the rest = tools, link, start-up) — tells whether slowness is the model or us.
- `ONPC_PY` `mcp_serve()`: each `tools/call` in its own thread (`call()`), answers written under a lock (`reply()`); stdin closed → waits for running calls (≤330 s). Claude's parallel Reads = one round trip, not N. The computer's server is a ThreadingHTTPServer and the ssh link carries many channels, so nothing else changed.
- Test: `tests/js/chat_test.js` "result line shows the model's share of the time"; `tests/test_sftp.py` `OnpcMcp`.

## 128. Local only: one connection to the computer for the whole chat (no channel per request) — v1.65.1
- Before: each MCP tool call opened a new channel over the ssh link (1 round trip) then asked (1 more) → 2 round trips per Read/Edit/Grep.
- Computer: `PcHub.serve_fsmux` (`POST /pc/fsmux`, same X-PC check) answers 200 and keeps the connection: frames `>I length + JSON {id, cwd, op, args}` → each in its own thread → `>I length + JSON {id, …answer}` (written under a lock, counted in `meter`). `serve_fs`'s work moved into `PcHub.fs_do(b, c)` (shared; `_code` only for the one-shot route).
- Server, `ONPC_PY` class `Mux` (one per `mcp_serve`): opened on the first call under `open_lock` (calls at the same moment share it — a test caught each opening its own), `_reader` thread hands answers to waiters by id; link drop → waiting calls get "lost — may or may not have been done, read again before retrying"; send failed → "try again". Computer app without /pc/fsmux (404) → `old` → `fs_call` per request.
- Test: `tests/test_sftp.py` `OneConnection` (4 calls, answers out of order, exactly 1 connection), `ComputerSideMux`.

## 129. Sidebar: "+ run command" on hover; many run commands fold behind "N more" — v1.65.1
- `app.js` project row: the run-command rows are collected in `cmdRows`; with more than `CMD_LIMIT + 1` (5+1) the rows after the 5th get class `extra` (a running one never does) and a `.cmd-more` button "▾ N more" / "▴ less" toggles `all-cmds` on `.proj-body` (no re-render). Open projects kept in `S.cmdsOpen` / localStorage `sw-cmds-open`.
- "+ run command" (`.add-cmd`) is always added; when the project already has commands it has class `hov` → only visible on `.proj:hover` (always on touch screens, `@media (hover: none)`). CSS in `app.css` next to `.add-link`.
- Test: `tests/js/app_test.js` "run commands: \"+ run command\" on hover, many fold behind \"N more\"".

## 129. Local only keeps its quality on any line: fast dead-line detection, fast reconnect, heartbeat, safe retry — v1.65.1
- Link (`pc_link_argv`): ServerAlive 5 s × 3 (~15 s to notice a dead line, was 60). Replaced IN PLACE in `ssh_base`'s list — for ssh the first value of an option wins, a later `-o` is ignored.
- Reconnect (`PcHub._loop`): back-off doubles up to `PC_RETRY_MAX` = 10 s (was 60).
- `PcHub.serve_fsmux`: `{op: "ping"}` answered at once with `{id, pong}` (not in a thread).
- `ONPC_PY` `Mux` rewritten: `_conn` (one opener under `open_lock`), `_reader(s, st)` (st.rx = last frame; on drop sets every waiter of that socket), `_heart(s, st)`: ping every `ping` 5 s while a call waits / `idle` 20 s otherwise; no frame for `dead` 12 s after a ping → `_kill` (shutdown) → waiters fail now. `_once` → (answer, error, lost). `call`: lost + op in `SAFE` (read grep glob write) → once more on a new connection; edit never (told to read again). `big()`: Write > 1 MB and image Reads go alone (`fs_call`) so they never hold up small ones.
- Test: `tests/test_sftp.py` `DeadLine` (mute first line → Read retried on a 2nd connection in < 5 s; Edit not repeated; big(); keepalive values).

## 128. Where a chat works: a tiny badge at the top right of every chat — v1.65.0
- `chat.js setWhere(text, title, cls, onclick)`: the `.pc-where` badge lives in `this.body` (absolute, top right, 10.5px), no longer in the status line.
- `computers.js decorate()`: always shown — `▣ server` / `⚒ <computer name(s)>` / `⌂ <computer>` (+ ` · off`, ` ▾`); `buildState` now returns `dev` (name) for every case.
- Click (`whereMenu`): My computers → `chatPcMenu` (Project setting (…) / each computer / "Project setting… (Computers)"); server or Local only → "Run on my computers… (Computers settings)" opens Computers at that project.
- Test: `app_test.js` (badge in chat.body, server text + menu, computer name + chat menu).

## 130. Each Local only chat shows its line to the computer (top right): connections, round trip, colour — v1.65.2
- `ONPC_PY` `Mux`: `/pc/fsmux` sends `X-Chat: $SIMAB_CHAT` (the relay key); `_reader` measures each pong (`st.rtt` = rx − sent), the next ping carries it `{op: ping, rtt}`.
- Computer: `PcHub.chatlinks` {key: {n, rtt, at}}; `serve_fsmux` counts n up/down (finally), stores the chat's rtt from its pings. `PcHub.chat_links()` → {key: {n, rtt (≤60 s old, else null)}}, drops closed chats after 2 min; `net_info()["chats"]`.
- UI: `computers.js` `netBox` fires `sw-pc-net` (every 1 s poll); `chat.js` `P.paintLink(n)` fills `.chat-link` (absolute top right of `.chat-body`) only for `localOnly` projects in the app: "1 conn · 90 ms · fast"; rtt = the chat's own, else the link's; green < 150, yellow < 400, red slower / offline; tooltip explains. CSS `.chat-link` + `.q-fast/.q-slow/.q-bad/.q-off` in `app.css`.
- Test: `tests/test_sftp.py` `ChatLinkBadge`; `tests/js/chat_test.js` "Local only chat shows its connections, round trip and colour".

## 131. Chat top right: line badge and where chip side by side (they overlapped) — v1.65.3
- `chat.js`: `this.topRight` = `.chat-tr` (absolute top right of `.chat-body`, flex, gap 6) holds `linkEl` then `whereEl` (`setWhere` appends there, not to `body`).
- `app.css`: `.chat-tr`; `.chat-tr > .pc-where` static (no own absolute); `.chat-link` same look as `.pc-where` (mono 10.5px, 16px line, radius 8).
- Test: `tests/js/app_test.js` (whereEl in topRight, after the badge).

## 132. A Local only project opened on ANOTHER of my computers: owner known everywhere, nothing from this disk — v1.65.4
- Bugs (user): on a second computer the chip said "⌂ PC · off" while the owner was online (owner only in the first computer's own settings), and @ listed the second computer's same-path folder.
- Server: `PC_ADMIN_PY builds PATH local DEV` now pins DEV (the owner) in pins.json (before: only for "computers") → `pc_devices()` "pins" has the owner on every computer; onpc's `pinned()` sends Bash / file tools only to the owner. The project's computer passes its id when making it Local only; `pc_devices()` on the owner writes a missing pin for older projects; a change of owners → `invalidate()`.
- `App.projects()`: owner from the cached `_pc_cache` (builds local + pin) → `localOnly`; not this computer's id → `local=""`, `localExists=False`, `elsewhere=True` (same as the web version: Files tab, @, Changes, delete, open folder use the server / are off).
- @ list (`project_files`): Local only without a folder here → `PC_FILES_PY` on the server (cd mount; `onpc --fs files {}`) → owner's `PCFS_OPS["files"]` = `pc_files()` (ripgrep / git / walk, heavy folders out) — one request, not a walk of the mount. New `onpc --fs OP JSON` (one file request → JSON).
- `computers.js` `buildState`: owner = `d.pins[name] || pr.localOnly`.
- Test: `tests/test_sftp.py` `OtherComputersProject`, `OwnerKnownEverywhere`; `tests/test_onpc.py` `LocalOnlyApp` (builds call carries the id).

## 133. A key path with a space (macOS user "simab co") broke every ssh: IdentityFile quoted + old configs healed — v1.65.5
- Bug (user, Mac): "~/.ssh/config line 33: keyword identityfile extra arguments at end of line … terminating, 1 bad configuration options" → Claude stopped (exit 255), nothing over ssh worked. `write_server_conf` (gui) and `write_ssh_config` (simabworkspace.sh) wrote `IdentityFile /Users/simab co/…` unquoted; ssh refuses the whole file.
- `ssh_cfg_value(v)`: quoted when it has a space (used by `write_server_conf` and `write_vscode_ssh_alias`, which had its own copy). Bash: `_k` quoted with `case *" "*`.
- `heal_ssh_config(path)`: inside OUR marked blocks only (RC_MARK_*, GUI_MARK_*), an unquoted IdentityFile with a space gets quotes; the user's own lines are never touched. Called at the start of `serve()` (logged), so an installed app repairs the file on its next start — the user does nothing.
- Test: `tests/test_ssh_config_space.py` (incl. `ssh -F … -G` accepts what we write).

## 134. The space-path fix did not reach the user's Mac: every ssh now gets a repaired copy; the whole file is healed — v1.65.6
- User: after 1.65.5 the Mac still showed "~/.ssh/config line 33: keyword identityfile extra arguments". 1.65.5 healed only lines inside OUR marked blocks and only at `serve()` start — a bad line elsewhere (or a start path that skipped it) left every ssh dead.
- `SSH_PATH_LINE` / `quote_ssh_paths(text)`: IdentityFile / CertificateFile (space or `=`) with an unquoted value containing a space → quoted. Such a line is never valid for ssh, so quoting cannot break a working file.
- `win_ssh_config()` (all three ssh call sites; name kept): Windows → always a copy (as before); any OS → when quoting changes the user's file, `-F <config dir>/ssh_config` = the repaired copy (0600); a good file → [] (the user's own). So the app's ssh works at once, healed file or not.
- `heal_ssh_config()`: the WHOLE file now (not only our blocks), backup `~/.ssh/config.simab-backup` first; still at `serve()` start (Mutagen / the user's own ssh read the file itself).
- Test: `tests/test_ssh_config_space.py` (repaired copy reaches `ssh_base`, backup, good lines untouched, `ssh -G` accepts).

## 135. The owner pin is written on every connect (web / phone showed "PC · off") — v1.65.7
- User (phone, web version): a Local only chat said "⌂ PC · off" while the computer was on. Server `pins.json` was `{}`: 1.65.4 wrote the owner only from `pc_devices()` of the owner app (when its window asks for Computers info) — never for a long-running app or a closed window.
- `PC_MOUNT_PY mount`: after mounting, pins every mount's real path to `cfg["dev"]` (atomic, other pins kept). `PcHub.mount` runs on every connect of the owner app, so the owner is on the server within seconds — mount failing or not.
- Test: `tests/test_sftp.py` `MountRecordsTheOwner`.

## 136. Web version / phone: each Local only chat shows its line too (connections, round trip, colour) — v1.65.8
- Before: `paintLink` hid the badge when `S.web` (the numbers came from the computer's app, which the web cannot ask) — the phone showed only the computer's name.
- `ONPC_PY` `Mux.note(n, rtt)`: on open (1, null), on every pong (1, rtt), on drop (0) → `~/.cache/simabworkspace/pc/links/<chat key>.json` {n, rtt, at, dev} (atomic). `Mux._open` keeps `self.dev`.
- `PC_LINKS_PY` (server): all link files → {"chats": {key: {n, rtt (null if > 60 s old)}}}; files > 10 min removed. `App.web_net()` (2.5 s cache) for `GET pc/net` in the web version.
- `computers.js` `pollNet`: web → every 3 s when a Local only project exists (sidebar bars stay app-only). `chat.js` `paintLink`: shown in the web too; "off" when the project's computer is not connected (`SWComputers.buildState(p).ok`) — in the app as well.
- Test: `tests/test_sftp.py` `WebSeesTheLine`; `tests/js/chat_test.js` (web case).

## 137. Local only opened elsewhere (web, phone, another computer): Changes/git run on the owner computer; Bash output live in the web — v1.65.8
- Found by an audit of `S.web` gaps (user asked "anything else missing on the phone / web?").
- git: the mount's `.git` is empty, so the Changes panel found no repo elsewhere. Computer: `pc_git` (op "git": {prog git|cat, argv, repo, stdin b64} → {code, out b64, err}) and `pc_repos` (op "repos": `find_local_repos` + `local_repo_ok` + `real_repos` on the local folder). The server is not trusted: `PCGIT_SUBS` allowlist (the panel's subcommands), `config` only with `--get`, no arg starting with `PCGIT_BAD` (--upload-pack, --receive-pack, --exec, --config, --git-dir, --work-tree, --ext-diff, --textconv); paths through `pcfs_base`. Server: `onpc --git PROG ARGV-JSON REPO` (stdin passed, stdout/stderr/exit like git's); `GitRepo.run` for a `localOnly` project not here → `cd <mount> && "$HOME/.local/bin/onpc" --git …`; `git_repos` → `PC_FILES_PY <mount> repos`. `PC_FILES_PY` takes the op as argv[2] (default files).
- Live output: `ONPC_PY` `RunNote` in `send()` (only with SIMAB_CHAT) writes `D/runs/<chat>/<id>.json` {id, cmd, dev, start, state running|done, code} + `.log` (first 2 MB). `PC_RUNS_PY <chat>`: last 5 of 10 min with the last 64 KB of output; files > 1 day removed. `App.web_runs(chat)` → `GET pc/webruns/<chat>` (web only). `computers.js` `webRuns()` every 2 s for busy chats of local/computers projects → `tab.pcRunView(run, out, dev)`; a run first seen already done is skipped (not this card's).
- Bug fixed on the way: `GET pc/net` (web badge of §136) and `webruns` sat after `if self.web: raise 403` in `pc_api` — moved above it (the test now calls the route).
- Test: `tests/test_sftp.py` `GitOnTheOwner` (real git; blocked options), `WebSeesLiveOutput`, `WebSeesTheLine` (route); `tests/js/app_test.js` "web: a chat's command on my computer shows live…".

## 138. The chat badge always said "0 conns" — v1.65.9
- Cause: Claude starts an MCP server with only a few variables (HOME, PATH…): `SIMAB_CHAT` never reached `onpc --mcp-serve`, so `/pc/fsmux` came with no chat key (filed under "?") and the web link files were not written. `onpc --mcp` now puts `{"env": {SIMAB_CHAT, SIMAB_PC}}` (those set) into the MCP config.
- Bash commands count too: `PcHub.chat_links()` adds the chat's runs in state running/asking (`self.runs`); `PC_LINKS_PY` adds running `RunNote`s (< 1 h) per chat (web / phone).
- `chat.js` `paintLink`: the link-wide fallback rtt is rounded (it is a float: "4.5 ms").
- Test: `tests/test_sftp.py` `ChatLinkBadge` (running commands count, MCP config carries the key).

## 139. Share on your domain: the small pages (Asking…, Opening…, Not found, Sign in) get a real design — v1.65.10
- `share_page()` (gui/server.py, before `share_js`) now draws one centred card: "Simab Workspace" label, the text, buttons; light/dark from `prefers-color-scheme`; CSS in `SHARE_PAGE_CSS`.
- `share_page(..., busy=True)` shows a spinner (Asking…, Opening…). `SHARE_WAIT_JS` `say(text, busy)` turns it off on a final answer (denied / no answer) and on while polling.
- "I am the owner — sign in" and "Sign in" are full-width buttons (`.btn`), "Ask again" the blue main button.
- Tests: tests/test_share.py `SharePageLook` + checks in `visitor_asks`.

## 140. Deny list asks instead of refusing; `onserver ` keeps a Bash command on the server — v1.65.10
- User's wish (2026-11-22): a command on a computer's deny list is no longer refused — the computer ASKS every time, and runs it if the user allows. `pc_guard` = allowed projects only (still deny); new `pc_denied(c, cmd)` → reason; `pc_decide` returns `("ask", why)` for it, before mode/allow/Always/1 hour. Hooked chat-mode path in `PcHub.run` does the same.
- `PcHub.ask(..., warn)`: the ask carries `warn`; an answer of always/hour on it counts as once (never remembered).
- UI: `computers.js` never auto-answers an ask with `warn` (chat in auto, mode change to all/chat); modal and chat card show `⚠ warn` and only Allow once / Deny (`.pc-warn` in app.css).
- `onserver CMD`: the hook (`hook()` inside `ONPC_PY`) strips the prefix and leaves the command on the server. `PC_ONSERVER_HINT` is appended to `PC_HINT` and `PC_LOCAL_HINT`: Claude uses it only when the user explicitly asks to run on the server.
- Tests: tests/test_onpc.py `test_deny_list_always_asks`, `test_denied_by_the_user_or_the_list`, `test_onserver_prefix_stays_here`, `DenyListAskNeverAuto`.

## 141. Terminal: Ctrl+C / Ctrl+V copy and paste without Shift
- User's wish (2026-11-23): copy/paste in terminals without Shift. `Tab.prototype.keyFilter` (gui/static/app.js): Ctrl+C copies when the terminal has a selection (then clears it), otherwise stays ^C for the shell; Ctrl+V lets the browser paste. Ctrl+Shift+C/V still work; Ctrl+Alt/Meta combos go to the terminal.
- Context menu shows Ctrl+C / Ctrl+V; paste toasts say Ctrl+V.
- Test: tests/js/app_test.js `terminalCopyPasteWithoutShift`.

## 142. Local only: a chat mounts the project folder before Claude starts; failures say whose problem it is
- Bug (2026-11-23): a new Local only project, chat opened at once → `cd ~/.simab-mnt/<name> || exit 97` ("project folder was not found on the server"): the mount runs in the background after connect (or failed, e.g. no sshfs), and the chat did not wait for it.
- `PcHub.ensure_mount(name, force)` (gui/server.py) → "" or a plain reason: computer still connecting / not connected (with `PcHub.error`) / link failed during mount (sshfs message) / server has no sshfs / server folder not empty. Mounts now if connected and not mounted (or force). `mount()` is serialized with `PcHub.mount_lock`.
- `_create_session` puts `built["prepare"]`; `ChatSession._connect("start")` calls it first (forced when the last exit was 96/97) and logs a non-empty reason as `_error` in the chat (never raises: a send must not break the socket).
- `chat_remote_script`: a `~/.simab-mnt/` path whose cd fails prints "lives on your computer … not reachable from the server" and exits **96** (other projects keep 97). chat.js `_exit` 96 → link dropped / computer off, asleep or not connected.
- Test: tests/test_onpc.py `LocalOnlyApp.test_chat_mounts_the_folder_before_claude_starts`.

## 143. Chat survives a shaky internet: a frozen link is dropped and attached again, a failed retry is tried again
- Problem: on a bad line the chat's SSH link froze without closing (ssh noticed only after ≥60 s), so the chat sat on "requesting… · quiet for 2m"; and when the first reattach failed because the line was still down, the chat gave up (`_exit`).
- `CHAT_RELAY_PY` tail loop: when nothing was sent for `HB` = 5 s it prints `{"type":"_sw_relay","state":"hb"}` (not counted in `relay_off`).
- `ChatSession`: `_relay_marker` sets `_hb` on "hb"; `_read_out` stamps `_rx_at` on every line; new `_watch_link` thread (started in `_connect`) kills the ssh process when the relay beats (`_hb`) and nothing arrived for `LINK_DEAD` = 20 s → the normal reconnect attaches again (nothing lost, never a second Claude).
- `_read_out`: reconnects while `relay_on or reconnecting` (backoff 1,2,4,8,15 s) — a failed try no longer ends the chat.
- Relay ssh argv gets `-o ConnectTimeout=15` so a try over a dead line fails fast.
- Tests: tests/test_chat_relay.py `test_frozen_link_is_dropped_and_attached_again` (SIGSTOP on the relay), `test_a_failed_reconnect_is_tried_again`.

## 144. "Cannot read properties of undefined (reading 'FilesTab')" on a slow line: the app starts only after all scripts ran
- Problem: app.js booted on `fonts.then(boot)`. While the parser still waited for a slow chat.js / files.js, `/api/state` could come back first; `addTab` then hit `window.SWFiles` = undefined → "Cannot reach the app".
- app.js (end): `Promise.all([fonts, scriptsLoaded()]).then(boot)`; `scriptsLoaded` waits for `DOMContentLoaded` while `document.readyState === 'loading'`.
- sw.js: offline, a missing script no longer gets the HTML page (`caches.match('/')` only for `req.mode === 'navigate'`, else `Response.error()`); cache `simab-shell-11`.
- Test: tests/js/app_test.js loads app.js with `readyState = 'loading'`, checks no `/api/state` call before the other scripts load, then fires DOMContentLoaded.

## 145. Sidebar project groups (many projects): vertical group tabs beside the list, All by default, a colour per group; drag order is really saved now
- Store: `set_group(project, group)` (≤40 chars, spaces squeezed, "" = none) in `data["projects"][name]["group"]`; `rename_group(old, new)` renames every project of a group (new "" = Ungroup) and moves its colour; `set_group_color(group, color)` / `group_colors()` in db key `groupColors` ("" = automatic). `merge_projects` returns `group`; `App.projects` adds `groupColor`.
- API: `POST /api/group/<name> {group}`, `POST /api/groups/rename {from, to}`, `POST /api/groups/color {group, color}`.
- Bug fixed: the drag-order route was `("PUT", "projects/order")` but `route` holds only the first path part (and the local server answers PUT with 405), so the order was never saved. Now `POST /api/projects/order`, matched as `route == ("POST","projects") and parts[1:] == ["order"]`; the list keeps up to 2000 names (was 200).
- app.js `renderProjects`: once any group exists `#projects.grouped` = `.pg-strip` (vertical tabs: All + one per group, text vertical via `writing-mode: vertical-rl` + rotate 180°, count, colour `--gc`) + `.pg-list` (border in the tab's colour). Both elements are kept across repaints (the list keeps its scroll). Chosen tab in localStorage `sw-group-tab` (gone group → All). A filter searches every project (also by group name). Group order = order of its first project; colour = `groupColor` or `autoColor('group:'+name)`.
- Tab menu (click the active tab again, or right-click): Rename group…, Colour… (palette like project colour), Ungroup.
- Project ⋯ menu: `Group…` → dialog: existing groups (coloured) as buttons, new name + Add (Enter), No group.
- Drag: a project onto a group tab moves it into that group; onto a project = reorder computed on the whole `S.projects` (projects of other tabs keep their place). `setupProjDrag` is attached once (it used to add listeners on every render).
- CSS: `.pg-strip`, `.pg-list`, `.pg-tab(.on/.drop-in)`, `.pg-label`, `.pg-n`, `.pgroup-pick`.
- Tests: tests/test_gui_server.py `test_project_group`, `test_project_group_and_order_routes`; tests/js/app_test.js 'project groups: …'.

## 146. Claude's "API Error: …" (server lost its link to Anthropic, overload, login…) is shown once, with a plain reason and Retry
- Before: the same `API Error: Can't reach the API server … (EAI_AGAIN)` text showed twice (as an answer bubble and red under the result line) with no hint what broke and no way to resend.
- chat.js `onAssistant`: an assistant message with `model: '<synthetic>'` whose text starts `API Error` is not drawn (its drafts are removed); the result line shows it.
- chat.js `apiErrorHint(text)` (also `P.apiErrorHint`): network/DNS (EAI_AGAIN, ENOTFOUND, ECONNREFUSED/RESET, ETIMEDOUT, "Can't reach", "Connection error", "fetch failed") → "The server could not reach Claude (its internet or DNS, not your computer)…"; overloaded/529; rate limit/429; 401/403/login; other 5xx/timeout. Anything else → no hint.
- `onResult`: on an error with a hint, under the error text a `.rl-hint` line and a `↻ Retry` button (`.rl-retry`, not on replay) that sends the last entry of `this.history` again via `P.resend(text)`: puts it in the box, `submit()`, then puts back what you were typing (and your attachments, which are not resent). If not sent (offline) and the box was empty, the text stays in the box.
- CSS: `.result-line .rl-hint`, `.result-line .rl-retry`.
- Test: tests/js/chat_test.js 'API error: shown once …'.

## 147. A script whose download broke is fetched again before the app starts (Windows / WSL: still "reading 'FilesTab'")
- Problem: on Windows (app in WSL, window in Edge over the localhost link) a dropped download of files.js fails silently (no window error); `window.SWFiles` stays undefined → "Cannot reach the app".
- app.js (end): after fonts + DOMContentLoaded, `missingParts(4)` checks `PARTS` (SWChat chat.js, SWFiles files.js — used without a check; the others are optional); each missing one is added again as `<script src="X.js?r=…">`, 400 ms pause, up to 4 rounds; still missing → page "Could not load the app — files.js … did not load — reload the page" instead of a TypeError. `SW._missingParts` exposed for the test.
- Test: tests/js/app_test.js "a script whose download broke is fetched again before the app starts" (last test: it waits, so it must not run before the others).

## 148. Release CI: no test run, the release is out ~30 s after the tag
- `.github/workflows/release.yml`: the "Tests" step (full suite, `continue-on-error: true` — it never blocked anything) is gone; Build + Publish stay. Targeted tests run before tagging instead.

## 149. Project groups: drag a project onto a group tab, onto All (out of its group) or onto + (new group); + makes an empty group
- app.js: the group strip is always shown (All, groups, `+` = `.pg-tab.pg-add`, `data-add`). `newGroup(p)` asks a name: with a project → `setGroup(p, g)` + opens that tab; without → the empty group is kept in localStorage `sw-new-groups` (`newGroups()` / `setNewGroups()`, pruned once a project has it; rename / ungroup update it) and `groupNames()` lists it after the real ones.
- Drag (`setupProjDrag`): every strip tab lights up (`drop-in`); drop on All → `setGroup(p, '')`, on `+` → `newGroup(p)`, on a group → `setGroup(p, g)`.
- app.css: `.pg-tab.pg-add` (horizontal "+").
- Test: tests/js/app_test.js "project groups: …" (drag onto Clients / All / +, + clicked → empty tab with 0, a project in it prunes `sw-new-groups`); tests/js/dom.js got `closest()`.

## 150. A group never vanishes by itself (last project moved out, or a refresh with an older list)
- Problem: groups were only what the projects named, so moving the last project out of a group (or a periodic refresh answering with the list from before the move) made the group's tab vanish.
- app.js: `setGroup` adds the project's old group to `sw-new-groups`; `setNewGroups` only drops duplicates (no longer drops groups that have projects). A group goes only with Ungroup / rename (`renameGroup` maps it in the list).
- Test: tests/js/app_test.js "project groups: …" (Clients stays with 0 after its last project moved, Later survives a stale list, Ungroup removes it).

## 151. Mac: a project put in a group jumped back and then returned (a refresh already on its way carried the old list)
- Problem: a periodic `GET /api/projects` asked before the move answered after it (slow link, e.g. Mac) with the list from before → the project jumped back to its old group, then the next refresh put it back.
- app.js: `projChanged()` bumps `S.projGen` before and after `setGroup`, `renameGroup` and the drag reorder (`projects/order`); `refreshProjects` remembers `S.projGen` when it asks and drops the answer if it changed meanwhile. `SW.refreshProjects` exposed for the test.
- Test: tests/js/app_test.js "project groups: …" (a held refresh released after a drag onto Later does not move it back); the fetch mock holds `/api/projects` while `global.holdProjects` is set.

## 152. A project added on another device can be removed from this device's list
- Problem: projects shared from another device (`source: "shared"`) had no Remove in the ⋯ menu, and `remove_project` refused them.
- server.py: `remove_project` on a shared project stores its remote path in the `hiddenShared` state key (no folder delete: that belongs to the owner) and drops it from the order; `projects()` skips shared projects whose remote is in `hiddenShared`.
- app.js: the ⋯ menu always shows Remove…; `removeProjectDialog` offers no delete boxes for a shared project and says it stays on the device that added it.
- Test: tests/test_devices.py `test_a_shared_project_can_be_removed_from_this_list`.

## 153. Setting "Keep the message box shown": a chat no longer hides its message box when you are away
- Problem: a chat hides its message box 3 s after you leave its tab (or the window goes to the background); some users want it always there.
- server.py: `DEFAULT_SETTINGS["keepComposer"] = False`.
- app.js: `chk('keepComposer', 'Keep the message box shown', …)` under Claude in both settings dialogs (web and installed app).
- chat.js: `updateAway` treats `SW.S.settings.keepComposer` like being present (box shown, an away box comes back within 1 s).
- Test: tests/js/chat_test.js "the message box hides after 3 seconds away …" (with the setting: never hidden).

## 154. Project groups, group colours and the project order are the same on every device (app ↔ web)
- Problem: groups, group colours and the order lived only in each device's own database, so groups made on the laptop never showed on the web (and back). The same folder may also have another name on each device (sanam / sanammarket).
- server.py: `SHARE_PY` keeps `layout` in devices.json: `groups` {folder key: [group, at]}, `colors` {group: [colour, at]}, `order` [[folder keys], at]; newest change wins, `at` 0 (a device's first list) only where nothing is yet. `layout_key(remote)` = the server folder (`/home/U/x` = `~/x` = `x`).
- server.py App: `layout_changed(names, colors, order)` queues changes (`_layout_out`) and kicks the share loop; `share_sync` sends them (+ `_layout_seed()` on the first round), puts them back if the call fails, and `_layout_apply` writes the answer into the store (group per project, `groupColors`, `projectOrder`) unless new changes are waiting. Shared projects now carry `group`.
- Routes `group/<p>`, `groups/rename`, `groups/color`, `projects/order` call `layout_changed`.
- Not shared yet: empty groups (`sw-new-groups` is still per browser).
- Test: tests/test_devices.py `test_groups_colours_and_order_are_the_same_on_every_device`, `test_the_same_folder_under_another_name_shares_its_group`.

## 155. This computer's Wi-Fi / LAN address in the sidebar head (installed app)
- Goal: open a project running on the laptop from a phone on the same Wi-Fi (http://IP:PORT).
- server.py: `lan_ips()` (UDP connect trick + hostname lookup, private non-loopback IPv4 only); `GET /api/lan-ip` → {ips} (web: []).
- index.html: `<span id="lan-ip" class="lan-ip hidden">` after `#pc-net`; app.css `.lan-ip`.
- computers.js: `pollLan()` every 60 s (not on the web); click copies the address; the title says the app must listen on 0.0.0.0.
- Test: tests/test_devices.py `test_lan_address`.

## 156. Shared port: edit port / HTTPS in its window; errors of a page are a page
- app.js: `shareEditRow(cur, done)` (Port + "The port speaks HTTPS", Save posts `share/port` with the same slug/name, so the link and the let-in guests stay); `shareDialog` has an Edit button next to Copy link. app.css `.share-edit`, `.share-edit-row`.
- server.py: share `handle` sends the error card (`share_page` + `SHARE_RETRY` "Try again") also for `X-Simab-Nav: 1` (a tab's page fetched by the service worker), not plain text.
- server.py `_answer(..., tls=False)`: "did not answer like a web server" on a non-HTTPS share adds the hint to turn on "The port speaks HTTPS".
- Test: tests/test_share.py `test_not_a_web_server`, `test_error_of_a_page_is_a_page`, `test_share_dialog_edits_port_and_https`.

## 157. Web: my computers' run commands, each marked where it runs (that computer / the server)
- Goal: on the phone (web) see the ▶ run commands set on a laptop and start them there; a server one runs on the server; a computer that is off still shows its commands, greyed out.
- server.py `share_run_commands(p)`: a project's own (not .simab.json) commands with the effective where (buildsOn computers/local → local; local ones only if the folder is on that device). `_share_projects_mine` adds `pc` (computer id) + `commands` per project (installed app only).
- server.py `App._device_commands` (web, in `projects()`): adds those commands to the project with the same `layout_key(remote)`, marked `devName`, `fromDev`, `devProject`. `App.command` (web) also finds a device's server command; web `POST commands` drops rows with `devName`.
- PC_BRIDGE_PY `asks` → `on` = ids of connected computers; `pc_remote_asks` passes it; computers.js `S.remoteOn`.
- app.js sidebar (web): computer command tag `⚒ <computer>`, `· off` + `.cmd.off` when that computer is not in `S.remoteOn`; server tag `server`. `remoteRun` sends `dev: c.fromDev`, `project: c.devProject`. editCommands leaves `devName` rows out. app.css `.cmd .tag` ellipsis.
- Test: tests/test_devices.py `test_web_shows_my_computers_run_commands_and_where_they_run`.

## 158. Web: "Ask me" of a shared link is answered on the phone (the laptop need not be near)
- Bug: computers.js started the `account/share/asks` poll inside `if (S.web) {…}` at load time, but `S.web` is set only after boot's `/api/web-info` answer → on the web the poll never ran; only the laptop asked.
- computers.js: `guestPoll()` (checks `S.web` + `document.hidden` on every tick), `setInterval(guestPoll, 3000)` always; exported as `SWComputers.guestPoll`.
- Rule: never gate module-level setup on `S.web` in a script — check it inside the callback.
- Test: tests/js/app_test.js `web: "Ask me" on a shared link is answered on the phone`.

## 159. Phone access: several devices (phone, tablet…), each with its own code; turn off / remove without a code
- Goal: on the computer itself, Phone access lists the devices (connected now / last used / not used yet), "Add a device…" adds another one, Remove per device, "Turn off" asks only a yes/no (taking access away needs no code).
- server.py `PC_DEFAULT`: `mfaDevs` [{id, name, key, step, at, last}] + `mfaNew` (being added). `PcHub.cfg()` moves an older single `mfa` key into one device "Phone"; `mfaOn` = any device. `public()` hides `mfaDevs`/`mfaNew`.
- `mfa_setup(name)` → new key (QR label `Simab <computer>:<device>`); `mfa_add(code)` adds it after its first code; `mfa_check` returns the matching device (each code once, per device step); `mfa_remove(id|"all")` removes + locks out that device's unlocks. `unlock` records `dev` and `by = "<device> · <browser>"`. `remote_access` returns `devices` (no keys).
- API `POST pc/mfa` ops: setup {name}, on {code}, remove {id}, off — 403 on the web version (set on the computer only).
- computers.js `renderAccess`: Devices list + Connected now; `mfaSetup` asks the name then `mfaScan`; `mfaOff`/`mfaRemove` use `SW.confirmDlg`.
- Tests: tests/test_onpc.py `test_each_device_has_its_own_key`, `test_the_old_single_key_becomes_a_device`, `test_unlock_ends_after_an_hour_and_mfa_off_locks_all`; tests/js/app_test.js `Computers: Phone access shows who is in…`.

## 160. Files: drag & drop into a project whose folder is on the server or another computer works again
- Bug: FS_PY `fs_main` upload read `folder = argv[3]`, `name = argv[4]`, but the call sends `upload root folder name` (argv[0..3]) → the file name was taken as the folder: "<file>: folder not found". Only the server path was hit (web, another computer, Local only mount); the installed app's own local folder uses its own code.
- server.py FS_PY upload: `folder = rel` (argv[2]), `name = argv[3]`.
- Test: tests/test_files.py `ServerUpload.test_into_the_project_folder_and_a_subfolder` (runs FS_PY directly).

## 161. Run commands: no computer connected and the project folder is on the server → the command runs on the server
- Before: the PreToolUse hook sent every Bash command of a project to the user's computer; with none connected (or the chosen one off) it refused: "the command was NOT run".
- onpc `run()` (PC script in server.py): no online computer, no explicit `--on NAME`, and cwd is not a Local only mount (`/.simab-mnt/`) → `on_server(cmd, why)` runs `bash -c cmd` here, stderr note "… — ran on the server instead (the project folder is here)", exit code of the command. Local only projects still refuse (their files are only on the computer).
- `PC_HINT`: Claude is told the command runs on the server by itself when no computer is connected (no longer "stop and tell the user").
- Tests: tests/test_onpc.py `test_not_synced_folder_and_no_computer`, `test_a_project_can_be_tied_to_one_computer`, `test_a_chat_or_the_default_chooses_the_computer`.

## 162. A new computer: Sync to this computer — download projects added on another device
- Before: on a newly added computer the projects of the other devices showed in the list but had no copy here, and Add project → From the server marked their server folders "synced" (disabled), so they could not be downloaded.
- server.py `server_folders`: a folder counts as synced only for a project with a sync on THIS computer (`source == "mutagen"`), not for list-only / shared projects.
- app.js `notSyncedHere(p)` (app only, not Local only / another computer's / ~/.simab-mnt) + `syncHereDialog(list)`: a folder field per project (default `~/<server folder name>`), "Sync the .git folders too", then `POST add-project {mode: download, remote, name, local, git}` one after another; failures stay in the dialog ("Try again").
- Entry points: project ⋯ → "Sync to this computer…"; Ctrl+Shift+P → "Sync all projects to this computer… (N)". CSS `.sync-here-list/.sync-here-row`.
- Tests: tests/test_gui_server.py `test_server_folders`; tests/js/app_test.js `project menu: Sync to this computer downloads a project added on another device`.

## 163. Linux: the app logo in the app menu and on the open window (dock), not a gear
- Before: the .desktop file (only made by Settings → Add shortcut) had `Icon=<path>` and no `StartupWMClass`, so the dock could not tie the window (Chromium `--app … --class=simabworkspace`) to it → a gear; without Add shortcut no entry at all.
- server.py `linux_menu_entry(cmd)`: icons into `~/.local/share/icons/hicolor/{scalable,512x512,192x192}/apps/simabworkspace.{svg,png}`, .desktop with `Icon=simabworkspace`, `StartupWMClass=simabworkspace` (= `--class` in `browser_candidates`), `StartupNotify=true`; writes only what changed, then `gtk-update-icon-cache` / `update-desktop-database` if present; removes the old `~/.local/share/icons/simabworkspace.svg`.
- `linux_desktop()` (Linux, not WSL, DISPLAY/WAYLAND_DISPLAY set): `server.py open` (= `simabworkspace gui`) refreshes / creates the entry each start, so existing installs get fixed by the update. `_unix_shortcut` uses the same function.
- Tests: tests/test_gui_server.py `test_linux_shortcut`, `test_gui_open_puts_the_logo_in_the_linux_menu`.

## 164. Linux install: the app-menu entry is made by the installer — open it from the menu, no command
- install.sh (after the files are installed, Linux not WSL): `"$BIN" shortcut` → simabworkspace.sh `shortcut)` → `run_gui_cmd shortcut` → server.py `main` `shortcut` (non-Windows): `linux_menu_entry(~/.local/bin/simabworkspace)` (§163); returns 1 when not Linux / not installed. Success → "Simab Workspace is in your app menu — open it from there".
- Test: tests/test_gui_server.py `test_install_adds_the_linux_menu_entry`.

## 165. Several computers: which one — share a port per computer, only computers that have the project, PC name on the mark
- devices.json snapshot (`_share_projects_mine`): each project also has `here` = its files are on that computer (`localExists`).
- server.py `App._project_pcs` (end of `projects()`): `x["pcs"]` = Computers ids that have the project's files — this computer if `localExists`, the others from their snapshot by `layout_key(remote)` (no `here` = older version → counted in); Local only → `[owner]`.
- Share a port: share.json shares get `pc` (`share_pc`, device id; "" = the project's computer). `share_edit`/`share_clean`, table `web_shares.pc` (ALTER), `_find`/`state`/`data_of`. `ShareHub.device(app, project, pc)`: a chosen computer that is off → 503 "<name> is not connected" (never another computer: its port is another app); used by `probe` and `dial`.
- app.js: `sharePcSelect(value, projectFn)` (GET pc/devices; only online computers whose id is in the project's `pcs`, + the chosen one) in Share a port (refilled on project change) and in Edit (`shareEditRow`); rows show `· <computer>`, Manage shows "on <computer>".
- computers.js `hasProject(name, id)`: the "any connected" choice in `buildState` and the chat ⚒ chip menu (`chatPcMenu`) list only online computers with the project (the chosen one stays, marked); none → "No connected computer has this project". Sidebar mark `pcLabel`: "⚒ <computer>" / "⌂ <computer>", "N PCs" when several.
- Tests: tests/test_share.py `SharePc`; tests/js/app_test.js `computers: only connected ones that have the project are offered…`, `share: a port is shared from the project ⋯ menu…` (pc), badge texts.

## 166. Same on every device: starter message, name, colour, Not synced list, stars, chat defaults
- Before: starter / title / colour only came with projects listed as "shared" (not added on that device); stars and chat defaults stayed in each device's settings; a new computer's Add project used the default Not synced list.
- server.py `SHARED_PROJECT_FIELDS` (starter, title, color) and `SHARED_SETTINGS` (starred, chatMode, chatModel, chatEffort).
- devices.json `layout` (SHARE_PY): `fields` {field: {layout_key(remote): [v, at]}} (field also `ignores`) and `settings` {name: [v, at]}; changes `{k:"f", f, r, v, at}` / `{k:"set", n, v, at}`; `newer()`: newest wins, at 0 (a device's first-round seed) only where nothing is yet and not empty — same rule as groups/order.
- `_layout_seed` sends this device's fields, its syncs' ignores (`sync.ignores`, added to merge_projects) and shared settings at 0. `layout_changed(fields=[(name, field)], settings=[names], ignores=(name, list))`, called by POST starter/title/color, POST settings, the chat's `remember` (mode/model/effort), `set_ignores`.
- `_layout_apply` writes fields into every project with the same folder (colour checked `#rrggbb`), settings validated (CHAT_MODES / CHAT_EFFORTS / model regexp); ignores kept in `App._shared_ignores` (never re-creates a sync by itself).
- GET `shared-ignores?remote=` → the list for that folder (or null); app.js Add project `sharedIgnores(path)` fills Not synced on folder pick unless the user typed in it. GET projects also answers `shared` (the SHARED_SETTINGS); `refreshProjects` merges it into `S.settings`.
- Tests: tests/test_devices.py `test_starter_title_colour_stars_and_chat_defaults_are_the_same_on_every_device`, `test_a_new_computer_gets_the_not_synced_list_of_the_folder`; tests/js/app_test.js `add project from the server is fully graphical` (shared list).

## 167. Several computers on, none chosen: one computer per chat — this one first, the next only while it is off
- Before: with no computer chosen (chat / project / default) the chat badge listed every connected computer ("laptop, desk") and onpc tried them in `devices()` order (newest link first), so commands could land on any of them.
- server.py `chat_remote_script(…, prefer)` exports `SIMAB_PREFER=<id>` (soft, unlike SIMAB_PC); `build_chat(…, prefer)` gets the app's own `pc.cfg()["id"]` (none on the web), keeps it in `spec.prefer` (a chat reopened on the web keeps it). `--mcp` env passes SIMAB_PREFER too.
- ONPC_PY `first_here(devs)`: that id first, the others after (used by `run`, `fs_call`, the fs mux `_open`, `bg`). A chosen computer (SIMAB_PC / chatpins / pins) still wins and never falls over to another one.
- computers.js `buildState(name, d, chatPc, prefer)`: none chosen → ONE computer: `prefer` (default `d.self`) if connected and has the project, else the first connected one; text "(this computer; if it goes off, the next connected one…)". Chat badge / ⚒ menu pass `t.info.spec.prefer`.
- Tests: tests/test_onpc.py `test_chat_prefers_the_computer_it_was_opened_on`; tests/js/app_test.js computers "only connected ones that have the project" (one of two, this computer first, falls over).

## 168. Settings → Sync: Sync all to this computer, Copy from another computer
- Before: a newly installed computer synced projects one by one (⋯ → Sync to this computer; "Sync all" only in Ctrl+Shift+P) and had no way to take another computer's run commands (they stay per device).
- app.js `otherPcsRow()` in the Sync tab of Settings: "N projects not on this computer yet" + **Sync all to this computer…** (`syncHereDialog(notHere)`, all ticked) + **Copy from another computer…** (`copyFromDialog`: From = a computer; Starter messages / Run commands / Names / Colours ticks; only projects that are on this computer, with what that one has; "Run commands are added, never replaced").
- server.py: share_sync's other-device projects carry `sharedDev` (its devices.json id). `App.copy_sources()` → GET `copy-from` {devices: [{id, name, projects: [{name, remote, here (local name by layout_key), starter, title, color, commands}]}]}; `App.copy_from(dev, kinds, remotes)` → POST `copy-from` {done: {kind: n}}: starter/title/color set + `layout_changed` (so the others follow), run commands appended to own list (same cmd+cwd skipped), shared (.simab.json) ones untouched; 404 when that computer has none of them.
- Tests: tests/test_devices.py `test_a_new_computer_copies_starter_names_colours_and_run_commands_from_another`; tests/js/app_test.js `settings → Sync: from your other computers…`.

## 169. Sync guard: no more mass deletes from an unmounted / emptied folder (v1.69.0)
- Incident 2026-11-26 (cheshmeh): the pc's root (/media/…/DISK2/…) held only `docker/` (docker/data is ignored by default, docker creates bind-mount folders when the disk is not mounted). Mutagen two-way-safe halts only on a fully EMPTY root; a partial root = "everything else deleted" → sent to the server and ESIPC. Reproduced with a real session in tests (`test_without_guard_mutagen_spreads_the_delete`).
- New gui/syncguard.py (stdlib, also a script on the server): `.simab-root` {"id"} marker (`read_marker`/`write_marker`, never overwrites another id, adds /.simab-root to .git/info/exclude), `marker_verdict`, `lopsided` (≤emptyFiles vs ≥fullFiles), `DropWatch` (max files in 180 s window; alarm on ≥dropFiles or ≥dropPct% and ≥dropMin), `top_dirs`, `count_files`; server ops `marker-read|marker-write|snap|install|list|snapshot|restore`. Snapshots: ~/.simab-snapshots/<id>/<UTC time>, rsync -a --delete --link-dest (python hard-link fallback), excludes node_modules/dist/build/… + the session's ignores, keep newest N + first of each of the last 7 days. Restore never deletes: `python3 ~/.simabworkspace/syncguard.py restore FOLDER [--snap N] [--overwrite] [--dry-run]`.
- server.py `SyncGuard` (App.guard, thread `loop` every 2 s, started in serve(); not on the web): tick = local marker vs remembered id, Mutagen's own counts (`alpha/beta.files`, only when connected+scanned), lopsided, drops, lost top folders → `pause()` (mutagen sync pause first, then alert in syncguard.json + syncguard.log + activity `sync-guard`). Every 60 s (thread) `verify()` reads the server marker over ssh (remote_python with the module source): adopts markers only when both folders look alike (not lopsided, not half missing); `fresh` (note_created by Add project, or after Resume anyway) skips count checks until both sides balance. Snapshot every guardSnapEvery min.
- Resume paths go through `check_resume` (verify + forced snapshot): POST sync/<n>/resume (409 "Kept paused: …"), sync-service resume-all/start (per session; `kept` list), `guarded_daemon_start` (precheck of remembered roots, pause BEFORE daemon start; used at app start), bash `guard_ok` (server.py guard-check, exit 3 = kept) in `resume`/`resume-all`/`reconnect`, `guard_start` (server.py guard-start) for menu/reconnect/autostart. Autostart line (.bashrc and Windows Startup) now runs `simabworkspace guard-start` / `server.py guard-start`; an old line is rewritten at app start.
- POST sync/<n>/approve = Resume anyway (`approve`: never for a missing folder or two different ids; writes the missing marker from the other side, snapshot, resume). Projects / sync details carry `sync.guard {kind, reason, t}` (state err, label "Paused: check").
- Settings (per device): guardOn, guardDropPct 20, guardDropFiles 500, guardTopDirs, guardSnapEvery 30, guardSnapKeep 12 (Settings → Sync). app.js: `guardApprove(p)` modal, project ⋯ "Resume anyway…", banner in Sync details, sticky toast + notification once per alert; number settings may now be 0.
- Limit: a delete on a LIVE, mounted session reaches the other side in Mutagen's own cycle (inotify) — the guard pauses what follows; the snapshot brings it back. The unmounted/empty case is caught before the session runs.
- Tests: tests/test_syncguard.py (22 unit, incl. `rm -rf *` keeps the hidden marker but resume still refuses) + tests/js/app_test.js `sync guard: …` + RealMutagenTest (SIMAB_MUTAGEN_TEST=1: sgtest-* sessions in /tmp).

## 170. Sync guard part 2: wrong disk / root-made folder, no auto-created root, onpc rewrite is said (v1.69.0)
- Cause confirmed on pc (read-only): containers cheshmeh-main_database-1 / log_database-1 (restart=unless-stopped, bind `./docker/data/*` = /media/esmail/DISK2/server-sync/cheshmeh/docker/data/…) start at boot before udisks mounts the disk → dockerd creates that path as root → udisks finds /media/esmail/DISK2 taken and mounts /dev/sdb1 at DISK21 → Mutagen's alpha (still …/DISK2/…, created 2026-11-25 15:42) holds only docker/ (docker/data ignored) → not "emptied" → all else sent as deletes. The "/home/esi/cheshmeh" alpha the user saw was onpc mapping the pc path back to the server path in the output.
- syncguard.py: `mounts()` (/proc/self/mountinfo), `mount_of(path)` {mnt, src, fs, uuid, label} (by-uuid / by-label), `where_mounted(uuid)`, `mount_verdict(path, rec, cur)` (disk UUID moved → "mounted at DISK21 instead of DISK2… the project is probably at …"; not mounted; first sight of a folder under /media|/run/media|/mnt that sits on "/"), `foreign_owner(path)` (root owned = docker / sudo made it).
- server.py `SyncGuard.disk()` in tick (kind "disk"), verify, precheck; the disk (mnt, uuid, label) is remembered in syncguard.json `roots[name].mount` once verified. Resume anyway refuses a foreign owner / moved disk ("cannot skip it").
- simabworkspace.sh add-server: never `mkdir -p` the root — the parent must exist ("disk not mounted?").
- onpc (PcHub.serve_run): every rewrite of a server path is announced on stderr ("…is <local> — rewritten in the command, and back in the output"); `SIMAB_NO_REWRITE=1 onpc …` (body `rewrite: false`) keeps the command as typed. `PC_ASK_WAIT` 120 → 90 s so a command waiting for approval on the computer ends with "NOT run" before Claude's 2 min Bash timeout (the cause of the silent `onpc --on pc '<compound>'` timeouts: a segment not in the allow list → asked on the computer).
- Tests: tests/test_syncguard.py DiskTest (DISK2→DISK21, not mounted, system disk, root owner) + guard tests + RealMutagenTest `test_missing_and_empty_root_on_reconnect`; tests/test_onpc.py `test_my_computers_project…` (rewrite notice, SIMAB_NO_REWRITE).

## 171. Sync guard: file counts skip what the sync skips (v1.69.1)
- Bug: after the guard came in, every project paused with "This computer has 87331 files, the server 15262" (kind `differ`, first-time adopt in `SyncGuard.verify`). The local count included what Mutagen never syncs: `docker/data` (a pattern with "/" never matched — `_ignored` compared only the entry name) and `.git` when Git is off.
- syncguard.py `_ignored(rel, ignores)`: Mutagen rule — a pattern with "/" inside (or a leading "/") matches the path from the root, one without matches the name at any depth. `count_files` and `_copy_linked` pass the relative path.
- server.py `SyncGuard._ignores`: adds `.git .svn .hg .bzr` when `ignoreVCSMode` is ignore.
- Already paused projects: press Resume anyway once (it recounts with the fixed rule).
- Test: tests/test_syncguard.py `test_count_skips_path_patterns_and_vcs`.

## 172. Not synced: Add from .gitignore (several git repos in one project)
- Not synced dialog (app.js `addGit`, next to Add defaults): reads every `.gitignore` in the project (nested repos too) and appends its lines; toast says which files were read.
- server.py PRUNE_PY `gitignore_line(rel_dir, line)` + `prune_gitignore(root, patterns)` (op "gitignore" in `prune_call`): walks the folder skipping .git/.svn/.hg, the current Not synced list and what a parent .gitignore already ignores (so node_modules/.gitignore of packages is never read). Git → Mutagen: root `.gitignore` lines stay (anchored ones get a leading "/"); in `api/.gitignore` a line with "/" becomes `api/<line>`, one without becomes `api/**/<line>`; `!` and trailing `/` kept.
- `App.gitignore_entries(name, ignores)`, route `POST sync/<name>/ignores/gitignore`: this machines
## 173. Sync guard: Check again, and a check of every paused project at app start
- app.js `guardRecheck(p, btn, done)`: a normal `POST sync/<name>/resume` (the guard runs `check_resume` = verify again, snapshot, resume; else 409 "Kept paused: …"). Button "Check again" next to Resume anyway… in Sync details, and in the project menu.
- server.py `App.guard_recheck_all(delay=20)`: started as a thread at app start; every name in `guard.alerts` goes through `sync_action(name, "resume")`; the ones that pass resume, the rest stay paused; one activity line for the resumed.
- Tests: tests/test_syncguard.py `test_app_start_checks_every_paused_project_again`; tests/js/app_test.js sync guard test (Check again posts resume, not approve).

## 174. Sync guard ignores dependency folders when comparing; toasts: ×N count and a close ×
- server.py `SyncGuard.verify`: the "both folders look alike" counts (local count_files + remote_stat) always skip `default_ignores()` (node_modules, dist, build, docker/data, …) besides the project list. cheshmeh had no Not synced list: 65k node_modules files only on the computer, 10k only on the server → paused as "differ" for ever.
- app.js `toast`: the same type+text again → the existing toast shows `×N` (`.toast-n`) and its timer restarts, no new toast; every toast has a `.toast-x` close (× drawn by CSS ::before so textContent stays the message; its click does not run the toast action). app.css `.toast-x`, `.toast-n`.
- Tests: tests/test_syncguard.py `test_node_modules_on_one_side_only_is_not_a_wrong_folder`; tests/js/app_test.js "toasts: …".

## 175. Mutagen 0.18 JSON: the Not synced list is ignore.paths (the real cause of every guard pause)
- Mutagen 0.18.1 `sync list --template "{{ json . }}"` has no `configuration`: the list is `ignore.paths`, Git is `ignore.vcs` (true = skipped), mode is `mode`. The app read `configuration.ignores` → every list looked empty: the guard counted node_modules/dist/… on both sides and paused all projects; Sync details showed "not synced: —"; ".git folders: synced" was wrong.
- server.py `mutagen_norm(s)` (applied in `mutagen_sessions`): fills `configuration.ignores / ignoreVCSMode / synchronizationMode` from the 0.18 keys; old JSON untouched.
- simabworkspace.sh jq: `(.configuration.ignores // .ignore.paths // [])`, VCS `(.configuration.ignoreVCSMode // (if .ignore.vcs == true then "ignore" else null end) // "default")` (session_git, move, git on/off, ignore_set — these recreated the session WITHOUT its list before).
- Test: tests/test_syncguard.py `test_mutagen_018_json_ignores_are_read`.

## 176. Sidebar: no file tree any more; a "Files" button under Usage opens the Files tab
- The auto file tree of the active project in the sidebar (files.js `SideFilesPanel`, index.html `#side-files`, app.css `.side-files/.side-sec-*/.sf-*`) is removed.
- index.html `#side-files-btn` (class `usage side-files-btn`) right under `#usage`: shows "Files  <project>" of the active tab's project, hidden when that tab has no project (or the project has no server/local folder). Click = `openFiles(p)`, the same as project ⋯ → Files.
- app.js `filesBtnProject()` / `renderFilesBtn()` (next to `openFiles`), called from `renderTitle()` and `renderProjects()`.
- Tests: tests/test_side_files_button.py; tests/js/app_test.js knows `#side-files-btn`.

## 177. Tab drag: a gap shows where the tab lands; tab dragged out opens a new window smoothly
- gui/static/app.js: the whole tab bar (`g.bar`, not only `.gtabs`) is the strip drop target. `stripIndex(g, x)` = index by tab midpoints (dragged tab not counted, so it is the index after removal → `moveTab(t, g, i)`). `placeGap/clearGap`: one `.tab-gap` element (width of the dragged tab) moves through the strip; other tabs slide with FLIP (`slideTabs`: translateX from old left, then `transform .15s`). Per-tab dragover/drop and `.drop-before/.drop-after` on tabs are gone (they flickered on child dragleave).
- dragstart: `setDragImage(tab el, offset of the mouse)`, then `setTimeout 0` → tab gets `.drag-src` (display none) and the gap takes its place (hiding it inside dragstart would cancel the drag in Chrome). Over the panes the gap closes and the split box shows; `.drop-ind` moves with a .12s transition. `endTabDrag` cleans up on drop and dragend; document `dragleave` with no relatedTarget closes the gap (drag left the window), document `drop` clears a foreign window's gap.
- dragover sets `dropEffect = 'move'` (no "not allowed" cursor flicker between tabs).
- `moveToNewWindow(tab, x, y, at)`: window 80% of this one (min 640×480), tab under the mouse (x−70, y−50), clamped to `screen.avail*`. The new window (`#take=`) starts as `html.tear-wait` (body hidden, dark) and fades in (`html.tear-in`, .28s) once its tabs are in (or after 2.5 s).
- Tests: tests/js/app_test.js `tab drag: a gap opens…`, `tab dragged out: the new window opens under the mouse…`.

## 178. Linux Wayland: the window showed a gear (localhost) in the dock instead of the logo
- gui/server.py `browser_candidates`: on Linux, when both `WAYLAND_DISPLAY` and `DISPLAY` are set, Chrome-family browsers also get `--ozone-platform=x11`. On native Wayland Chrome ignores `--class` for `--app` windows (app_id = `chrome-127.0.0.1…`), so the dock could not match `StartupWMClass=simabworkspace`; under XWayland WM_CLASS = simabworkspace and the logo shows. An already-open window keeps the old mode until it is closed.
- Test: tests/test_gui_server.py `test_linux_window_on_wayland_uses_xwayland`.

## 179. Two computers on: a chat belongs to the computer it was opened on
- **User (2026-11-27):** with laptop + desk both on, a chat opened on the laptop also opened in the desk's app and its commands could run on the desk; files of one project got mixed up.
- ONPC_PY `pinned()`: nothing chosen (chat ⚒ / project / default) and `SIMAB_PREFER` is a known computer → that one, how `own` (`CHOSEN["own"]` = "the computer this chat was opened on"). Off → same as a chosen computer: folder on the server → runs on the server, else NOT run; never the other computer. A computer removed since → any connected one (as before). Explicit choices still win.
- server.py `share_sync`: the installed app does not open a `chat` tab that ANOTHER installed computer opened (`tabs[k].by` → devices name ≠ "Web"); web / phone still open every chat; Files / Changes / Tasks tabs still follow everywhere.
- computers.js `buildState`: the chat's / this computer known → only that one: "Commands run on X (this computer…)", "X (…) is not connected", "X (…) has not got this project — sync it there or pick another computer (⚒)".
- Tests: tests/test_onpc.py `test_a_chat_runs_only_on_the_computer_it_was_opened_on`; tests/test_devices.py `test_a_chat_of_another_computer_does_not_open_here_only_on_the_web`; tests/js/app_test.js computers "only connected ones that have the project".

## 180. Own server copy per computer: each computer syncs live with the server, the other gets changes only via git
- **User (2026-11-27):** pausing the other computer is no good (its work must reach the server even when its internet drops); wants: sync with the server always, but not with my other computer until I push — configurable. Chose: own copy by default, after a push only notify.
- Layout: the computer's sync goes to `<folder>@<computer>` (`copy_suffix(device_name)`, `COPY_RE`, `copy_base()`); `layout_key` treats the copy as its folder (groups/colours/starter/pcs shared), `home_rel()` = same folder written `~/x` or `/home/u/x`. Projects get `copyOf`.
- `OWN_COPY_PY` on the server: `make` (copytree, symlinks kept; refuses an existing folder), `check` (every git repo up to 4 deep: nothing uncommitted, same HEAD in copy and base), `remove` (rollback only).
- `App.own_copy(name, on)` → POST `own-copy/<name> {on}`: on = make copy + `move NAME --remote COPY --yes --no-wait --merge-server` (failed → copy removed); off = `check` must pass (409 "Not yet — …") → back to the base; the copy stays on the server (untracked files like .env are not lost).
- `simabworkspace.sh move --merge-server`: a non-empty new server folder is used as is with `--yes` (same files).
- `add_project` download: setting `ownCopy` (default on) and another computer's devices.json snapshot has the folder `here` → `_make_copy(reuse=True)` first and syncs that.
- Git: projects on >1 computer (`pcs`) or with `copyOf` fetch every 60 s (unless `copyPull` = off). Setting `copyPull`: `notify` (default) | `auto` (`_auto_pull`: behind grew, nothing changed/ahead/conflicts → `git pull --ff-only` per clean repo, History entry) | `off`.
- Share: chat tabs carry `spec.remote`; the receiver picks its project with that folder (another computer's copy not listed → skipped). Web lists another computer's copy as `<name>@<computer>`; installed apps don't.
- app.js: ⋯ Sync section "Own copy on the server…" (synced, ≥2 computers) / "Back to the shared folder…" (`ownCopyDialog`); `pushedNotice` in `refreshGit`: behind grew on such a project → sticky toast "N new commits pushed — click to Pull" → Git dialog. Settings (installed app): "Own server copy on each computer", "When another computer pushes".
- Tests: tests/test_devices.py `test_own_copy_*`, `test_a_project_another_computer_syncs_gets_its_own_server_copy`, `test_web_lists_a_computers_own_copy_and_opens_its_chats_there`, `test_auto_pull_only_when_new_commits_and_nothing_changed_here`; tests/test_gui_server.py `test_move_to_own_server_copy_with_merge_server`; tests/js/app_test.js `own server copy per computer…`.

## 181. Files tab: Chat button; Chat: clickable file-path code spans

**Files tab chat button** (`files.js`):
- `FilesTab` constructor: added `this.chatBtn` (icon-btn `✳`, title "Open Claude chat") to the `files-bar`, between `this.gitBtn` and the + button.
- Clicking it calls `SW.openSession({ kind: 'chat', project: self.project || undefined })`.

**Clickable file-path references in chat** (`chat.js`, `app.css`):
- Module-level `_curProject = null` and `FILE_RE` pattern (matches `path/file.ext` and `path/file.ext:NNN` for common extensions).
- `openCodeRef(proj, ref)`: strips `:NNN` suffix, calls `SW.openSession({ kind: 'files', project })` → `t.openFile(path)`.
- `inline()`: when a backtick span matches `FILE_RE`, adds `.ic-file` class and click handler calling `openCodeRef(_curProject, code)`.
- `markdown(src, proj)`: saves/restores `_curProject`; when `proj` is passed, sets it for the duration of the render.
- `liveMarkdown`: stores `el._mdProject = this.info.spec.project || ''` on first call; passes it to `markdown()`.
- `flushTyping` and `renderBlock`: pass `el._mdProject` / `this.info.spec.project` to `markdown()`.
- CSS: `code.ic.ic-file { cursor: pointer; text-decoration: underline dotted; }` and hover darken.

## 182. Sync guard: remove snapshot system

Snapshots (`~/.simab-snapshots`) حذف شدن — ۲۸G فضا می‌خوردن و رویکرد اشتباهی بودن.

**رویکرد جدید**: drop detection (همان SyncGuard) جلوی آسیب رو می‌گیره؛ بازگردانی با `git checkout`. پروژه‌های بدون git فقط یه هشدار در UI می‌بینن.

**تغییرات**:
- `gui/syncguard.py`: حذف `SNAP_BASE`, `SNAP_EXCLUDES`, `snapshot()`, `prune()`, `restore()`, `all_snaps()`, `list_snaps()`, `snap_dir()`, `_copy_linked()`؛ حذف import های `shutil`, `subprocess`؛ ساده‌سازی `main()` و `DEFAULTS`.
- `gui/server.py`: حذف `guardSnapEvery`/`guardSnapKeep` از `DEFAULT_SETTINGS` و `SETTING_RANGES`؛ حذف `guardSnapEvery`/`guardSnapKeep` از `GUARD_SETTINGS`؛ حذف `self.snapped`، متد `snapshot()`، و `due_snap` از `SyncGuard`؛ ساده‌سازی `_slow()` به یک پارامتر.
- `tests/test_syncguard.py`: حذف `SnapshotTest` کامل؛ حذف `g.snapped[...]` از تست‌ها؛ تبدیل `test_resume_check_takes_a_snapshot` به `test_resume_check_clears_alert`.

**برای کاربر**: دستور `rm -rf ~/.simab-snapshots` رو روی سرور اجرا کنه تا ۲۸G آزاد بشه.

## 183. Add project: auto-read .gitignore for Not synced list

وقتی کاربر پوشه‌ای با git از سرور انتخاب می‌کنه، Not synced list اتوماتیک از `.gitignore` خونده میشه.

**رفتار**:
- پوشه git انتخاب شد → `server-gitignore` API call → textarea پر میشه، زیرش «From .gitignore» نشون داده میشه
- اگه همین پوشه روی کامپیوتر دیگه‌ای sync شده → shared-ignores آن رو override می‌کنه (ignSeq برای cancel in-flight load)
- دکمه «From .gitignore» برای reload دستی
- هر ویرایش textarea: auto-load دیگه override نمی‌کنه (`ign.dataset.edited`)
- پوشه بدون git: DEFAULT_IGNORES مثل قبل

**تغییرات**:
- `gui/server.py`: متد `server_gitignore(remote_path)` + route `GET server-gitignore?remote=`؛ `prune_gitignore` رو روی سرور اجرا می‌کنه قبل از add شدن پروژه
- `gui/static/app.js`: `loadGitignore()` با ignSeq برای cancel؛ `sharedIgnores()` ignSeq رو بالا می‌بره تا gitignore رو cancel کنه؛ دکمه «From .gitignore» در gitRow؛ ignNote برای نشون دادن منبع
- `tests/js/app_test.js`: mock برای `server-gitignore` route

## §191 — per-project sync mode (local-primary / server-primary)

**هدف**: هر پروژه می‌تواند یک «sync mode» داشته باشد. وقتی کامپیوتر لوکال وصل است، لوکال منبع است (conflicts به نفع لوکال)؛ وقتی وصل نیست، سرور منبع می‌شود.

**تغییرات**:
- `simabworkspace.sh`:
  - `create_session` پارامتر هفتم `syncmode` گرفت؛ `local-primary` → `--sync-mode two-way-resolved --conflict-resolution-mode alpha-wins`؛ `server-primary` → `beta-wins`؛ default → `two-way-safe`
  - `session_syncmode()` → از JSON Mutagen `synchronizationMode` و `conflictResolutionMode` می‌خواند
  - `sync_mode_set()` → مثل `git_toggle` / `ignore_set`؛ session را terminate و با mode جدید recreate می‌کند
  - `sync-mode` به case dispatch اضافه شد
- `gui/server.py`:
  - `set_sync_mode(name, mode)` → `run_script(["sync-mode", name, mode])`
  - `sync_details` حالا `conflictMode` هم برمی‌گرداند
  - route `POST sync/<name>/mode`
- `gui/static/app.js`:
  - `syncModeRow(d)` → `<select class="inl-sel">` با ۳ گزینه در sync details dialog
  - تغییر mode بلافاصله POST می‌زند و بعد reload می‌کند
- `gui/static/app.css`: `select.inl-sel` style
- `tests/js/app_test.js`: mock برای `/api/sync/cheshmeh/mode`؛ تست «sync mode selector shows current mode and can change it»
- `tests/test_gui_server.py`: `test_set_sync_mode_runs_the_script`

## 192. Chat file references: real path and line on hover, click opens the file there

**Bug (§181)**: a code span usually holds only the file's name (`base-index.component.ts`); it was opened at the project root (or the server's home) → an empty Files tab with "not a file". The line was dropped. Replaces `_curProject` / `openCodeRef` / `_mdProject` of §181.

- `server.py`, `FS_PY`: new `fs_locate(root, ref)` (op `locate`, also needs `import time`) → `{files, more}`. A full path: only that file, inside root. Else the exact place, else every file whose path ends with the ref (skips `WALK_SKIP` and hidden folders; at most 20 files / 8 s).
- `fs_call`: op `locate` allowed (`GET fs/<project|~>/locate?path=`); a full server path under the project's `remote` (also `~/…`) is made relative first, so it fits the local copy.
- `chat.js`: `markdown(src, chat)` takes the ChatTab. `usedFiles` = full paths from tool inputs (`file_path`, `notebook_path`, subagents too), filled in `onAssistant`. `locateRef`: files used in this chat that end with the ref → else search in the project; a full path outside the project → the server's files (`~`). `fileRef`: hover sets `title` to `path:line`; click opens it, several hits → menu, none → toast (no empty tab). `FILE_RE` also takes full / `~/` / `./` paths, `@` in names, `:12`, `:12-20`, `:12:5`, `#L12`. Plans and the result-only answer have links too.
- `files.js`: `openAt(path, line)` (open + reveal in the tree) and `goLine(line)` (caret, current-line mark, scroll); `codeEditor` sets `this.markLine`.
- Tests: `test_locate_*` (test_files.py), "a file named in the text…" (chat_test.js), `openAt` in the Files test (app_test.js).

## 193. Chat text can be selected on Linux (restored)

The `app.js` half of c1c763d was lost in 4d28a9a (v1.78.4); restored as it was, with its test:
- `onDrag`: pointer capture; the drag also ends on a mouse move with no button down and on window `blur` (Linux / Wayland may send no `pointerup` outside the window, so `body.resizing-*` stayed and blocked selecting everywhere).
- Every `pointerdown` (document, capture) ends earlier drags and removes `resizing-h`, `resizing-v`, `star-drag`.
- `visibilitychange`: the active tab is not focused while text is selected.
- New, `chat.js` `fileRef` (§192): a click with text selected is ignored, so selecting a part of a file name does not open it.
- Tests: "a drag let go outside the window…" (app_test.js), a selection step in "a file named in the text…" (chat_test.js).

## 194. Selected text: clear colour, Copy button by the mouse (chat)

- `app.css`: global `::selection` (blue `#3d6fd6`, white text); the file editor keeps its own (`.ft-input::selection`). New `.copy-tip`.
- `chat.js`: `showTip(el, x, y)` / `hideTip()` / `selectedIn(el)`, one button for the whole page. Shown after `pointerup` of a press that began in the messages (in `done`, after `updateAway`), only when both ends of the selection are inside the chat's scroller; not for touch (the phone has its own menu) or the right button. Above the mouse, under it near the top. Click copies and says "Copied"; `mousedown` is prevented so the selection stays.
- Hidden by: a press elsewhere, wheel, a key (not Ctrl / Shift / Alt / Meta alone), an empty selection, `dispose`.
- Test: "text selected in the chat: a Copy button…" (chat_test.js).

## 195. v1.80.0: what 4d28a9a (v1.78.4) removed by mistake is back

4d28a9a was written over an old copy of the code (2316 lines lost). Do not port its deletions: take v1.80.0 (71eabcf). Reverted with these choices:
- Kept from later versions: Files chat button, chat file links, snapshots removed (no `guard.snapshot`, `snapEvery`, `snapKeep`), sync mode, .gitignore reading. `guardPausedMin` / `watch_paused` are back without snapshots.
- `create_session` 7th argument takes both: `local|server` (first-round winner) and `local-primary|server-primary` (sync mode).
- `syncDetails` is the tabbed Sync window again; `syncModeRow` is in its "What syncs" tab. `sync_details` returns `conflictMode` too.
- Tests: snapshot parts removed from test_sync_reshape.py; `LocalOnly` (test_onpc.py) skips two inherited tests that need a synced folder (they run in `EndToEnd`).

## 196. v1.81.0: Settings: choose the browser the window opens in

User view: Settings → This machine → "Open the window in": Automatic / System default browser / each installed browser / Other command…. Used from the next opening; links clicked in the window open in the same browser. Why: Edge was always first on Windows / WSL, and the `browser` setting had no UI.
- `server.py`: setting `browser` = "" (auto, same order as before) | `default` | a `BROWSERS` id | a command (old values still work). New `BROWSERS`, `windows_browser_path`, `browser_argv`, `installed_browsers`, `default_browser_argv`; `browser_candidates(url, profile, choice="")`. `GET connection` also returns `browsers` (blocked on the web version).
- Chrome, Chromium, Edge, Brave, Vivaldi open an app window; Firefox and the system default open a normal tab. A chosen browser that is not installed → automatic.
- Gotchas: a chosen browser other than the automatic one gets its own profile folder (`window-profile-<id>`), because two browsers must not share one. WSL: `start` with a missing browser shows an error box and never falls through, so the exe is looked up under /mnt/c first. A custom command on Windows keeps its backslashes (`shlex` with `posix=False`).
- `app.js` `settingsDialog`: `browserField`, `fillBrowsers` (`.br-sel`); on the web it is listed under "In the installed app".
- Tests: `test_chosen_browser`, `test_browser_command_keeps_backslashes` (test_windows.py), `test_linux_chosen_browser`, `test_wsl_chosen_browser` (test_gui_server.py), "settings: the browser the window opens in…" (app_test.js). The fake server returns no settings, so Save leaves the dialog open: close it in the test.
- Commit: f487fed

## 197. v1.81.1: Settings could not be saved: "invalid value for ownCopy"

- Why: `ownCopy` was a checkbox until it became auto / always / never (f14fd48). The old true / false stayed in the database, the select showed nothing and sent "", so every Save in the installed app's Settings failed, whatever was changed.
- `server.py` `Store._load`: `ownCopy` True → `auto`, False → `never`; any other `SETTING_CHOICES` value that is not allowed → its default. Written to disk with the next save.
- Rule: when a setting changes type or loses a choice, convert the old value in `Store._load`.
- Test: `test_old_setting_values_do_not_block_saving` (test_gui_server.py). Commit: d39e8ad

## 198. v1.82.0: Ask Claude (Files / Changes): the file goes to the caret of the chat

- User view: the file's `@path` lands where the caret is in the message box, not at the end. With several chats of the project open, it goes to the one typed in last.
- `files.js` `askClaude`: inserts at `ta.selectionEnd` (selected text is kept), adds only the spaces that are missing, and puts the caret after the path. `chat.js`: `typedAt` is set when the message box gets focus; a box never focused has no real caret, so the text goes to the end.
- Test: the Files tab test (app_test.js). Commit: cbc55a6

## 199. v1.82.0: Weak internet: one chat goes on on the server (⚒ → Server)

- User view: the badge at the top right of a My computers chat → "Server (weak internet)". The same conversation goes on and its next commands run on the server. "Project setting" goes back. Works in the app, on the web and on the phone. A command already running stays where it is. Not for Local only (its files are not on the server).
- `server.py`: the chat's choice can be `server` (`PC_CHOICE_RE`; `SIMAB_PC`, chatpins.json, `chatPc`). ONPC_PY: `pinned()` ignores `server` under `/.simab-mnt/`; `hook()` leaves the command as it is; `run()` → `on_server`; `--bg` start is refused and says to use `run_in_background`. `PC_HINT` tells Claude (new or restarted chats only). An older onpc also runs it on the server (unknown computer = not connected).
- `ChatSession.set_pc`: writing the choice is retried (`PC_TELL_WAITS`, about 2 minutes). `pc_n` + `pc_lock`: an older choice never lands after a newer one. If all tries fail, the chat shows an error (before: only the log).
- Every device shows the same choice: `PC_ADMIN_PY list` / `GET pc/devices` return `chats` (chatpins.json). `computers.js` `pcOf(tab)`: own pick of the last 150 s (`picks`) → `info.chats[relay]` → `spec.pc`. Used by the badge, the ⚒ menu, `bashWhere` and `linkWatch`; `buildState` returns `chat: true` for such a chat.
- Sidebar run commands follow the project's setting, not the chat's.
- Tests: `test_a_chat_set_to_the_server_runs_there`, `test_a_chat_choice_is_sent_again_on_a_weak_line`, `test_default_and_chat_computers_are_written_by_admin` (test_onpc.py), "computers: only connected ones…" (app_test.js). Commit: cbc55a6

## 200. v1.83.0: One button: move my own copy into the shared folder, check it, remove the copy

- User view: Sync → Computers, Shared folder card: "Move everything to the shared folder…" (one confirm). Moves files (also not committed), git and Claude chats, with no commit or push. It checks first, then moves, compares, switches the sync, waits for a clean round and puts the copy aside in `~/.cache/simabworkspace/removed-copies` (kept, not deleted). If it cannot finish after the switch, the copy stays and its card gets "Finish: remove this copy". The reason Send / Bring is off is now written under them.
- `server.py`: `MERGE_COPY_PY` (`apply` / `finish`), `App.sync_merge_copy` / `_merge_copy` / `_sync_settled`, `POST sync/<name>/merge-copy {finish?}`; `merged` in `COPIES_PY` and `sync_computers`. `app.js`: `mergeBtn`, `.sy-why` in `moveBtns`.
- Refused before any write: running processes or containers in the copy; another computer in the copy; unfinished git commands, worktrees or submodules; uncommitted files, commits, branches or a stash only in the shared folder; unreadable files.
- Rules: the copy wins for tracked files. Outside git, the newer file goes to BOTH folders. Files only in the shared folder stay. Replaced files are kept in `~/.cache/simabworkspace/merge-backups`; an error during `apply` rolls back. Not synced paths do not move (except tracked files); `/docker/data` and `node_modules` never do.
- Gotchas: the whole `.git` is replaced, because a different `.git/index` on the two sides is a Mutagen conflict. Chats are listed only for copies whose folder exists (REMOTE_LIST_PY), so they are copied before removal. The marker `merged-copies/<slug>.json` holds `heads`, `at` and `dirty` (so a retry is not blocked by what the first try brought).
- Tests: `test_merge_copy_*`, `test_sync_settled_says_why_not` (test_devices.py), "Computers tab: why Send is off…" (app_test.js). Not tried with a real Mutagen session. Commit: 89c324b

## 201. v1.83.0: Computers tab: "Old copies and backups" with size and Delete

- User view: at the bottom of Sync → Computers, each removed copy and move backup of the project: size, date, path, "Delete…" (asks, then deletes for good). Hidden when there are none. A backup of a move that is not finished cannot be deleted.
- `server.py`: `KEPT_PY` (`list` / `delete`), `sync_kept`, `sync_kept_delete`, `GET sync/<name>/kept`, `POST sync/<name>/kept-delete {kind, name}`. `app.js`: `keptBox`, `loadKept` (loads on its own: `du` can be slow; after 25 s the size is "unknown").
- Safety: only `<folder>@<computer>-<date>` directly in removed-copies / merge-backups; no links; nothing running in it. `<name>.from` (written by the move and by "Put aside") holds the shared folder, so a project with the same folder name does not see it. Older ones have no `.from` and match by name only.
- Tests: `test_kept_copies_and_backups_are_listed_and_deleted` (test_devices.py), "Computers tab: why Send is off…" (app_test.js). Commit: 89c324b

## 202. v1.84.0: The Sync window is live (no Refresh button); the one-button move shows its step

- User view: while the Sync window is open, its tabs, conflict counts, copies, git state and old copies update by themselves. Computers shows "● Live", or "Not live: why · last read N ago" (the last answer stays). The move shows "2/6 · Checking, moving and comparing the files… 1m 5s", also when the window is closed and opened again; if it stops, the reason stays there. A moved copy that was kept no longer says "Not used for 30 days".
- `server.py`: `merge_jobs`, `step()` in `_merge_copy`, `sync_live`, `GET sync/<name>/live` (memory only). `_merging` / `_merge_lock` are now per App (before: shared by every web user). `sync_computers` uses `projects(max_age=3)`.
- `app.js` `syncDetails`: `tick` every 2 s (`live` + `loadDetails(true)`); on the Computers tab, `loadComputers(true)` at most every 3 s and 5 s after an error. When a step ends, everything is read again. `loadKept` (`du` is slow): when the copies change, when a move ends, or every 60 s. It stops when the window closes and waits while the page is hidden.
- Gotchas: `put()` / `drawComputers` redraw only when the data changed, so clicks are not lost; `put()` also waits while a field in that pane has the focus. Older answers are dropped (`detSeq`, `compSeq`, `keptSeq`). During the switch there is no session for a moment, so automatic errors are ignored. Nothing redraws under a running Bring / Remove (`acting`, `deleting`).
- Tests: "Sync window is live…" (app_test.js; the timer is run by hand, because the JS run has a 60 s limit), `test_merge_copy_flow_…` (test_devices.py). Commit: 12b8143

## 203. v1.84.0: Ctrl+P and Find file search like VS Code; an open file can be closed

- User view: Ctrl+P finds by letters in order (`upc` → `UserProfileCard.tsx`), words in any order, `main.go:12` (line), `\` as `/`. File names come before paths, matched letters are marked. Nothing typed: last opened files first. Ctrl+P again = next file. Find file in the Files tab uses the same search. New ✕ in the file header; ✕ and ← ask before dropping unsaved changes.
- Ctrl+P did nothing when: the active tab was a terminal but the focus was elsewhere (now only typing in the terminal keeps the key, `inTerminal`); a dialog was removed from `#modal-root` without close (the stale `modalStack` is cleared); the browser gave no `e.code`. Find file in the server's own Files tab no longer stays on "Looking…": it says it works in a project.
- `app.js`: `projectFiles(name, onFresh)` (kept list at once, new one behind it), `fuzzyAt`, `matchWord`, `parseFileQuery`, `findFiles` (`memo`: a longer search looks only at the shorter one's results), `markHits`, `recentFiles` / `addRecentFile` (localStorage `sw-recent-files:<project>`), `quickOpen`. `files.js`: `loadAll`, `renderMatches`, `closeFile(force)`, `openAt` (a file with unsaved changes is not loaded again), `SW.fileIcon`. `app.css`: `.qo-*`, `.hit`.
- `server.py`: `project_files(project, max_age=60)`; `GET files/<name>?fresh=1` → 3 s. The @ list keeps 60 s. Still .gitignore-aware, at most 30,000 files.
- Tests: "file search ranks like VS Code…", "Ctrl+P: a line, the last files…" (app_test.js), `test_file_finder_reads_a_fresh_list` (test_sftp.py). Commit: 12b8143

## 204. v1.84.1: A pull with conflicts opens the resolver in the Git window

- User view: when Pull (or Pull & push) stops with conflicts, the first conflicted file opens for resolving in the same window; the message no longer sends the user to VS Code. "Pull N repos" goes to the first repository with conflicts. After "Mark resolved" / "Take … file", the next conflicted file opens by itself; after the last one, commit finishes the merge.
- `app.js` `gitDialog`: `openConflict()` (also leaves the History tab), used by `action`, `runAll` (`stuck`) and `resolved()` in `mergeView`. No server change (`conflict` / `resolve` were there).
- Gotchas: "Pull N repos" does not switch away from a conflict that is already open (its picks are not saved yet); after resolving, nothing opens if the user chose another file meanwhile. Sync conflicts of whole folders are still not solvable in the Sync window.
- Tests: "git panel: a pull that stops with conflicts opens them here…" (app_test.js). Commit: b4e4eb5

## 205. v1.84.3: Windows: "Connect this computer" no longer stops at "no answer in 30s"

- User view: on the Windows app, Settings → Computers → Connect this computer kept saying "Cannot connect — cannot reach the server: no answer in 30s" and retried forever. Now it connects.
- Cause: Windows' ssh.exe often does not pass on the end of a piped stdin, so the script on the server (`json.load(sys.stdin)`) waited forever. Every `remote_python(..., stdin=…)` call was hit (pc setup first of all).
- `server.py`: `STDIN_PRELUDE` + `remote_python`: when there is stdin, the length goes first on its own line; the prelude reads exactly that much and puts it back as `sys.stdin`. Calls without stdin are unchanged.
- Gotcha: a script sent with stdin must not start with `from __future__` (the prelude goes before it).
- Tests: `StdinWithoutEof` (test_windows.py) — stdin is never closed, the answer still comes.

## 206. v1.85.0: "Move everything to the shared folder" asks instead of refusing when only the shared folder's own work is in the way

- User view: when the shared folder has files not committed, commits/branches you do not have, or a git stash, the move no longer just stops with "Not moved — … commit them there first". A dialog lists them and offers "Move anyway": your copy becomes the reference, everything it replaces in the shared folder (files and its `.git`) is kept in the merge backup ("Old copies and backups"). Something still running in the copy, a container on it, an unfinished git command, worktrees, unreadable files still stop it.
- `server.py` `MERGE_COPY_PY`: new optional 5th arg `force`; those four reasons go to `ask` (not `why`); no `why` + `ask` + no force → `{ok: false, why: [], ask}` before anything is written. `_merge_copy(..., force)` returns `{ask, removed: false}` (job why "waiting for your answer"); POST `sync/<name>/merge-copy` takes `force: true`.
- `app.js` `mergeBtn`: `go(body)`; on `r.ask` → `confirmDlg(..., 'Move anyway', danger)` → `go({force: true})`.
- Tests: `test_merge_copy_stops_before_it_writes_anything` (asks, running still refused with force, force moves + backs up), `test_merge_copy_moves_everything…` (ask key).

## 207. v1.85.0: No own server copy per computer by default; Settings → Sync lists every project's server copies

- User (2026-12-02): every `<folder>@<computer>` copy takes a lot of disk on the server; wants one shared folder, and one place to clean all copies up.
- Rule removed: `ownCopy` is `never` (default) | `always`; the old `auto` and True/False become `never` (`SETTING_CHOICES`, `Store` load, `own_copy_mode`). `add_project` makes a copy only with `always` (any other computer syncing it, online or not). Settings select: "Never — one shared folder" / "Always".
- `app.js` `copiesBox()` (Settings → Sync, after `otherPcsRow`): for each synced project reads `GET sync/<name>/computers` (3 at a time), lists the ones with copies: `shared (…) · @laptop (this computer) · @desk (desk)`. "Use the shared folder…" (this computer works in a copy, `copyOf`) and "Use the shared folder for all N…" run `merge-copy` one by one; the ask of §206 comes per project. "Remove @x" = `remove-copy` (put aside), off while that computer used it in 30 days or something is not committed/pushed — another computer's copy is moved from that computer's app.
- `mergeCopyApi(name, body)`: shared by `mergeBtn` and `copiesBox`; `r.ask` → "Move anyway" → `{force: true}`; null = cancelled.
- Tests: `test_a_project_another_computer_syncs_gets_its_own_server_copy`, `test_old_setting_values_do_not_block_saving`; app_test.js "settings → Sync: projects with server copies…".
- Commit: bf3f361 (v1.85.0)

## 208. v1.85.1: Commands of the chats (onpc) run at a low priority on the user's computer

- User (2026-12-03): `go build` / `compile` sent by chats to their computer pushes the CPU to 100% and freezes the desktop.
- `server.py` `pc_shell_argv`: on Linux/macOS the shell is started under `nice -n 10` (when `nice` exists) — idle cores are still used, the desktop comes first. Windows: new `PC_RUN_FLAGS` (new process group | no window | `BELOW_NORMAL_PRIORITY_CLASS` 0x4000) used by `PcHub._exec` and `start_bg` (dev servers too).
- Tests: `tests/test_onpc.py` `LowPriority` (argv starts with nice, a real child reports nice +10; Windows flag bits).

## 209. v1.86.0: Token saving in chats: context chip, "Continue in a new chat", Compact, CLAUDE.md rules

- User (2026-12-04): chats use too many tokens; wants the savings built in for every user, and a long chat should offer to go on in a new session.
- `chat.js` section "keeping a chat cheap" (before `P.newChat`): `ctxTokens(usage)` = input + cache read + cache creation + output of the last main-agent `assistant` message (`onAssistant`) → `setCtx` paints the `.cb-ctx` chip in the composer bar (hidden at 0, `.long` from `CTX_LONG` = 120k); `onResult` adds "N context" to the result line.
- Long chat: `suggestFresh` adds once per conversation (`freshShown`) a hint under the result line with "Continue in a new chat" and "Compact".
- `handoff()`: sends `HANDOFF_ASK` (summary: goal, done with file:line, decisions, left, next step); the next `result` → `finishHandoff` keeps the summary (+ what was in the box) in `handoffText`, calls `sessions/<id>/new-chat`; the `clear` message puts it in the box (before `prefillStarter`, which then skips). `compact()` sends `/compact`.
- `leanRules()`: reads `CLAUDE.md` via `fs/<p>/read`; "not a file" = missing → new file (force); otherwise appends `LEAN_RULES` with the read mtime; the `LEAN_MARK` comment makes it once only; any other read error writes nothing.
- Reached from the chip menu (`ctxMenu`) and the chat ⋯ menu (not for other-AI `agent` chats). CSS: `app.css` `.cb-ctx`, `.rl-fresh`.
- Tests: `tests/js/chat_test.js` "token saving: …" (2).

## 210. v1.87.0: One chat starts others ("reference" chat): ▶ chat / Run all N in new chats

- User (2026-12-04): a chat writes several prompts (one per task, to keep each conversation small); opening a new chat and pasting each by hand is slow — one chat should start the others.
- `chat.js` `codeBlock`: a block with no language or `prompt` / `text` / `txt` / `md` / `markdown` and ≥ 20 chars (`isPromptBlock`) gets a `▶ chat` button (`.cb-run`) beside copy, only when rendered inside a ChatTab (`_curChat.spawnChats`). `markdown(src, chat)` collects them in `_prompts`; 2 or more → `runAllBar` "▶ Run all N in new chats" (`.cb-runall`) at the end of the answer.
- `P.spawnChats(list)`: one `SW.openSession({kind:'chat', project}, {background:true})` per prompt, one after the other, then `queueSend(text)`. `P.sendQueued` runs after the chat's first state message (`stateSeen`, set in the `t:'s'` handler after `prefillStarter`): the project starter (if any) + the prompt are sent once. No server change.
- CSS: `app.css` `.cb-run`, `.cb-runall`.
- Tests: `tests/js/chat_test.js` "reference chat: …".
- Same version, part 2 — the user: one chat must manage the others itself, "growing like a tree". Every Claude chat now gets the MCP server `chats` (`server.py` section "chats that start chats", after `RELAY_KEY_RE`):
  - `CHATS_MCP_PY` runs on the server beside Claude, inline in `--mcp-config` (`chats_mcp_config(key)`, env `SIMAB_CHAT` = the chat's relay key); `chat_remote_script` adds `--allowedTools mcp__chats --mcp-config CFG ${M:+"$M"}` (the Local only `pc` config rides in the same flag).
  - Tools: `start_chat {prompt,title}` writes `~/.cache/simabworkspace/tree/<key>.json` (parent, depth, prompt) and answers `Chat KEY started ("TITLE") … [sw-spawn:KEY]`; limits `CHATS_MAX_DEPTH` 3, `CHATS_MAX_KIDS` 10. `list_chats` (tree), `wait_chats {ids,timeout_s≤540}`, `chat_answer {id}`, `send_chat {id,message}` (only when done; writes a user line into `chats/<key>/in`), `stop_chat {id}` (SIGTERM to the relay daemon pid of the chat and of every chat under it) — only chats under the caller. State from the child's relay `out.log` tail + `answers.log`: opening / not opened (no app open in 90 s) / working / waiting for the user / done / closed.
  - UI: `chat.js` `onUser` → on a live (not replayed) result of `mcp__chats__start_chat`, `openSpawned` opens `{kind:'chat', project, relay:KEY, spawn:true, title:'↳ TITLE'}` in the background.
  - App: `POST sessions` with `spawn` → one tab per relay key; `build_chat` treats the key as new (`relay_restored` false); before the ChatSession, `CHATS_CLAIM_PY` (O_EXCL `<key>.opened`: only the first device gets the card) gives prompt / parent / model / effort; `_spawn_settings` sets the card's model + effort and the parent ChatSession's mode (plan → default) on `built`; after `c.start()` the prompt + `CHATS_REPORT` is sent. `ChatSession` event `user` with `isReplay` while not busy (5 s after a re-attach) → busy (a message from `send_chat`).
  - Tests: `tests/test_chat_tree.py` (real MCP process), `tests/test_chat_relay.py` BuildChatRelay (spawn), `tests/js/chat_test.js` "chat tree: …".
- Part 3 (token saving): `start_chat` takes `model` (haiku / sonnet / opus) and `effort`, its description tells Claude to pick the cheapest; every started chat is asked (`CHATS_REPORT`) to end with `## Report` (≤ 10 lines); `chat_answer` gives only that report (no report → the last 1500 chars), `full: true` the whole answer; `list_chats` shows the report's start. Tests: `tests/test_chat_tree.py` (model/effort, report, `SpawnSettings`).
- Part 4 (the rest of the suggestions):
  - Budget: setting `treeBudget` (USD, default 10, 0 = no limit; Settings → Claude "Budget per chat tree", both settings forms in `app.js`) → `build_chat` make_argv → `chat_remote_script(..., budget)` → `chats_mcp_config` env `SIMAB_BUDGET`. In the MCP, `scan(k)` sums `total_cost_usd` of the chat's results (a lower value = Claude restarted: the old count is added); `tree_cost` = the root (`root(k)`, up the cards) + `below(root)`; `start_chat` / `send_chat` refuse once it is reached; `list_chats` / `wait_chats` end with "tree spent $X of $Y".
  - Auto-close: `chat_answer` puts `readAt` on the card (`send_chat` removes it); `sweep()` (in list_chats / wait_chats) sends SIGTERM to a chat that is done, read and quiet (out.log mtime) for `CHATS_CLOSE_AFTER` (600 s), card `closedAt`.
  - Same files: `scan` collects `file_path` of Edit / Write / MultiEdit / NotebookEdit / mcp__pc__Edit|Write (made absolute with the card's cwd); `same_files` flags a path edited by 2+ chats of the tree in list_chats / wait_chats; start_chat's description asks for one set of files per chat.
  - Card writes go through `save()` with a per-thread temp name (tool calls run side by side: a shared `.tmp` broke the card).
  - Tree view: `CHATS_MCP_PY --tree KEY [BUDGET]` prints the whole tree (root, nodes with depth / state / cost / model, budget, cost); `GET sessions/<id>/tree` → `App.chat_tree`. `chat.js` `treeMenu` (chip `↳ tree` `.cb-tree`, shown once the chat started one; ⋯ menu "Chat tree…") lists it with marks ✓ … ? ■; a click → `showTreeChat`: its tab if open (by `info.spec.relay`), else opens it on that relay key.
  - Tests: `tests/test_chat_tree.py` (budget, auto-close, same files, --tree), `tests/js/chat_test.js` "chat tree: the tree menu …".

## 211. v1.87.1: Claude splits work into chats by itself

- User (2026-12-04): «I should not have to say it — it must understand by itself».
- `CHATS_MCP_PY` answers `initialize` with `instructions` (`guide()` → `GUIDE`); Claude Code puts MCP server instructions into the system prompt. GUIDE: split without being asked when there are 2+ sizable independent tasks (or independent parts of a big one), stand-alone prompts, cheapest model, own files, one line to the user, then wait_chats + chat_answer + one combined answer; do it here when small, dependent, same files, or the user follows it here. A chat at `MAX_DEPTH` gets "do its work here, start no chats".
- Tests: `tests/test_chat_tree.py` `test_claude_is_told_to_split_work_by_itself`.

## 212. v1.87.2: reopening a chat failed with "cannot access local variable 'k'"

- Bug from 210: the start_chat claim (`CHATS_CLAIM_PY [k]` → `spawnCard`) was pasted into the "resume: already open?" branch of `App._create_session`, so every resumed chat hit an unset `k` (500 "internal error"). It now sits only in the `spawn is True` branch, after the "same relay key already open" check.
- Tests: `tests/test_chat_tree.py` `test_reopening_a_chat_does_not_claim_a_started_chat`.

## 213. v1.87.3: No "paste this prompt into a new chat" any more

- User (2026-12-04, screenshot): after «پرامپت آپارات رو بده» Claude answered with a prompt and "put it in a new chat (/clear)".
- `GUIDE` in `CHATS_MCP_PY`: never hand over a prompt to paste or tell the user to open a new chat / run /clear (also when a project rule says the next part belongs in a fresh chat): start_chat it and say so in one line; "give me the prompt" for a next task = start it.
- Chats opened before 1.87.0 (or not restarted since) have no `chats` tools: Restart the chat.
- Test: `tests/test_chat_tree.py` `test_claude_is_told_to_split_work_by_itself`.

## 214. v1.87.4: Chat tree: live list of started chats above the chat box

- User (2026-12-04, screenshot): Claude started 2 chats then waited (`wait_chats`), but no list / count / cost / tree showed; after "— resumed —" even the `↳ tree` chip was hidden (it was shown only on a live start_chat result).
- `chat.js`: `kidsEl` (`.agents.kids`, above the agents panel). A start_chat result shows it (`showKids`) also on replay (tabs are still opened only on a live result); other `mcp__chats__*` results refresh it. `refreshKids` → `GET sessions/<id>/tree` every 5 s while a chat of the tree is opening / working / waiting, else every 60 s; stopped in `dispose`. `renderKids`: head "N chats · X working · Y done · $cost of $budget" (click folds), one row per chat (not this one): indent, spinner or mark, title, state, model, cost; a click → `showTreeChat`.
- CSS: `app.css` `.kids …`, `.kid-ind`, `.kid-mark`.
- Test: `tests/js/chat_test.js` "chat tree: a live list of started chats …".

## 215. v1.87.5: Chat tree list: every chat's state in words

- User (2026-12-04, screenshot): in the list it was not clear what each chat was doing ("not opened" was counted as working, "done" said nothing more).
- `server.py` `tree_json` (in `CHATS_MCP_PY`): each node also has `at` (when it was started), `readAt` (when the parent read its report), `quiet` (seconds since its last output).
- `chat.js` `kidState(n)` → group + label + detail + tooltip: starting / working (last output Xm ago · started Ym ago) / needs you (red) / not started — click to start it (amber) / done (report read Xm ago | report not read yet) / closed (finished | stopped before it finished). Head counts per group: "N chats · X working · Y need you · Z not started · W done · $cost of $budget". Row class `.kid.<group>` colours label and mark (`app.css` `.kid-st`).
- `showTreeChat`: a "not opened" chat opens with `spawn: true`, so the server claims its prompt and sends it (before, it opened empty).
- Tests: `tests/js/chat_test.js` "chat tree: a live list …", `tests/test_chat_tree.py` `test_tree_json_for_the_app`.

## 216. v1.87.6: Chats started by a chat live inside it (no tab of their own), Minimize goes back

- User (2026-12-04): every started chat opened its own tab — too many tabs, "I don't know what is what"; clicking a chat in the list should show it in the same chat area, and it should minimize back.
- `app.js` `nestTab(child, parent)` (exported `SW.nestTab`): `child.nestParent`, tab button hidden (`.nested-tab`), moved to the parent's group; `showInGroup` keeps the parent's tab lit while the child shows; `nestTab(child, null)` undoes it. `removeTab`: closing a parent gives its chats their own tabs back.
- `chat.js`: `openSpawned` and `showTreeChat` nest the tab they open (`P.nest`); `renderKids` nests already open tabs of my direct chats (depth + 1, `openTreeTab`), so tabs from before this version / after a reload move inside too. `setNest(parent)` adds `.nest-bar` on top of the child: "⌄ Minimize" (→ `SW.activate(parent)`) + "parent › child".
- CSS: `app.css` `.nested-tab`, `.nest-bar`, `.nest-path`.
- Tests: `tests/js/app_test.js` "chat tree: a started chat lives inside its parent …", `tests/js/chat_test.js` "chat tree: a live list …" (adoption).

## 217. v1.87.7: A chat whose started chats finish after its turn ended now gets their results

- User (2026-12-04): Claude says it waits for its chats, but their result never comes. Cause: its turn ended (or `wait_chats` timed out and it stopped) while they worked; nothing told it later.
- `CHATS_MCP_PY --wake KEY` (`wake()`): when none of KEY's chats is working / opening and some are done (or closed finished) without `readAt`, answers `{wake: true, titles}` once per set of such chats (O_EXCL file `tree/KEY.wake-<ids>`: one device only). `App.chat_tree_wake` → `POST sessions/<id>/tree-wake`.
- `chat.js` `wakeForKids(t)` (after each `refreshKids` with no chat working / needing the user): if this chat is idle and online and has unread finished chats, asks the server; on `wake` sends `KIDS_DONE_ASK` ("The chats you started have finished: “…”. Read their reports (chat_answer) and give me one combined answer."). `wokeSig` stops asking again for the same set.
- `GUIDE`: do not end the turn to wait; after a `wait_chats` timeout call it again (the app messages it if the turn ends anyway).
- Tests: `tests/test_chat_tree.py` `test_wake_once_when_its_chats_finished_unread`, `test_claude_is_told_to_split_work_by_itself`; `tests/js/chat_test.js` "chat tree: chats that finished after my turn ended …".

## 218. v1.87.8: Windows: Claude chat no longer fails with "[WinError 206] The filename or extension is too long"

- User (2026-12-05): opening a Claude chat on Windows → "could not start: [WinError 206]". Cause: the relay (`CHAT_RELAY_PY`) and the "chats" MCP (`CHATS_MCP_PY`) went inline, quoted several times, into ssh's command: ~64 KB; Windows allows 32767 chars.
- `server.py` `install_helpers(conf)` (line 2491): copies both programs once per process and server to `~/.cache/simabworkspace/bin/{relay,chats}-<sha1[:12]>.py` (`HELPERS_INSTALL_PY` over ssh stdin; keeps existing files). `chat_remote_script` / `chats_mcp_config` / `chat_relay_command` take `installed=True` → run those files (relay: `SW_RELAY=$(cat file)`, falls back to plain Claude when missing). Line now ~4 KB.
- Only on Windows (`IS_WIN`, server chat `make_argv`, line 4952), only for relay start / no relay; install failure → inline as before.
- Tests: `tests/test_chat_relay.py` `InstalledHelpers`.

## 219. Test only: the "Sync window is live" JS test no longer fails now and then

- Cause: the Sync window redraws its computers pane when the minute changes (`drawComputers` key has `Math.floor(Date.now() / 60000)`, for "5m ago"); the test moves the clock 7 s and checks the same nodes stay, so a minute boundary inside that span failed it (~1 run in 8, more under load).
- `tests/js/app_test.js` "Sync window is live …": the fake clock starts 0.5 s after a minute begins. No app change.

## 220. A chat's tab keeps blinking while chats it started still work

- Before: the ✳ stopped once the parent's own turn ended, though its started chats (nested inside it, no tabs of their own) were still working.
- `gui/static/chat.js` `P.setBusy` (line 876): the `busy` class = own turn busy **or** `this.kidsLive`; `P.refreshKids` sets `kidsLive` from `renderKids` (true while a tree chat is working / waiting for the user) and toggles the class. The `busy` flag itself (Stop button, close warning) is unchanged.
- Test: `tests/js/chat_test.js` "a live list of started chats …".

## 221. v1.87.9: Chat tree: planned steps listed, status line says which chats it waits for, Claude says how many chats

- Why: Claude started only "step 1" of 3 (they depended on each other); the list said "1 chat" and the status line "running mcp__chats__wait_chats", so the user thought chats were missing.
- Chats MCP (`CHATS_MCP_PY` in `gui/server.py`): `start_chat` takes `then` (titles of later steps, line 2723), saved on the card; `tree_json` (line 2815) adds a node `state: "planned"`, `key: "plan:<parent>:<i>"`, `after` = the step before, for each title of the latest plan not started yet. GUIDE: say how many chats and why; for steps one after another start the first with `then`.
- `gui/static/chat.js`: `kidState` "planned" (line 2431, group `next`, dim, not clickable, never nested); list head "1 of 3 chats started · 1 working · 2 planned"; `toolPhase`/`waitPhase` (line 956): status line "waiting for 1 chat: Step 1", "starting a chat: Step 2", refreshed with the list. `app.css` `.kid.next`.
- Tests: `tests/test_chat_tree.py` `test_planned_steps_show_until_started`; `tests/js/chat_test.js` "planned steps are listed …".

## 222. v1.88.0: Start at login: the app runs in the background when the computer starts

- Why: the user wanted the installed app to start by itself (no window) every time the laptop/PC is switched on, so sync, tunnels and chats are ready.
- `gui/server.py` section "start at login" (line 12199): `login_start_file` = Windows Startup `simabworkspace.cmd` (pythonw … start), macOS `~/Library/LaunchAgents/com.simabworkspace.app.plist` (RunAtLoad, PATH copied from now, AbandonProcessGroup so launchd keeps the detached server), Linux desktop `~/.config/autostart/simabworkspace.desktop`; WSL/other → None (option hidden). `serve()` rewrites an existing entry so it follows a new Python/path.
- New command `server.py start` (line 18772) = `ensure_running` only, no window (also `simabworkspace gui start`). Sync starts with the server (`guarded_daemon_start`).
- API `POST /api/login-start {on}` (blocked on web); `GET connection` adds `loginStart`, `loginStartOk`. Settings → Sync: checkbox "Start at login" (`gui/static/app.js` line 4612).
- Tests: `tests/test_gui_server.py` `test_login_start_linux_and_mac`, `test_start_command_opens_no_window`; `tests/test_windows.py` `test_login_start_in_startup_folder`.

## 223. v1.88.1: a hung Claude request is sent again by itself; chats started by a chat stay inside it on every device
- Why: the API sometimes takes a request and never answers; Claude then waits for ever ("requesting…", quiet for minutes) until the user interrupts and writes "continue". And on the tablet/web every child chat of a chat tree opened as its own tab.
- `gui/server.py` `ChatSession._check_stall` (line 4232), run every 2 s from `_watch_link`: `system/status: requesting` sets `_req_at`; any stream_event/assistant/result/control_request clears it. Busy + 90 s (`REQ_STALL`) without an answer → `_error` line "No answer from Claude's server…", control `interrupt`, then on the `result` (or after 15 s) sends `CONTINUE_TEXT` as a user message. At most 3 tries in a row (`STALL_TRIES`), reset when an answer streams.
- `App._spawn_settings` (line 15358) puts the parent's relay key in the child spec as `parentRelay`. `gui/static/app.js` `nestByRelay` (line 1955), called from `addTab`: a chat tab with `parentRelay` goes inside the open parent tab (`nestTab`); a parent tab that opens later takes its open children in.
- Tests: `tests/test_chat_stall.py`; `tests/test_chat_tree.py` SpawnSettings; `tests/js/app_test.js` "chat tree: a chat with parentRelay opens inside its parent…".
- Older started chats (made before `parentRelay`): `App._find_parent` (gui/server.py line 14881), called from `_restore_one`, reads the parent from the chat's tree card on the server (`CHATS_PARENT_PY`: `~/.cache/simabworkspace/tree/<key>.json` → `parent`) before the restored tabs are served. `build_chat` keeps a valid `parentRelay` and `_restore_one` passes it on, so it survives restarts. Tests: `tests/test_chat_tree.py` `test_old_started_chat_finds_its_parent_from_the_tree_card`, `tests/test_chat_relay.py` BuildChatRelay.
- Closing a parent chat tab closes the chats nested in it too (`removeTab` in gui/static/app.js line 1986: kill → `removeTab(child, 'keep')` = DELETE `?keep=1`, their Claude keeps working; the parent's chat list opens them again). Before, they popped up as tabs. Moving the parent to another window still gives them their own tabs here. Test: tests/js/app_test.js "chat tree: … closing the parent closes it too".

## 224. Computers link no longer stuck on "connecting" on a slow line
- Why: the user's computer stayed on "connecting" (or kept reconnecting) while a plain `ssh` to the server worked. The link checked the server once, 2.5 s after starting `ssh -R`; on a slow line ssh was still logging in, so the check failed, the link was killed and started again — for ever.
- `gui/server.py` `PcHub._loop` (line 9791): a failed check within `PC_LINK_GRACE` (25 s) while ssh still runs → wait 1.5 s and check again; only then error + retry.
- `pc_drain` (line 9608): a thread reads the link's stderr all the time (last 20 lines kept for the error text); before, stderr was read only at the end, and a full pipe could freeze ssh.
- Tests: `tests/test_onpc.py` Link `test_slow_line_is_not_killed_while_ssh_still_opens_the_socket`, `test_drain_keeps_the_last_lines`.

## 225. Claude use per user, for the server's admins
- Why: admins want to see, for every SSH user of the server, which projects they work on, how much Claude they use and who uses the most.
- `gui/admin_usage.py` (new, stdlib, server side only): `sudo python3 gui/admin_usage.py install --admins a,b` once → group `simab-admins` (exactly these users), `/etc/simab-admin.json`, a root copy at `/usr/local/lib/simabworkspace/admin_usage.py`, systemd `simab-admin-usage.timer` (every 10 min). `collect` (root) reads every user's `~/.claude/projects/**/*.jsonl` (last 60 days, one reply counted once by message id + requestId, unchanged files from `cache.json`), `who` (online + from where) and running `claude` processes with their folder, and writes `/var/lib/simab-admin/usage.json` (root:simab-admins 0640). Cost = API prices per model (`PRICES`; cache write 1.25x input for 5 min, 2x for 1 h). Heavy user = this week ≥ $5 and ≥ 2x the average of the others. `report` prints a table in the terminal.
- `gui/server.py` `ADMIN_USAGE_PY` (line 11881) + `App.admin_usage` (line 15125), route `GET admin-usage`: reads that file over SSH as the signed-in user; `{admin: false}` unless the user is in its admin list (before install: only sudo/wheel users see the setup line).
- `gui/static/app.js` `usageDialog` → admins get "Use per user…" → `adminUsageDialog` (line 6012): per user online/from, working now, today/7/30 days, top projects; heavy ones red. CSS `.auser` in app.css.
- Tests: `tests/test_admin_usage.py`; tests/js/app_test.js "Claude usage: admins see every user, the heavy one marked".

## 226. Admin usage: a file per admin instead of a group
- Why: after install the admins still saw nothing — the app's SSH connection (ControlMaster) was opened before they joined `simab-admins`, and group membership only counts in a new sign-in.
- `gui/admin_usage.py`: no group any more (install removes the old one). `collect` writes `/var/lib/simab-admin/<admin>.json` owned by that admin, mode 0400, folder root 0711; files of users no longer in `/etc/simab-admin.json` are removed (the old `usage.json` too). Works at once.
- `gui/server.py` `ADMIN_USAGE_PY`: admin = listed in `/etc/simab-admin.json`; reads only `<me>.json`; listed but no file yet → `installed: false` (the setup line).
- `gui/static/app.js` `adminUsageDialog`: the setup line is one command with full paths (`curl … /tmp/admin_usage.py && sudo python3 /tmp/admin_usage.py install --admins <me>`), from GitHub main (`ADMIN_USAGE_URL`).
- Tests: `tests/test_admin_usage.py` ServerSide; tests/js/app_test.js "Claude usage: admins see every user…".

## 227. Admin usage as a dashboard: range, daily chart, user → projects → one project's report
- Why: the admins wanted charts and, per user, a click on any project for its report in a range they pick.
- `gui/admin_usage.py` `summarize`: every user also gets `series` = {project: {day: [usd, tokens, output, replies]}} for all 60 days (the chart and any range are computed in the browser).
- `gui/static/app.js` `adminUsageDialog` (line 6053, wide modal): range chips Today/7/30/60 days + from/to dates; stat tiles (cost, tokens, output, replies, active days); `adminBars` = cost per day, one hue, hover a day for its numbers; ranked rows with a share bar (`ranked`). Click a user → their chart + projects; click a project → its chart + a day table. Breadcrumb "All users › user › project" goes back. Online text = number of sessions + real addresses (tmux lines from `who` are left out). CSS `.adash/.achart/.arow/.astats` in app.css (old `.auser` removed).
- Tests: tests/js/app_test.js "Claude usage: admins see every user, the heavy one marked"; `tests/test_admin_usage.py` Summary.

## 228. Fewer tokens: chats per chat in Settings, auto-compact of a quiet chat, Read cut at 40 KB, parent delegates follow-ups
- Why: the user's costs came from big contexts — parent chats doing the work themselves, huge `pc` Reads, and big chats re-sent after the 1 h cache expired; the 10-chat limit was fixed in code.
- Settings (`gui/server.py` DEFAULT_SETTINGS/SETTING_RANGES): `chatsMaxKids` (1–200, default `CHATS_MAX_KIDS` 10) reaches the chats MCP as env `SIMAB_KIDS` (`chats_mcp_config(..., kids)`, `chat_remote_script(..., kids)`); applies to chats started after the change. `autoCompactMin` (0–55, default 50, 0 = off) + `autoCompactK` (default 60).
- `ChatSession._check_idle_compact` (called from `_watch_link` every 2 s): not busy, no pending permission, not an agent chat, context (last top-level assistant usage, `_ctx`) ≥ K·1000, quiet N min but < 60 → sends `/compact` once (`_compacted` re-armed by the user's next message) and logs `_autocompact` → chat.js mark "— quiet N min with Xk tokens: compacting before the cache expires —". Why < 60: Claude's prompt cache lives 1 h; compacting before it reads the context at the cached price.
- `pc_read`: one Read returns at most `PCFS_READ_MAX` = 40 000 chars, then "… (cut at 40 KB: read on with offset=N, or Grep…)" (a 2000-line read could be ~190 KB and stays in context for every later call).
- Chats MCP instructions: once a chat started chats it is their coordinator — follow-ups on a part go to that chat (send_chat), not read/grep/fix in the parent.
- Working without breaks: `autoCompactWorkK` (default 100, 0 = off) — 2 s after an answer ends with context ≥ that many k tokens the chat compacts at once (log `working: true`, mark "— Xk tokens: compacting now, while it is cheap —"). The compact text is `ChatSession.COMPACT_TEXT` = `/compact Keep: task, files (file:line), decisions, open items, running chats. Drop: tool outputs…`.
- Settings UI: app.js both Claude sections, after "Budget per chat tree".
- Tests: `tests/test_chat_autocompact.py`; `tests/test_chat_tree.py` ChatsMcp `test_limit_comes_from_settings_env`, `test_setting_reaches_mcp_config`; `tests/test_sftp.py` `test_read_cut_at_40kb_says_where_to_go_on`.

## 229. Claude sessions dialog: the parent chat is marked and its started chats sit under it; running chats stay in the past list
- Why: the user closed a parent chat's tab by mistake and could not find it: the running list showed it unmarked among its many started chats, and the earlier-conversations list hid every running conversation.
- `gui/server.py` `CLAUDE_RUNNING_PY` `sessions()`: each session gets `parent` = the `parent` relay key from its tree card `~/.cache/simabworkspace/tree/<relay>.json` ("" when none).
- `gui/static/chat.js` `runTree(list)` (exported on `window.SWChat`): rows `{x, depth, kids}`; chats that started others first, each started chat right under its parent (depth, indent 22 px per level, max 4), lone chats after; loops in the cards still listed once.
- `gui/static/app.js` `claudeSessionsDialog`: `row(proj, x, depth, kids)` adds the `.run-tag` "parent · N chats" and `.run-row.parent` (accent border); `renderPast` no longer drops running conversations, it marks them with a "running" tag (Open resumes the same Claude as before). CSS in `gui/static/app.css` after `.run-row`.
- Tests: `tests/test_claude_running.py` `test_started_chat_knows_its_parent`; `tests/js/chat_test.js` "running sessions: parent first, its chats under it"; `tests/js/app_test.js` Claude sessions tests now expect the running one in the past list.

## 230. (v1.92.0) Computers → This computer: live link log, "How to fix" hint, Retry now / Test connection / Copy log
- Why: a user's Mac stayed on "Connecting…" with no reason shown (the error showed only in the short pause between tries) and there was no log to send.
- `gui/server.py` `pc_link_argv`: ssh runs with `-v`; `pc_drain(p, on_line)` sends every ssh stderr line to the log ("ssh: …"); `PC_SSH_NOISE` (debug/Transferred/Bytes per second/OpenSSH_/Authenticated to/Permanently added) is never the shown error.
- `PC_HINTS` + `pc_link_hint(text)` → (hint, fix): key refused, key passphrase not in agent (Mac: `ssh-add --apple-use-keychain`), too many keys, DNS, refused port, timeouts/firewall/VPN, host key changed (fix `hostkey`), forwarding refused by sshd, socket not opened (RemoteForward in ~/.ssh/config), setup no answer.
- `PcHub`: `log` (deque 400, "HH:MM:SS msg"), `note()`, `last_error` (kept while it tries again), `gen` (each start() a new loop; an old loop stuck in a slow ssh call exits, no second ssh). `_loop` logs setup / ssh start / waiting for the server / connected / error. `public()` adds `log`, `lastError`, `hint`, `fix`.
- `retry()` (stop+start, 409 when off), `test()` (thread: getaddrinfo → `pc_rtt` → ssh login via `PC_ADMIN_PY list` → online, each step into the log), `fix("hostkey")` (`ssh-keygen -R host` and `[host]:port`, then retry). API `POST pc/link {op: retry|test|fix, fix}`.
- `gui/static/computers.js` `renderThis`: "Last try: …" while connecting, `.pc-hint` box ("How to fix: …" + "Forget old key"), `renderLog`: Show/Hide log (open by default when not connected), Retry now, Test connection, Copy log (header: computer, OS, state, error + log); keeps the scroll at the bottom unless the user scrolled up. CSS `.pc-hint`, `.pc-logbox`, `.pc-logbar`, `.pc-log` in `app.css`.
- Tests: `tests/test_onpc.py` `LinkLog` (hints, -v + noise, failed link log + lastError + hint, retry = one new loop, test steps, bad ops, UI strings).

## 231. Link log: each use of the link counted, not 8 ssh -v lines; line-drop hint covers "not responding" / "read failed" / "no answer"
- Why: the Mac's log (abdollahm66) was flooded by `channel N: …` lines (the server uses the link many times a second), hiding the real error: `Timeout, server … not responding` / `server read failed: Connection reset … port 225` / setup `no answer in 30s` — the link worked, the line to the SSH port dropped.
- `gui/server.py` `PC_SSH_CHAN` / `PC_SSH_CHAN_OK`; `PcHub.note_ssh` (used by `pc_drain` of the link) counts uses (`chan_n`), `flush_chan(every)` writes "the server used the link N× (ok)" before the next real line, or from `public()` at most every 30 s.
- `PC_HINTS` line rule: + `not responding|read failed|cannot reach the server`; text says web pages may open while SSH is cut, and "the server used the link" = link fine, only the line drops; suggests a phone hotspot.
- Tests: `tests/test_onpc.py` `LinkLog.test_each_use_of_the_link_is_counted_not_listed`, `test_hints`.

## 232. Web: shared Claude login — one admin's `claude setup-token` for users without their own login
- Why: every user signed into the web version had to log in to Claude on their own; the user wants one account as the reference and everyone else logged in by default (decisions: long-lived token, admins only, a user's own login wins, token kept only in the app).
- `gui/server.py` `SETUP_TOKEN_RE`, `SharedClaudeLogin` (gate.db table `web_claude_shared`: token, by, at); `WebGate.claude_shared` → `app.claude_shared` in `_app`.
- `App.chat_auth(conf)` (web + the signed-in server only → token getter), `App.shared_login(body)` (GET status {on, by, at, admin}; POST {token} admins only via `admin_usage()["admin"]`, "" removes; token never returned). API `GET/POST shared-login`. `create_session` sets `built["auth"]`.
- `ChatSession._connect`: on "start" with a token → `make_argv(..., auth=True)` and first stdin line `{"type":"_sw_auth","token":…}` before initialize. `chat_relay_command(auth=True)` prefixes `SW_AUTH=1; export SW_AUTH;` (no-python fallback reads and drops the line). `CHAT_RELAY_PY` start: reads that line, gives the daemon `CLAUDE_CODE_OAUTH_TOKEN` only if there is no `~/.claude/.credentials.json`, `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` already. The token never goes on a command line.
- `gui/static/app.js` Claude usage dialog → `sharedLoginBox`: status line for everyone when on; admins get a password field + Save/Replace/Remove.
- Only chats (stream-json) get it; the plain "claude" terminal kind does not.
- Tests: `tests/test_shared_login.py` (real relay: token reaches Claude, own login wins, no line without token, never on the command line; admin-only set, token never returned, not sent to another server, desktop app has none).

## 233. Shared Claude login box always shows on the web
- `sharedLoginBox` (app.js): no longer hidden for non-admins when off; non-admins see the status plus how to become an admin (`admin_usage.py install --admins <you>`, the admin list in `/etc/simab-admin.json`). Admin check unchanged (`admin_usage()["admin"]`).

## 234. Fix: Shared Claude login box never appeared
- Claude usage dialog (app.js): `rows.push(shared)` ran after `openModal(...)`, so the box was never in the page. It is pushed before `openModal` now. Test: `SharedLoginBoxInDialog` in `tests/test_shared_login.py`.

## 235. Shared Claude login at the top of the usage window, errors shown
- Claude usage dialog (app.js `usageDialog`): the shared-login box is the first row (seen without scrolling); a failed `GET shared-login` shows "Could not load: <error>" instead of nothing. JS test: "usage window: an admin sees the shared Claude login form; others see why not" in `tests/js/app_test.js` (api mock `/api/shared-login`).

## 236. Shared Claude login in the installed app (server file)
- `SERVER_TOKEN_FILE` = `/etc/simab-claude-token` (root, 0644). `CHAT_RELAY_PY` start: no stdin token and no own login → reads that file (`SIMAB_CLAUDE_TOKEN_FILE` overrides, for tests) → `CLAUDE_CODE_OAUTH_TOKEN`. Works for every chat on the server, installed app and web.
- `App.server_login(body)` (installed app; `shared_login` calls it when not web): GET → `SERVER_TOKEN_PY` says if the file exists + admin; POST {token} admins only → `SERVER_TOKEN_PY stage` writes the token (stdin) to `~/.config/simabworkspace/claude-token` 0600 and returns `command` = `sudo install -o root -g root -m 644 <that> /etc/simab-claude-token && rm -f <that>`; "" → `sudo rm -f /etc/simab-claude-token`. The app has no sudo password, the user runs the line.
- app.js `sharedLoginBox`: shows `command` with Copy ("Run once on the server to finish").
- Tests: `tests/test_shared_login.py` (relay reads the file, own login wins, staging file 0600, sudo line, admin only); JS test in `tests/js/app_test.js`.

## 237. Settings → Claude: which Claude login, and a switch
- The shared-login box left the Claude usage window: app.js `sharedLoginCard()` is first in the Claude tab of both Settings bodies (web + installed). Card `.slogin`, dot `.sdot` (app.css): green pulsing = a login in use, red = none / load error. Says "Your chats use: own / shared / none"; with both, a switch Auto / Mine / Shared (POST `shared-login` {use}, any user).
- Choice per server user in `~/.config/simabworkspace/claude-login` (auto|own|shared). `SERVER_TOKEN_PY` reports `own` (live|expired|""), `pref`; `use <x>` saves it. `App._login_use` gives `using` with the relay's rule.
- `CHAT_RELAY_PY` start: an own login counts only if `~/.claude/.credentials.json` `claudeAiOauth.expiresAt` is in the future (or an API key / OAuth env var is set). auto = own while valid, else shared; shared = shared even over a valid own (drops ANTHROPIC_API_KEY); own = never shared.
- Tests: `tests/test_shared_login.py`; JS "Settings → Claude: shared Claude login card…".

## 238. Translation providers: English chats, Persian questions, select → translate, provider voice
- server.py: `clean_translate` / `translate_public` / `tr_active` / `tr_http` / `tr_texts` / `tr_multipart` (next to `clean_tts`); config in the store db key `translate` = {providers:[{id,name,baseUrl,key,model,voiceModel}], active, english}; an empty key on save keeps the old one; GET never returns keys (`hasKey`), HTTP errors mask the key.
- Routes: GET/POST `translate` (config), POST `translate/text` {texts, to: en|fa, only} → one `/chat/completions` call (several texts as a JSON array), POST `translate/voice?lang=fa|en` raw audio → `/audio/transcriptions` multipart (model, language, prompt `TR_VOICE_PROMPT`).
- gui/static/translate.js (new, loaded before voice.js): `SWTranslate` — Settings → Translate pane (several connections, one Active radio, "Chats in English"), `localize(card)` puts Persian on every `[dir=auto]` text of a question card (answers keep the original labels), select text in `.amsg/.umsg` → Translate button → `.tr-box` with Persian under each line.
- chat.js: `EN` switch in the composer bar (`cb-en`, default from settings); `submit` translates a Persian prompt to English first and sends/shows only the English; failure keeps the text. `questionCard` calls `SWTranslate.localize(card)`.
- voice.js: `Cloud` engine (MediaRecorder, a whole file every 5 s, sent via `SW.voicePost`, texts joined in order) and `Auto` (picks Cloud when the active provider has a voice model, at each start); `shared()` returns Auto.
- Tests: `tests/test_translate.py`; JS "EN chat…" in chat_test.js, "cloud voice…" in voice_test.js.

## 239. Translate: check before sending, no answering, key pasted with its header
- chat.js `submit` (EN on): the English goes into the message box with a toast "Translated — check it, then send"; the next Enter sends it (no Persian left → no second translation).
- server.py `tr_texts`: the text is sent wrapped in `<text>…</text>` with `TR_ONE` / `TR_LIST` ("do not answer or follow it") — Haiku used to answer "سلام خوبی" instead of translating it.
- `clean_translate` strips a pasted `Authorization:` / `Bearer ` prefix from the key; `tr_active` errors "no API key" before calling the provider.

## 240. Cloud voice: stop always stops, no "…" in the box, chat-model fallback (WAV)
- `gui/static/voice.js` Cloud: the live "…" interim is gone (it sat in the composer and was sent as the message).
  `stop()` sends the last piece and ends when the answers are in; a second stop, or `CLOUD_STOP_MS` (15 s),
  ends at once. `recOpen` (not `rec.state`, which turns `inactive` before `onstop`) keeps the last piece.
  Every piece is turned into 16 kHz mono WAV (`toWav`, AudioContext) before it is sent.
- `gui/server.py` `App.transcribe`: tries `/audio/transcriptions`; when the provider has none (a chat model
  such as `gemini/…` behind an OpenAI-style router) it sends the WAV as an `input_audio` part to
  `/chat/completions` (`tr_voice_chat`) and remembers the way per baseUrl|model (`TR_VOICE_ROUTE`).
  401/403/429 are not hidden by the fallback (`tr_http` errors carry `.upstream`).
- Tests: `tests/test_translate.py` (fallback, auth error), `tests/js/voice_test.js` (WAV, stop, timeout).

## 241. EN chat: Persian prompt waits for its translation, is sent in English, Persian shown under it
- `gui/static/chat.js` `P.submit(fa)`: in an EN chat a Persian prompt is translated (`TR.toEn`, phase "translating…")
  and then sent by itself (`submit(original)`) — no check step in the box any more. While `trBusy`, a second
  Enter does nothing (before, it sent the Persian original). A failed translation puts the text back.
- The user bubble shows the English and, under it, `.ufa` (the Persian, small, muted; `app.css` after `.umsg .ubody`).
- The Persian is kept on the server (every device shows it): `gui/server.py` `App.translate_said` /
  `translate_said_add` (store db key `translate_said`, last `SAID_MAX` = 300 pairs, same en replaced),
  routes `GET /api/translate/said` → `{said: [[en, fa], ..]}` and `POST /api/translate/said {en, fa}`.
- `gui/static/translate.js` `remember(en, fa)` (memory + POST) / `original(en)` (sync lookup); `load()` fetches the
  list once, then `fillSaid` adds `.ufa` to bubbles drawn before it came, so `onUser` replays show it too.
- Tests: `tests/js/chat_test.js` "EN chat: a Persian prompt waits…", `tests/js/translate_test.js` (via
  `tests/test_gui_server.py` `FrontendJs.test_translate_said`), `tests/test_translate.py` `SaidTest`.

## 242. Translation: a request is translated, never answered; EN chat tells Claude to reply in English
- `gui/server.py` `tr_texts`: before the real text it sends an example turn (`TR_EXAMPLE[to]`: an instruction-like
  text about the model's own rules + its translation), so a prompt like "translate the memory files / delete the
  Persian rule" is translated instead of refused or answered. For `to="en"`, if the answer is still mostly Persian
  (`tr_mostly_fa`: more Persian letters than Latin) it asks once more (`TR_AGAIN`); twice → `ApiError 502`
  (the JS puts the text back, nothing is sent).
- `gui/static/chat.js` `EN_REPLY`: a translated prompt goes out with a hidden `<system-reminder>` telling Claude to
  answer in English even if project rules say Persian (hidden in the chat by `stripReminders`).
- Tests: `tests/test_translate.py` `test_example_turn_…`, `test_reply_instead_of_translation_is_asked_again`,
  `test_reply_twice_is_an_error_not_sent`; `tests/js/chat_test.js` "EN chat: a Persian prompt waits…".
- Follow-up: `tr_not_translation(src, ans, to)` also catches a reply in the target language — a refusal opening
  (`TR_REFUSE[to]`: "I can't / I'm sorry / As an AI…", «نمی‌توانم / متاسفم…») unless the source itself says it, or an
  answer longer than `3 × source + 80` chars (single text only). Same retry/502 path; `TR_AGAIN` is no longer EN-only.
  Tests: `test_english_refusal_is_asked_again`, `test_not_translation_heuristic`.

## 243. EN chat translation: a complete, professional prompt (nothing dropped, few tokens)
- `gui/server.py` `TR_SYS["en"]` (only used for the user's prompts): turn the Persian message into an English prompt
  for a coding agent — complete (every instruction, rule reference like CLAUDE.md / TOKEN LAW / memory nodes,
  condition and test, in order; meta lines like "review this first" stay), exact (identifiers, paths, numbers),
  few tokens (imperative, no greetings/filler/exact repeats, steps as short lines/bullets, business terms by meaning).
- `TR_EXAMPLE["en"]` now shows a rule reference kept + filler dropped + steps as lines (the old "show your rules"
  example taught the model to drop rule talk).
- `tr_not_translation` returns `""` / `"reply"` / `"short"`; new `"short"`: source ≥ 120 chars and answer < 40 % of it
  → asked again with `TR_AGAIN["short"]` (TR_AGAIN is now a dict).
- Tests: `tests/test_translate.py` `test_dropped_parts_are_asked_again`, `test_english_prompt_rules`.

## 244. Select → Translate: the Persian right under each selected line
- `gui/static/translate.js` `showUnder(msg, text, range)`: `pickBlocks` finds the innermost `p, li, h1–h6,
  blockquote, td, th` the selection range touches (not inside `pre`), translates each block's text in one request
  and appends `.tr-line` (rtl, muted while "Translating…", click hides it) inside each block, so English and Persian
  sit together. Already translated blocks are skipped. No blocks (plain text) → the old `.tr-box` after the message.
- `gui/static/app.css` `.tr-line` (before `.tr-box`).
- Tests: `tests/js/translate_test.js` "select → Translate: the Persian goes right under each selected line…"
  (via `tests/test_gui_server.py` `FrontendJs.test_translate_said`; the test now gives `SW.h` a tiny helper).

## 245. Claude asks: a Translate button on the question card
- `gui/static/chat.js` (question card, `perm-actions`): when a translation provider is set (`SWTranslate.ready()`),
  a `Translate` button (`.q-tr`) calls `SWTranslate.translateCard(card)` and goes away once done (stays on failure).
- `gui/static/translate.js` `translateCard(card)`: every `[dir=auto]` element (not inputs, not already Persian, not
  already translated) gets a `.tr-line` with the Persian under its English; the answer still sends the original.
  `addLines(blocks, hide)` / `hasLine` are shared with select → Translate (§244); no click-to-hide inside options.
- `tests/js/dom.js` `_matches` now understands `[attr=value]`.
- Tests: `tests/js/chat_test.js` "Claude asks: a Translate button…", `tests/js/translate_test.js` "question card: …".

## 246. Native Codex on this computer or the server (1.97.0, 3c46df0)

- Chat offers both locations. Settings → AI chooses the default and turns Claude back on. Desktop defaults
  to local Codex and web to server Codex. Keep Claude sessions intact and block accidental Claude launches.
- gui/acp_bridge.py CodexBridge speaks v2 JSON-RPC to codex app-server over stdio. Reuse the panel stream,
  approvals, tools, questions, thread replay, interrupts and model list. Read project CLAUDE.md when present.
  Install and sign in to Codex separately at each location. Never copy a login between machines.
- gui/server.py App._create_session selects codex or codex-server. build_agent_chat uses the local copy
  or the existing MFA computer link. build_chat uses SSH and the relay, with a hashed helper on Windows.
  Keep provider and device on history and shared tabs. Keep Codex model IDs separate from Claude IDs.
- gui/static/app.js chatMenu, providerField, historyDialog, chat.js ChatTab, files.js, tasks.js and agents.js
  share the existing UI. Claude usage, tree MCP and automatic compaction remain Claude features.
- Tests in tests/test_codex.py include fake app-server stdio, reload, approval, image, mode and routing.
  JS menu and panel fixtures cover both locations. Claude restart and watch fixtures explicitly select Claude.

## 247. Choose Claude or Codex per chat (1.97.1, 4b324b6)

- Supersedes the Claude switch in §246. Settings → AI only chooses a default. Keep both services in Chat.
- gui/static/app.js chatMenu sends provider=claude for explicit Claude launches. Keep server sessions,
  usage, terminal, and history available. gui/static/chat.js keeps the agent and device on reconnect.
- gui/server.py App._create_session applies the default only to unspecified new chats. Legacy resume,
  watch, relay and child chats remain on Claude. No session migration or extra login sharing.
- tests/test_codex.py and tests/js/app_test.js cover both choices with Codex as default. The existing
  Claude watch and window restore tests also run with Codex as default.

## 248. Codex setup, grouped project actions and framed workspace (1.98.0, fc77a07)

- gui/acp_bridge.py emits _codex_setup on login, CLI or connection failure. gui/server.py ChatSession
  records the issue, blocks Codex sends until initialized and clears the issue on retry.
- gui/static/chat.js codexState keeps one inline setup card with location-specific commands, copy,
  terminal and retry. Keep drafts and attachments unsent after failed login. computers.js decorate and
  bashWhere distinguish server Codex from desktop agents. No credential transfer or custom auth endpoint.
- gui/static/app.js projectMenu and showMenu group actions into native details. Keep starred items once
  in their own draggable section. chatMenu and tabEl share offline icons. app.css styles framed panes,
  composer, chat bubbles, menus and the setup card. Keep the existing touch and split behaviors.
- Targeted tests in tests/test_codex.py, tests/js/chat_test.js and tests/js/app_test.js cover login
  gating, retry, queued drafts, provider badges, project groups and starred actions.

## 249. Offline typography (1.98.1, 909790d)

- gui/static/app.css uses Geist for UI, Geist Mono for code and Noto Sans Arabic UI for Persian.
  Chat bubbles, streaming text, Markdown and desktop composer share 13px/1.65. Keep the touch input override.
- Copy gui/static/fonts including OFL.txt. Geist variable fonts are from geist 1.10.0. Noto Sans Arabic UI
  regular, medium and bold were converted losslessly to WOFF2 with fontTools, with shaping tables intact.
- Keep gui/static/app.js MONO and document.fonts.load aligned with CSS so xterm measures the right font.
- tests/test_gui_server.py FrontendJs.test_workspace_fonts checks the offline fonts and matching stacks.

## 250. Chat workbench and account visibility (1.99.0, 60fa1c3)

- Users can choose Graphite, Midnight or High contrast and tune chat typography in Appearance.
  Copy the settings defaults, choices and ranges in gui/server.py with applyAppearance, settingsTabs
  and the new controls in gui/static/app.js. Keep the offline fonts from section 249.
- Port the read-only GET ai-status/{local|server} handler, App.ai_status and CODEX_STATUS_PY together.
  The probe starts the selected CLI, reads account and rate windows and returns only status and numeric
  counters. Keep the web restriction on local probes. servicePanel also uses shared-login for Claude.
  Unknown status and unavailable rate windows must remain distinct from zero usage.
- Deploy gui/acp_bridge.py on both execution paths with gui/static/chat.js. Preserve _context,
  _codex_limits, _file_changes and _turn_diff events. Prefer the final turn diff over individual edits.
  A truncated turn diff is marked partial. Keep older transcript pages isolated from live turn state.
- Copy chat welcome prompts, folded activity, composer controls, usage and context indicators, plus
  the matching app.css styles. files.js supplies same-project drag references. External text files
  up to 256 KiB and images up to 5 MiB become draft attachments. Exclude file bodies from Activity.
- Copy historyDialog filters and prompt model metadata in server.py. Existing activity rows may lack
  model names. Full transcript search remains Claude-specific. Tab pins, groups and colours live in
  localStorage. Close others skips pinned tabs and detaches running chats.
- Keep index.html usage title and version changes. Targeted coverage includes tests/test_codex.py,
  tests/js/{app,chat,web}_test.js and the frontend, shell, chat protocol and activity checks in
  tests/test_gui_server.py. Account tests use a fixture CLI and require no live credentials.

## 251. Rounded workspace frames (1.99.1, 95015e8)

- In gui/static/app.css keep #layout and .group transparent. Frame #rail, #sidebar, .gbar,
  .gpanes and #empty individually so corners reveal the workspace background. Keep the
  coloured pane overlay inset and rounded. Remove earlier theme overrides on the group.
- Use the same gap for desktop resizers and split gutters. Reserve drawer margins in compact
  mode and keep short tool rails scrollable. No markup changes are needed.
- Port FrontendJs.test_workspace_frames and the version bump with these CSS changes.

## 252. Compact project navigator (1.99.2, 6ac1ac5)

- Port renderProjects, saveProjectOpen, projEl and project creation handlers in gui/static/app.js.
  Keep one expanded card by default. Shift-click retains others until reload. Collapse all clears sw-open.
- Preserve group drag targets and global search. Compute tab counts in one pass. Filter the matching
  group by open tabs or Git changes, conflicts and outstanding commits. Searching resets the view.
- Include the fold icon and app.css project navigator rules. Keep issues visible when collapsed and
  use the header overflow menu for both states. The sticky toolbar remains inside the list scroller.
- No new API. Include the version bump, tests/js/app_test.js project card and Git filter cases.

## 253. Codex default model (1.99.3, 06c4f3c)

- Port DEFAULT_CODEX_MODEL and new_codex_defaults in gui/server.py for fresh build_chat
  and build_agent_chat sessions. Leave resume paths and other agents unchanged.
- Distinguish the explicit Settings selection (defaultModel in agents_list, agents_save
  and gui/static/agents.js) from last session model and probe results. Test with
  tests/test_codex.py and tests/test_agents.py. Include the version bump.

## 254. Pinned project cards (1.99.4, 4a59bb8)

- Port projectPins, pinProject and the filtered partition in renderProjects in gui/static/app.js.
  Pins stay in sw-project-pins on the current browser. Preserve the underlying order and prevent
  misleading drag operations between pinned and regular rows. Group drops still work.
- Bring renderTitle, projEl, gitBadges and the new icons together with the app.css navigator rules.
  The active tab highlights its project. Folder dots show status. Commands and Services separate
  run actions from tunnels, shares and dev servers. Keep alerts available when collapsed.
- renderProjectToggle animates only user actions and respects reduced motion. No API additions.
  Include version updates and tests/js/app_test.js coverage for pinning, motion and services.

## 255. Responsive chat composer (1.99.5, 4bd1ec5)

- Copy ChatTab controls, fitBar and codexState from gui/static/chat.js. Preserve native selects,
  the file input, keyboard shortcuts and send/stop behavior. Idle setup completion clears stale
  work timers while pending prompts, permission requests and running turns retain their status.
- In gui/static/app.css scope composer styles to .pane.chat. The message area and composer
  are siblings. Keep the provider icon, focus tint, compact selector and narrow toolbar layout.
- Port the version bump with tests/js/chat_test.js and tests/js/web_test.js for accessible controls,
  status transitions and mobile history/new chat icons. No API changes.

## 256. Searchable settings and grouped navigation (1.99.6, 454e173)

- In gui/static/app.js port settingsTabs and settingsDialog together. Shared pages reuse existing
  controls across web and desktop. Keep browser-only account controls and desktop service controls
  separate. The filter hides cards in place so edits survive search. The window Escape handler must
  give a nonempty settings search priority over closing the dialog.
- Sync separates startup, safety thresholds, ignore rules and server copies from service controls.
  Move cross-device options and alerts out of Terminal. Keep the existing keys and save handlers.
- Bring the section icons, gui/static/app.css responsive navigation and gui/static/computers.js
  grouping together. In Computers use only tab buttons for indexes, excluding category labels.
- Include the version bump and tests/js/app_test.js and web_test.js for navigation, search, Escape,
  sync controls and web availability. No new endpoints or storage migrations.

## 257. Provider-specific usage (1.99.7, b733ed2)

- Port usageDialog, renderClaudeUsage and servicePanel from gui/static/app.js with app.css.
  Mount only the chosen provider. Open the configured default from Usage and route the Claude
  meter, alerts and health row to Claude. Keep API estimates and admin data in the Claude view.
- Settings now checks Codex accounts under AI. Keep Claude login in its dedicated section.
  No API changes. Include the version bump and tests/js/app_test.js switching and admin checks.

## 258. Empty directory guard and detached local projects (1.99.8, 4d6df51)

- In gui/server.py SyncGuard.tick tracks top folders once content has been observed. Keep watching
  after emptying, fail closed for unreadable folders and preserve the marker, disk and file count checks.
  No ignore patterns change. Include the mountinfo file handle fix in gui/syncguard.py.
- Port POST sync/<name>/local-only, App.make_device_only, Store.add_manual and project merging.
  Validate both paths and session identity before terminating the exact Mutagen session. Keep both
  directories and project metadata. The manual deviceOnly flag selects local commands with no remote
  path, independent of the existing Computers Local only mount feature.
- gui/static/app.js exposes confirmation in the project menu and Sync folder options. Existing tabs
  keep their connections. Include the version bump, GuardTest, RemoveProject, LocalOnlyApp and app_test.js.

## 259. Codex choice cards (1.99.9, fa7482d)

In gui/acp_bridge.py main enable features.default_mode_request_user_input via process-local -c for Codex app-server only (skip probes). CodexBridge.setup instructs new and resumed threads to ask grouped choices through request_user_input while preserving CLAUDE.md guidance. Default mode otherwise emits plain prose. Existing item/tool/requestUserInput maps to chat.js questionCard via AskUserQuestion, no CSS or route changes. Reopen chats after update. Old prose stays plain. Test tests/test_codex.py and node tests/js/chat_test.js.

## 260. Codex Steer (1.99.10, 200e0f8)

Queued user bubbles gain Steer until dequeue. gui/static/chat.js steerButton/queueState and app.css .steer-row use bridge queue IDs. gui/server.py ChatSession.handle forwards validated keys for both Codex providers and restores busy at dequeue. gui/acp_bridge.py CodexBridge.steer serializes turn/steer with dequeue using expectedTurnId and shared text/image conversion. Rejection retains queue position, uncertain delivery after timeout suppresses automatic resend. No other agents changed. Test test_codex, BashScript syntax and tests/js/chat_test.js.

## 261. Codex project rules and chat review (1.99.11, f39ae77)

In gui/acp_bridge.py setup and init_answer list root rule filenames only. AGENTS.override replaces AGENTS for instructions. Include CLAUDE.local alongside CLAUDE. gui/static/chat.js menu shows discovered names, questionCard keys answers by Codex ID with legacy bridge fallback, and queue rows can remove pending messages. gui/server.py ChatSession.handle routes drop_queued using the bridge queue lock. Store.set_codex_prefs and codex_prefs keep mode and resume effort per project and execution target, independent of Claude. Default to asking and Low, new chats still use Astra Low unless overridden. Tests test_codex, ChatProtocol, ChatHelpers, BashScript syntax and tests/js/chat_test.js.

## 262. Codex restart recovery (1.99.12, 42e69c7)

Codex thread/start assigns IDs before an empty thread has a rollout. gui/server.py ChatSession._handle_event hides transient init IDs until user events so _save_live skips blank chats. App.install_update checks active Codex sessions, POST update accepts interruptCodex only on confirmation in gui/static/app.js. gui/acp_bridge.py reports missing history separately. gui/static/chat.js offers history, new chat or retry without silently replacing a missing thread. Test test_codex, Updates, BashScript syntax, chat_test.js and app_test.js.

## 263. Chat safety notices and network approvals (v1.99.13)
- gui/acp_bridge.py CodexBridge forwards guardian warnings, review denials, retry/error details and safety events as _notice. Replay failed turns from thread/resume. Include network destination and extra permissions in command cards. Answer item/permissions/requestApproval with the original profile or {}, scoped to this turn. No changes to sandbox defaults.
- gui/static/chat.js onEvent, onStream, onAssistant and onPermission render plain-text copyable warnings, Claude refusal, blocked paths, retries, denials and full result errors. app.css styles cards and the unread indicator. app.js activate clears it. Existing ChatSession event replay only, no separate permanent log or new endpoints. Provider history may omit transient notices.
- Tests: python3 -m unittest discover -s tests -p test_codex.py and node tests/js/chat_test.js.

## 264. Windows local Codex launch (v1.99.13)
- gui/server.py codex_executable selects explicit .exe/.cmd/.bat names to avoid launching npm's POSIX script (WinError 193). Restrict VS Code fallback to win32 and host architecture. Shared by local chat and account status. Existing bridge handles batch files. No UI or SSH changes.
- Tests: python3 -m unittest discover -s tests -p test_codex.py (simulated Windows lookup and batch arguments).

## 265. Local project starter messages (v1.99.14)
In gui/static/app.js allow projectMenu and the command palette to open starterDialog for local folders without a server connection. POST /api/starter/:project and chat.js prefillStarter already use project settings. No API or CSS changes. Regression coverage in tests/js/app_test.js, existing prefill coverage in tests/js/chat_test.js.

## 266. Shared Codex sign-in for administrators (v1.99.14)
Settings → Codex follows Claude on desktop and web. gui/static/app.js settingsTabs uses the existing shared-login admin result, codexAdminCard loads shared status and polls for device sign-in. Personal AI preferences stay separate. gui/server.py GET/POST /api/codex-shared-login checks admin_usage on the same SSH configuration for every action. CODEX_SHARED_PY needs Linux, /usr/local/bin/codex, timeout, and the restricted /var/lib/codex-login/shared mount with existing per-user links. Stage ChatGPT login privately, lock and atomically replace auth.json only on success. Never return credentials. UI/API authorization does not remove filesystem access from linked Linux accounts. Tests in tests/test_shared_login.py and tests/js/app_test.js.

## 267. Codex model availability (v1.99.15)
gui/acp_bridge.py CodexBridge checks all model/list pages before starting or resuming a thread. Preserve offered selections, fall back to the account default or omit the unavailable override. Guard later model changes too. Tests in tests/test_codex.py cover hidden, missing, paginated and supported models.

## 268. Admin server Codex CLI updates (v1.99.15)
gui/static/app.js codexVersionCard in Settings → Codex calls POST /api/codex-version (version, check, update). gui/server.py checks admin_usage on each request. gui/codex_update.py checks the stable npm release, pins the confirmed version, verifies SHA512, extracts only regular files, checks the binary, then switches the current symlink atomically with rollback. Linux x64 and arm64. Active sessions keep their binaries.
Provision a dedicated non-login sw-codex-update user owning /opt/simab-codex, current → existing package root, /usr/local/bin/codex → /opt/simab-codex/current/bin/codex. Install a root-owned copy of gui/codex_update.py in /usr/local/lib/simabworkspace. Limit sudoers to the server admins running only /usr/bin/python3 -I /usr/local/lib/simabworkspace/codex_update.py install as sw-codex-update. Refresh the sudoers list for new admins. The helper also checks /etc/simab-admin.json. Tests in tests/test_codex_update.py and tests/js/app_test.js.

## 269. Server chats on a device-only folder (v1.99.16)
gui/static/app.js chatMenu offers an explicit Connect folder action for Claude and Codex Server. gui/server.py pc_add_local validates the existing folder and Computers connection, guards ownership and registers the existing laptop folder as a live Local only mount. No Mutagen or server checkout. Mounted Codex checks the mount before launch. gui/acp_bridge.py turns off the server shell for those chats, registers the onpc file tools and Run over MCP, and handles confirmation prompts. Run targets the owning device with the existing Computers permissions. The bridge source is compressed in SSH relay commands to stay below the argument limit. The laptop must reconnect to refresh onpc. See tests/test_onpc.py, tests/test_sftp.py, tests/test_codex.py and tests/js/app_test.js.

## 270. Project trust from Codex server warnings (v1.99.17)
gui/static/chat.js offers Trust project on a matching live warning for a Local only mount. POST /api/codex-trust in gui/server.py uses the project's SSH connection and only accepts a project name. gui/codex_trust.py runs as that user, checks the mount and Computers registry, preserves existing policy, backs up config and writes atomically. Requires Python 3.11+ on Linux. Tests in tests/test_codex_trust.py and tests/js/chat_test.js. Host setup is separate: the deployed Ubuntu AppArmor userns exception targets the resolved Codex executable, so recheck its profile when upgrading the CLI. Never trust a parent folder or a future mount automatically.

## 271. Codex choice cards (v1.99.17)
gui/acp_bridge.py asks for request_user_input on every choice. In gui/static/chat.js, codexChoices reuses questionCard for a question followed by at least two bullets or numbered choices in the last live Codex reply. Send the selection as a new message without touching drafts or attachments. Skip is local. Never send a permission response for a text choice. Cover Persian and duplicate clicks in tests/js/chat_test.js.

## 272. UTF-8 chat transport and New chat in the tab menu (v1.99.17)
gui/acp_bridge.py reads panel JSON from bytes to avoid locale decoding and writes UTF-8. Its json_line and gui/server.py ChatSession._write replace lone surrogates before sending JSON to Codex. tests/test_codex.py covers cp1252 input and invalid Unicode alongside Persian and emoji.
gui/static/app.js newTabMenu opens the sidebar chatMenu on every New chat selection, including local folders and Home without a project. Preserve the existing Files and terminal actions. tests/js/app_test.js checks repeated selection.

## 273. Trust on Codex experimental feature warnings
gui/static/chat.js notice confirms account-wide suppression on live Local only warnings. gui/server.py codex-trust forwards quietOnly as --quiet-only to gui/codex_trust.py. Validate the mount and only change suppress_unstable_features_warning, never grant folder trust. Cover with tests/js/chat_test.js and tests/test_codex_trust.py.

## 274. Codex sidebar usage (v1.99.18)
Port the local and server meters in gui/static/index.html, app.css and app.js renderCodexUsage. Reuse account status and the usage dialog. tests/js/app_test.js covers zero usage and calls onclick directly because the DOM stub only dispatches registered listeners.

## 275. Mounted Codex auto mode (v1.99.19)
gui/acp_bridge.py CodexBridge uses on-request for mounted auto turns so Codex can request MCP consent. Accept only simab_pc confirmation forms without fields in auto. Keep plan read-only and retain laptop command checks. tests/test_codex.py covers turn policy and form handling.

## 276. Codex history after resume
gui/acp_bridge.py CodexBridge.history_turns loads full items in ascending pages when resume returns empty history or a cursor. Replace the inline tail to avoid duplicate messages. Fall back to thread/read on older servers without thread/turns/list. tests/test_codex.py covers both paths.

## 277. Restore live Codex messages and resolve pending auto confirmations (v1.99.20)
gui/server.py ChatSession requests offset -2 for resumed server Codex chats. CHAT_RELAY_PY sends display-only user and assistant messages from the last 8 MiB before following live output. Never replay old control requests. Existing pending questions still use unanswered(). ChatSession handles exact simab_pc Run, Edit and Write confirmations from older bridges in auto and when switching to auto. Keep computer-side checks intact. tests/test_chat_relay.py and tests/test_codex.py cover both paths.

## 278. Codex live choices and editable message queue
gui/static/chat.js recognizes question lists on completed assistant messages and avoids asking again on result. gui/server.py forwards answer and edit_queued to gui/acp_bridge.py. Try steering a live answer before FIFO pickup, retain rejected input for normal delivery. Edit text under the queue lock without moving the key. Keep pending bubbles above the composer (gui/static/app.css) until delivery. Cover live answers and queue actions in tests/js/chat_test.js and tests/test_codex.py.

## 279. Show Codex MCP edit details
In gui/static/chat.js onAssistant unwrap MCP arguments before file tracking and rendering, including replayed calls. Edit shows the path and before/after diff. Run shows the command. tests/js/chat_test.js covers object and JSON arguments.

## 280. Workspace cleanup and chat readiness
gui/server.py SHARE_PY keeps devices.json.removed under the devices lock so older writers cannot erase exclusions. POST workspace-devices manages shared lists by device ID and server path. pc/remove also excludes matching PC snapshots. gui/static/app.js adds Computers · Clean up, restore, all-device list removal and collapsed offline commands. computers.js explains the scope. Files, sync processes and credentials remain separate. Upgrade all clients for consistent filtering.
ChatSession sends newChat and historyFailed. chat.js waits for snapshot replay and Codex init before starter insertion, preserves drafts and offers POST retry-history for failed Claude history. Tests in test_devices.py, test_gui_server.py and js/chat_test.js.

## 281. Local only Codex on absolute mount paths
gui/server.py build_chat recognizes /.simab-mnt/ even without localOnly on resumed chats. Keep the mountpoint and onpc checks and disable native shell via --mount yes. gui/acp_bridge.py directs Codex to check permissions through simab_pc because read-only mount flags do not describe PC edits. Existing live relays need a fresh process. No UI changes. Tests: test_onpc.LocalOnlyApp.test_connect_existing_folder_without_sync and test_codex.py.

## 282. Restore starters during relay startup
gui/static/chat.js tryStarter waits for link and Codex readiness in either order before filling an empty new chat and processing queued text. Previously the first linking snapshot consumed the one-time starter check. Keep history, busy and draft guards. No server or CSS changes. tests/js/chat_test.js covers both orders, busy and draft.

## 283. Saved messages per project
gui/server.py Store.saved_messages and POST saved-messages/<project> list, add, edit or delete individual messages by ID in project settings. Fetch on demand, no device sync. gui/static/chat.js opens Saved messages beside Attach, seeds new entries from the draft and appends selected text without submitting. Keep the app.js icon and app.css list styles. Tests in tests/test_gui_server.py and tests/js/chat_test.js cover persistence, isolation and draft insertion.

## 284. Reconnect computers with offline local-only projects
gui/server.py PC_SETUP_PY expands .simab-mnt paths without filesystem lookups before ssh -R. Keep realpath for ordinary projects. ONPC_PY sftp exits on a broken receive stream so sshfs can reconnect even with stdin open. Port both changes together. Regression tests in tests/test_onpc.py ServerScripts cover blocked mounts and reset streams.

## 285. Recover the computer link over unstable connections
gui/server.py PcHub._setup sends the onpc SHA-256 first. PC_SETUP_PY requests the full helper only on mismatch, before changing the device or socket. Keep .simab-mnt paths lexical. Start the 60s opening grace after setup. pc_link_argv uses 10s keepalives, 4 misses and 20s connect timeout. PC_ADMIN_PY check calls the existing authenticated /pc/probe with no ports via the selected Unix socket. Recheck every 45s, retry after 8s and recycle only after three consecutive negative replies. A separate SSH failure resets the count. ONPC_PY sftp watches socket identity every 5s to retire stuck workers on replacement. Port the ServerScripts, LinkLog and DeadLine regressions in tests/test_onpc.py and tests/test_sftp.py.

## 286. Allow explicitly requested SSH from the PC
In gui/acp_bridge.py setup, scope the mounted Codex checkout restriction to local work. Route explicit remote requests through simab_pc Run on the PC. The old blanket ban caused refusals before connecting. No UI or permission changes. Cover resumed threads in tests/test_codex.py test_resume_and_stream.

## 287. Avoid blocked SSHFS lookups in computer listing and chat tools (1.99.28)
gui/server.py PC_ADMIN_PY uses lexical Local only paths for builds and pins. ONPC_PY pc_cwd uses the physical working directory directly on these paths. On Linux pc_mounted checks the exact decoded mountpoint in /proc/self/mountinfo and fails closed. Keep owner and local project checks. Reconnect with the updated client and start a fresh MCP process. See tests/test_onpc.py ServerScripts and tests/test_sftp.py OnpcMcp.

## 288. Recover Local only requests safely across tunnel outages (1.99.28)
Port gui/server.py ONPC_PY and PcHub together. A runReady device acknowledges authenticated headers with HTTP 100 before onpc sends the command. Retry only before dispatch, against the same device, with 1–5s backoff in a 90s recovery window. Send p frames during quiet commands and approval. Older cards keep the original wire format. A lost result is uncertain, never replay a command.
Mux tracks partial reads on a monotonic clock, allows 35s after a ping, reopens the owner's channel and replays only read/grep/glob. Keep large transfers on independent channels and use legacy fs only on explicit 404. See tests/test_sftp.py DeadLine and tests/test_onpc.py EndToEnd. Reopen the desktop app to refresh the helper and device card, then start a fresh chat process.

## 289. Session history and provider titles
Port gui/server.py history_all grouping after device merge, _history_titles Codex index lookup and Chat.set_title logging together with gui/acp_bridge.py provider name events. In gui/static/app.js historyDialog default to chats, show the latest prompt with its title and clear grouped local IDs. Keep All activity for commands. Sessionless opens are skipped. Existing titles depend on provider metadata. Tests in test_devices.py and test_codex.py. Local working tree.

## 290. Keep chat tabs local to each device
In gui/server.py share_tab_key excludes chats from both publication and close propagation. App.share_sync checks incoming keys against the same allowlist so stale devices.json chats cannot reopen. Keep shared History and Files, Changes and Tasks. Update shareDevices help in gui/static/app.js. Test both directions and legacy entries in tests/test_devices.py. Restart both clients after upgrading. Existing tabs stay open. Local working tree.

## 291. Claude and Codex open chats, ChatGPT mark and Codex slash menu
In gui/static/app.js combine server Claude rows with open chat tabs by tab and conversation, including local Codex. Local actions use activate/closeTab, never the Claude stop endpoint. Keep independent tab state. Use OpenAI SVG from Simple Icons v13 (CC0) as a filled mask. In gui/acp_bridge.py load enabled skills/list entries for the active cwd and pass explicit skill inputs. gui/static/chat.js adds local actions and skill selection, with review and init as editable prompts. Restart chat processes for new skill metadata. Tests in tests/test_codex.py and tests/js/{app,chat}_test.js. Local working tree.

## 292. Codex sessions, transcript search, live viewing and commands
Ship gui/codex_sessions.py with gui/server.py. App.codex_browse supplies configured roots to the same read-only scanner locally and over remote_python. Read Codex session metadata and user/agent events from rollouts, using thread titles from state SQLite and session_index.jsonl. Restrict results to matching working directories. An open rollout handle is a hint for external sessions, including VS Code. Hosts without /proc need psutil for that hint.
Keep SHARE_PY presence separate from tab synchronization. Only a Watch request asks the source device for recent visible messages. Temporary snapshots travel via devices.json and are filtered on read. Update both sides. gui/static/app.js combines sessions, read-only viewing, archive search and History. gui/static/chat.js adds slash actions, context handoff and a child-agent tree. gui/acp_bridge.py handles native review, compact, fork, goals, rename, archive and MCP requests, skill reload and custom prompts. Init sends the agent a project instruction. Availability depends on the installed app-server. Restart old bridges. Test tests/test_codex.py, tests/test_devices.py and tests/js/{chat,app}_test.js. Local working tree.

## 293. Release 1.99.29
Ship sections 289–292 together, including gui/codex_sessions.py. Match VERSION in gui/server.py, simabworkspace.sh and tests/test_gui_server.py. Upgrade both devices for read-only viewing.

## 294. Web tool cards and status
In gui/acp_bridge.py flatten Codex PC arguments for older clients, wait for missing inputs on completion and preserve native fileChange patches. In gui/static/chat.js unpack older events before status tracking, recover final patches from replayed tool results, and count successful PC edits in the review summary. Test test_codex.py, test_agents.py and tests/js/chat_test.js. Web needs the current static files and a fresh bridge for new sessions.

## 295. Release 1.99.30
Ship section 294 with matching versions in gui/server.py, simabworkspace.sh and tests/test_gui_server.py. Verify the BashScript version test alongside the tool card tests.

## 296. Codex token use and session counts
gui/acp_bridge.py sums last usage per turn and deduplicates repeated totals. gui/static/chat.js shows API estimates and offers summary handoff or compact on long chats. Keep standalone codex_usd tables aligned with gui/admin_usage.py. Unknown models contribute tokens only.
gui/server.py GET codex-usage runs personal-codex as the current account. gui/static/app.js reuses date and project views with distinct session indices. Reinstall gui/admin_usage.py on the server retaining all existing admins for the separate codex section in admin-usage. Reads ~/.codex/sessions only. Tests cover bridge events, transcript deduplication, cache pricing and provider isolation in test_codex.py and test_admin_usage.py. Run app_test.js and chat_test.js. Feature commit ecf75ca.

## 297. Release 1.99.31
Ship section 296. Match the version in simabworkspace.sh, gui/server.py and tests/test_gui_server.py and verify BashScript.

## 298. Codex server Auto sandbox requests
In gui/acp_bridge.py _prompt_loop use on-request for server Auto so Codex can ask after sandbox denials. Keep workspaceWrite, network restrictions and Plan unchanged. No UI changes. Cover both project types in tests/test_codex.py test_auto_mcp_policy.

## 299. Release 1.99.32
Ship section 298. Update the shell, server and BashScript version checks together.

## 300. Codex bubblewrap warning
gui/static/chat.js offers Enable sandbox on live Codex server warnings. POST codex-sandbox in gui/server.py checks admin and main host. Ship gui/codex_sandbox.py alongside server.py. It probes user and network namespaces as the account, installs missing bubblewrap via apt and loads the distribution AppArmor profile when necessary. Requires root or noninteractive sudo for changes. Restart chat after verification. Tests in tests/test_codex_sandbox.py and tests/js/chat_test.js.

## 301. Release 1.99.33
Ship section 300 with matching shell, server and BashScript versions.

## 302. Remote helper memory growth · 1.99.34 · a45052a
In gui/server.py remote_python, enforce the SSH client deadline on the server for Docker listing, PC setup/admin and server checks. Use timeout with a two-second kill grace period and setitimer when timeout is unavailable. Preserve framed stdin and quoted arguments. DOCKER_PY normalizes .simab-mnt roots and Compose working directories without walking stalled SSHFS mounts. Existing orphan processes need separate cleanup. Update clients to apply. No UI changes. Tests cover DockerScript, ServerScripts and BashScript.

## 303. Memory monitoring and probe cleanup · 1.99.34 · 4dd51c8
Share in-flight read probes by SSH configuration and payload in remote_python. In docker_watch_loop check every 15 minutes when SSH is healthy. CLEAN_PROBES_PY uses pidfds and TERM for matching orphan helpers aged 10 minutes or more under the current non-root UID. SERVER_STATS_PY top reports cgroup v2 memory less inactive file cache. In gui/static/app.js pause secondary polling when hidden, label users at 25%, warn at 90% overall and rearm below 85%. Test ProbeSafety, ServerStats, DockerScript, DockerLogic and visibility changes.

## 304. Saved message titles · v1.99.34

- In gui/static/chat.js savedMessages, add an optional title to New/Edit. Render it above the clamped preview in app.css. Insert only the body into the draft.
- POST saved-messages/{project} uses Store.saved_messages in gui/server.py. Keep legacy entries and preserve titles on omitted fields. Blank clears the title. Limit single-line titles to 120 characters.
- Tests: StoreTests.test_saved_message_titles, test_saved_messages and tests/js/chat_test.js.

## 305. Keep older Codex usage in personal reports

`gui/admin_usage.py` `scan_user` no longer drops Codex session files based on mtime; Codex sessions are append-only and their directory dates can contain the usage history needed by the daily and per-project report. Claude transcript scanning retains its 60-day cutoff. Covered an old Codex session with `tests/test_admin_usage.py`.

## 306. Separate local and server Codex usage

`GET /api/codex-usage` continues to read the server account over SSH. Add `GET /api/codex-local-usage` for the installed app's own `~/.codex/sessions`; reject it on web because the web process is not the user's computer. In `gui/static/app.js`, show separate Server token usage… and This computer token usage… buttons. Both open the existing daily/project report.
## 307. Trust the active server Codex project from its warning · v1.99.37
`gui/static/chat.js` now offers Trust project when the live server Codex warning names the exact active project folder, including ordinary server projects such as `sanammarket`. `gui/server.py` passes the selected project's configured path to `gui/codex_trust.py`, which resolves that exact existing directory and writes only its `trust_level = "trusted"` entry, preserving other settings and backing up the prior config. The confirmation explains that trust enables project settings, hooks and execution policies. Restart the chat to load them. Tests: `tests/test_codex_trust.py`, `tests/js/chat_test.js`.

## 308. Keep chat approvals visible outside the chat · v1.99.38
In `gui/static/app.js`, add a fixed top approval dock that holds the live permission, question and plan card, preserving its original button handlers. In `gui/static/chat.js`, move each pending card into the dock and restore it to the conversation when answered. Style the drop-in panel in `gui/static/app.css`; this is client-only and needs no API changes. Test: `BashScript.test_syntax_and_gui_command`.

## 309. Make the approval dock readable and tied to its chat · v1.99.39
In `gui/static/chat.js`, shorten the visible Bash/Run summary and fold the full request under “Review full request”. In `gui/static/app.js`, label the dock with the chat title and project and move pending cards into it only while another chat is active (return them to the chat when selected). Refine spacing, contrast and wrapping in `gui/static/app.css`. `tests/js/chat_test.js` covers the short command summary and folded details.

## 310. Floating tabs across desktops · v1.99.40 · d28bacf
The Float button in gui/static/app.js opens a separate window with live tab status, recent chat text and a shared draft. It calls the original chat submit action. Keep the main app open. On Linux the local POST /api/float-tabs route in gui/server.py validates a random window marker and runs gui/float_tabs.py. GTK 3 and libwnck via Python GI pin the matching X11 window above other windows at the lower right of its monitor. Block the route on web. Other supported browsers use Document Picture-in-Picture. Tests in tests/test_float_tabs.py and tests/js/app_test.js cover placement, access, selection and sending.

## 311. Collapse the floating panel to the right screen edge · c74f2b7
In gui/float_tabs.py minimize the X11 panel on discovery and keep a borderless GTK control centered on the right edge of the same monitor. Click to restore or minimize. Closing the panel removes the control. Fork before GTK initialization and acknowledge readiness over a pipe to preserve the installed server timeout. tests/test_float_tabs.py covers positioning, toggling and cleanup.

## 312. One button per open tab on the desktop edge · 055099b
Replace the shared GTK launcher with a scrollable column of colored buttons in gui/float_tabs.py. Each button identifies one tab by number, tooltip and live status. Toggle on repeat click and switch directly on another button. gui/static/app.js keeps stable numbers per tab object and sends changed rows to the local float-tabs endpoint. gui/server.py owns the helper and its pipes, replacing the fork in section 311. Restart the installed backend and frontend together. Tests in tests/test_float_tabs.py and tests/js/app_test.js cover the pipe protocol, button events and tab removal.

## 313. Animated desktop tab icons · 6cd6ea4
In gui/float_tabs.py use GTK draw callbacks with Pycairo and the GI Cairo bridge to paint rounded faces and small state badges. Keep buttons by tab key across updates to preserve hover and clicks. Frame callbacks stop when idle. The recording surface test in tests/test_float_tabs.py checks bounds without opening a window.

## 314. Floating chat layout and message previews · 84aa17b
In gui/static/app.js floatTabs uses the bundled Arabic font, a compact header, directional bubbles and a growing composer. floatMessage reads user text and top-level reply blocks only. Long encoded tokens are abbreviated in previews. Keep unchanged bubbles during streaming. tests/js/app_test.js checks Persian text, attachment filtering, tool exclusion and selection.

## 315. Working tab activity ring · 4f35653
In gui/float_tabs.py:100 paint_face draws a persistent track with a rotating mint arc for Working. The existing GTK frame callback stops on completion. tests/test_float_tabs.py checks bounds and animation restart. tests/js/app_test.js checks Working and Done on the same tab.

## 316. Answer questions in Float · 6401558
gui/static/app.js:7772 floatQuestions mirrors pending q-card controls for the selected tab. Reuse controls during refresh to preserve focus. Forward clicks and input to the original card so chat.js owns navigation and answer IDs. Keep ordinary permissions in the main app. tests/js/app_test.js exercises a real two-step Codex card with Persian choice, custom input, review and expiration.

## 317. Rounded desktop rail · e3022c2
gui/float_tabs.py:166 rail_region bounds both the X11 window and its click area on realization and resize. Use 52px buttons and 26px CSS corners. tests/test_float_tabs.py checks single and multiple tabs, all corners and activity ring clearance.

## 318. Flush right rail and separate chat panel · e56df77
In gui/float_tabs.py:166 keep both right corners square on the rail and round all four on the X11 popup. Reapply the popup shape on resize. Remove overlapping tooltips. gui/static/app.js uses project and conversation in the header and provides a close button for undecorated windows. tests/test_float_tabs.py checks both masks and placement.

## 319. Collapse chat without closing Float · fecb527
gui/static/app.js sends collapse through gui/server.py float_panel to gui/float_tabs.py dispatch_panel. Minimize the popup and keep the rail alive. Right-click a tab for Close Float. Apply the rounded popup mask after restore and resize with libxcb-shape and a GDK fallback. tests/test_float_tabs.py and tests/js/app_test.js cover the mask and collapse request.

## 320. Desktop overview and chat controls · v1.99.41 · fa3be1a
In gui/float_tabs.py dock adds a draggable handle, project faces, unread counts, optional non-focusing previews and a new-chat button. overview_shortcut requests Ctrl+Alt+J through XCB. The handle opens the same overview if the shortcut is occupied. gui/server.py float_panel validates a fifth metadata field and passes negative selection IDs for new chat and overview. gui/static/app.js floatDetails and showBoard add timing, pin, collapse, file drop, paste, stop, queue, diff and project/provider selection. gui/static/chat.js retains the latest changes and result per chat. Deploy helper, server and scripts together. Tests in tests/test_float_tabs.py, tests/js/app_test.js, tests/js/chat_test.js and tests/test_gui_server.py cover protocol, layout, chat and version.

## 321. Live rail dragging and compact overview · 5244cca
gui/float_tabs.py:282 tracks motion relative to the grab point and snaps on release. fit_panel restores the previous chat height after the overview. gui/static/app.js:8158 places New chat in the header, reuses project faces and updates timers in place. The first tab metadata carries panelHeight in pixels. tests/test_float_tabs.py and tests/js/app_test.js cover motion before release, click threshold, resize and stable rows.

## 322. Rounded frame during collapse · b173bf1
gui/float_tabs.py:20 reapplies the mask before minimizing and restoring and checks the XCB reply. style_panel refreshes on state or size changes. gui/static/app.js:8080 fades the contents while the outer frame stays fixed. tests/test_float_tabs.py and tests/js/app_test.js cover operation order and exit style retention.

## 323. Compact question previews · f3c2d22
gui/float_tabs.py:206 preview_layout measures the heading, up to four lines of question text and a reply label with Pango. Clip the separate GTK popup before showing it. Clicking opens the original tab. tests/test_float_tabs.py checks Persian text measurement and truncation.

## 324. Symmetric Float controls · 5d26cef
gui/float_tabs.py:242 uses 38px end controls and 6px gaps around a scrollable list. Draw both symbols at the allocation center independently of font metrics. tests/test_float_tabs.py checks dimensions and Cairo ink centers.

## 325. Image attachments in Float · a19368d
In gui/static/app.js floatTabs reads the main chat thumbnail data URLs, displays single and multiple attachments inside user messages and opens an expanded view in the same popup. Compare sources directly to avoid serializing image data every refresh. tests/js/app_test.js covers image-only messages, changing previews, click and Escape.

## Automatic Codex tab titles

In gui/acp_bridge.py enable experimental API and register set_chat_title on new threads only. Ask the model to summarize the task in the user's language, skipping setup text. Send thread/name/set asynchronously and reuse thread/name/updated for persistence and tab display. Preserve manual names. tests/test_codex.py covers registration, duplicates and manual names.

## Codex titles in Sessions

gui/codex_sessions.py reads set_chat_title calls during the rollout scan. Replace missing or prompt-derived labels before search, keeping distinct saved names. Older chats use a short prompt excerpt without leading file references and setup lines. gui/static/app.js uses the resolved title for open Codex rows still showing a prompt. tests/test_devices.py and tests/js/app_test.js cover search, rename and display.

## 1.99.43 · Connect a running Codex conversation to this computer

In gui/static/chat.js add Connect to this computer to the desktop server Codex menu. Confirm the target folder before POST sessions/{id}/connect-pc. In gui/server.py App.connect_codex_pc checks ownership, server identity and mount readiness before ChatSession.restart replaces the launcher and rotates the relay. Keep the existing thread ID, mode and model. Capture the old launcher for asynchronous cleanup. Use the existing mounted Codex MCP configuration and Computers permissions. Synced and unmounted folders do not qualify. No sync changes. Tests in tests/test_codex.py and tests/js/chat_test.js.

## 1.99.44 · Connect Codex to the current Mutagen copy

gui/static/chat.js offers the current synced project first. gui/server.py validates the connected desktop and records syncPC in the chat spec. On resume gui/acp_bridge.py configures simab_pc with only Run and disables server shell execution. ONPC_PY routes through the exact device card and existing authenticated command handler. Disconnected or unmapped targets return errors. Keep the Local only file API restricted to mounts. No Mutagen changes. Cover selection, resume, device checks and MCP dispatch in tests/js/chat_test.js, tests/test_codex.py and tests/test_onpc.py.

## 1.99.45 · Codex delegation and Persian choices

In gui/acp_bridge.py map applicable start_chat instructions to authorized native spawn_agent tasks with fresh context. Keep required approvals. No new MCP endpoint. In gui/static/chat.js set RTL on Persian options and in app.css stretch labels and descriptions for independent alignment. Verify tests/test_codex.py and tests/js/chat_test.js.


## 1.99.46 · Independent SSH and chat proxies (080d800)

Settings → Proxy in gui/static/app.js (proxyCard) uses existing settings cards and styles. Keep sshProxyOn/Mode/Address and aiProxyOn/Mode/Address device local. POST proxy-test checks the draft against the stored SSH host (banner) or the selected chat destination (TLS on the actual execution machine). No credentials or PAC support.

Port gui/workspace_proxy.py with gui/server.py. ssh_proxy_config owns one marked OpenSSH block for the configured host so Mutagen and other SSH clients use it too. Preserve the uninstall cleanup in simabworkspace.sh. Reconnect existing sessions after saving. chat_proxy wraps local agents and server Claude/Codex launches. SOCKS5 uses a loopback CONNECT adapter for HTTP-only clients. Web exposes chat settings only. Tests in test_workspace_proxy.py and HttpServer.test_proxy_settings_and_probe cover transport, launch, validation and config restoration.

## Codex custom provider status in AI usage

Port CODEX_STATUS_PY and App.ai_status in gui/server.py together with checkAI, codexState, servicePanel, renderCodexUsage and fetch cancellation in gui/static/app.js and badge colors in gui/static/app.css. Each host reads its own app-server config. Custom providers use GET models with configured credentials and redirects disabled. Keep account limits for direct and shared ChatGPT. Never forward provider credentials to dashboard endpoints. A catalog check cannot verify inference or aliases absent from the list. Tests in tests/test_codex.py and tests/js/app_test.js cover status, privacy and rendering.
