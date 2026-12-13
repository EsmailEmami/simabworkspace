Before any task, read the in-repo memory router: `memory/README.md` (then only the nodes you need). Project rules: `CLAUDE.local.md`.

Every session: talk to the user in Persian (no ZWNJ); never run the app, screenshot or smoke-test, write tests instead; run only targeted tests, the whole suite only with the user's OK; publish only on «منتشر کن»; every change gets a PORTING.md section in the same turn.

## TOKEN LAW
- **Find, then read:** memory node → graph/index tool (`graphify`) if present → `grep -rn` → only the needed lines (offset/limit). Never read whole: files >20KB, lock, generated, i18n, archives, `PORTING.md` (85KB: grep `^## `, tail, append). Grep big indexes. Never re-read a file.
- **Short tool output:** always `| head`/`| tail`; build/test `2>&1 | tail -30`; logs `--tail 50`.
- **Cheap edits:** Edit with the smallest unique old_string; Write only for new files; copy the neighbouring code's pattern.
- **No extra agents:** no agent for a search under 5 tool calls; Workflow only when the user asks; no agents for repetitive work.
- **Think short, answer short:** act once you know enough, don't survey options; final answer short, in Persian: what changed + file:line + what is left.
- **Memory lean, useful, in-repo only** (`memory/`, never `~/.claude/projects/...`): only non-obvious rules, gotchas, decision + why, or file:line pointers. No code, no narrative, no "done" diary, nothing readable from code/git. Replace stale text, don't append "update" paragraphs. Duplicates across nodes → keep one, link it. Caps: index line ≤150 chars, hub ≤8KB, node/part ≤20KB. Prune any node you open for a task, right then.
- **Tools:** `python3 .claude/scripts/memory_tidy.py` (one-line frontmatter, long-line warnings, splits nodes >20KB into `memory/parts/<node>/NN.md` + hub; idempotent); `sh .claude/scripts/memory_check.sh` (final check).
