#!/bin/sh
# Final memory check: big files, CLAUDE.md sizes, outside-repo notes, ZWNJ.
cd "$(dirname "$0")/../.." || exit 1
echo "> 20KB in memory/:"; find memory -name '*.md' -size +20k | head
echo "CLAUDE files:"; wc -c CLAUDE*.md */CLAUDE.md 2>/dev/null | head
echo "outside notes:"; ls ~/.claude/projects/-home-esi-simabworkspace/memory/ 2>/dev/null | head
echo "ZWNJ hits:"; grep -rlP '\x{200C}' CLAUDE*.md memory .claude/scripts 2>/dev/null | head
