#!/usr/bin/env python3
"""Keep memory/ lean. Idempotent: safe to run again, never rewrites node bodies.
- one-line frontmatter (drops originSessionId/modified noise)
- warns on description / index lines > 150 chars
- splits any node > 20KB into parts/<node>/NN.md (<= 18KB) and turns it into a hub
Usage: python3 .claude/scripts/memory_tidy.py [memory_dir]
"""
import os, re, sys

MEM = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', '..', 'memory')
MEM = os.path.abspath(MEM)
SKIP = {'README.md'}          # index; archives (archive*) are skipped too
LIMIT, PART = 20 * 1024, 18 * 1024


def frontmatter(text):
    m = re.match(r'---\n(.*?)\n---\n', text, re.S)
    return (m.group(1), text[m.end():]) if m else (None, text)


def collapse(fm):
    out, meta = [], {}
    lines = fm.split('\n')
    i = 0
    while i < len(lines):
        ln = lines[i]
        if ln.strip() == 'metadata:':
            i += 1
            while i < len(lines) and lines[i].startswith('  '):
                k, _, v = lines[i].strip().partition(':')
                if k in ('type', 'node_type'):
                    meta[k] = v.strip()
                i += 1
            continue
        out.append(ln)
        i += 1
    if meta:
        out.append('metadata: {' + ', '.join(f'{k}: {v}' for k, v in meta.items() if k == 'type') + '}')
    return '\n'.join(out)


def split_blocks(body):
    for pat in (r'(?m)^(?=## )', r'(?m)^(?=### )', r'\n\n'):
        parts = [p for p in re.split(pat, body) if p.strip()]
        if len(parts) > 1:
            return parts, pat
    return [body], None


def split_node(path, fm, body):
    name = os.path.basename(path)[:-3]
    blocks, pat = split_blocks(body)
    sep = '\n\n' if pat == r'\n\n' else ''
    chunks, cur = [], ''
    for b in blocks:
        if cur and len((cur + sep + b).encode()) > PART:
            chunks.append(cur); cur = b
        else:
            cur = cur + sep + b if cur else b
    chunks.append(cur)
    d = os.path.join(MEM, 'parts', name); os.makedirs(d, exist_ok=True)
    rows = []
    for n, c in enumerate(chunks, 1):
        c = re.sub(r'\]\((?!https?:|/|#)([^)]+)\)', r'](../../\1)', c)   # fix relative links
        fn = f'{n:02d}.md'
        open(os.path.join(d, fn), 'w').write(c.rstrip() + '\n')
        heads = re.findall(r'(?m)^#{2,3} (.+)', c)[:4]
        rows.append(f'- [parts/{name}/{fn}](parts/{name}/{fn}) — {len(c.encode())//1024}KB — ' + ('; '.join(heads) or 'text')[:110])
    title = (re.search(r'(?m)^# .+', body) or [f'# {name}'])[0]
    open(path, 'w').write(f'---\n{fm}\n---\n{title}\n\nRead only the part you need, or grep parts/{name}/.\n\n## Parts\n' + '\n'.join(rows) + '\n')
    return len(chunks)


def main():
    for fn in sorted(os.listdir(MEM)):
        p = os.path.join(MEM, fn)
        if not fn.endswith('.md') or fn in SKIP or fn.startswith('archive'):
            continue
        text = open(p).read()
        fm, body = frontmatter(text)
        if fm is not None:
            new = collapse(fm)
            for ln in new.split('\n'):
                if ln.startswith('description:') and len(ln) > 160:
                    print(f'WARN long description: {fn} ({len(ln)})')
            if new != fm:
                text = f'---\n{new}\n---\n' + body
                open(p, 'w').write(text)
                fm = new
        if len(text.encode()) > LIMIT and '\n## Parts\n' not in text:
            print(f'split {fn} -> {split_node(p, fm or "", body)} parts')
    idx = os.path.join(MEM, 'README.md')
    if os.path.exists(idx):
        for n, ln in enumerate(open(idx), 1):
            if len(ln.rstrip()) > 150:
                print(f'WARN index line {n} > 150 chars')


if __name__ == '__main__':
    main()
