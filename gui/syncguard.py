"""Sync guard: keeps Mutagen from spreading a wrong mass delete (an unmounted disk, an empty or replaced folder).

Stdlib only. Used two ways:
  * imported by server.py on each computer (marker check, file-count watch, decisions);
  * run on the server as a script (python3 syncguard.py ...): markers, counts.
Everything is fail-safe: when unsure, the caller pauses the sync and deletes nothing.
"""
import fnmatch
import json
import os
import re
import secrets
import sys
import time

MARKER = ".simab-root"
ID_RE = re.compile(r"[A-Za-z0-9_-]{8,64}")
INSTALL_PATH = "~/.simabworkspace/syncguard.py"
DEFAULTS = {"on": True, "dropPct": 20, "dropMin": 20, "dropFiles": 500, "emptyFiles": 3, "fullFiles": 30,
            "topDirs": True, "pausedMin": 10}
WINDOW = 180          # seconds: a drop is measured against the most files seen in this window


# ----------------------------------------------------------------------------- markers
def read_marker(root: str) -> dict:
    """{"state": ok | missing | noroot | bad, "id": ...}"""
    if not root or not os.path.isdir(root):
        return {"state": "noroot", "id": ""}
    try:
        with open(os.path.join(root, MARKER), encoding="utf-8", errors="replace") as f:
            raw = f.read(4096)
    except FileNotFoundError:
        return {"state": "missing", "id": ""}
    except OSError:
        return {"state": "bad", "id": ""}
    pid = ""
    try:
        d = json.loads(raw)
        pid = str(d.get("id") or "") if isinstance(d, dict) else ""
    except ValueError:
        pid = (raw.strip().splitlines() or [""])[0].strip()
    return {"state": "ok", "id": pid} if ID_RE.fullmatch(pid) else {"state": "bad", "id": ""}


def new_id() -> str:
    return secrets.token_hex(8)


def write_marker(root: str, pid: str, name: str = "") -> bool:
    """Writes the marker unless the folder is missing or already has another id. Never overwrites a different id."""
    if not ID_RE.fullmatch(pid or "") or not os.path.isdir(root):
        return False
    cur = read_marker(root)
    if cur["state"] == "ok":
        return cur["id"] == pid
    if cur["state"] == "bad":
        return False
    path = os.path.join(root, MARKER)
    tmp = path + ".tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"id": pid, "project": str(name)[:80],
                       "note": "Simab Workspace sync guard: the sync pauses when this file is missing on one side."}, f)
            f.write("\n")
        os.replace(tmp, path)
    except OSError:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        return False
    git_exclude(root)
    return True


def git_exclude(root: str):
    """Keeps the marker out of `git status` (.git/info/exclude, only appended)."""
    info = os.path.join(root, ".git", "info")
    if not os.path.isdir(os.path.join(root, ".git")):
        return
    f = os.path.join(info, "exclude")
    try:
        old = open(f, encoding="utf-8", errors="replace").read() if os.path.isfile(f) else ""
        if MARKER in old.split():
            return
        os.makedirs(info, exist_ok=True)
        with open(f, "a", encoding="utf-8") as fh:
            fh.write(("" if not old or old.endswith("\n") else "\n") + "/" + MARKER + "\n")
    except OSError:
        pass


def marker_verdict(local: dict, remote: dict):
    """None = both sides match; "adopt" = neither side has a marker yet; else why the sync must stay paused."""
    ls, rs = local.get("state"), remote.get("state")
    if ls == "noroot":
        return "The folder on this computer is missing (disk not mounted?)"
    if rs == "noroot":
        return "The folder on the server is missing"
    if ls == "ok" and rs == "ok":
        return None if local.get("id") == remote.get("id") else \
            "The two folders belong to different projects (their .simab-root files differ)"
    if ls == "missing" and rs == "missing":
        return "adopt"
    if ls == "bad" or rs == "bad":
        return "Cannot read .simab-root on " + ("this computer" if ls == "bad" else "the server")
    if ls == "missing":
        return "This computer's folder has no .simab-root but the server's has: the disk may not be mounted or the folder was replaced"
    return "The server's folder has no .simab-root but this computer's has: the server folder may have been replaced"


# ----------------------------------------------------------------------------- disks / mounts (Linux)
MOUNTINFO = "/proc/self/mountinfo"
DISK_DIRS = ("/media/", "/run/media/", "/mnt/")       # where removable / data disks are mounted


def _unesc(s: str) -> str:
    return re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), s)


def mounts(info: str = MOUNTINFO) -> list:
    """[{mnt, src, fs}] from /proc/self/mountinfo ([] when not Linux)."""
    out = []
    try:
        with open(info, encoding="utf-8", errors="replace") as stream:
            lines = stream.read().splitlines()
    except OSError:
        return out
    for ln in lines:
        a, _, b = ln.partition(" - ")
        f, g = a.split(), b.split()
        if len(f) >= 5 and len(g) >= 2:
            out.append({"mnt": _unesc(f[4]), "src": _unesc(g[1]), "fs": g[0]})
    return out


def _disk_ids(kind: str) -> dict:
    """/dev/sdb1 -> UUID (kind "uuid") or label ("label")."""
    d = "/dev/disk/by-" + kind
    out = {}
    try:
        for n in os.listdir(d):
            out[os.path.realpath(os.path.join(d, n))] = \
                re.sub(r"\\x([0-9a-fA-F]{2})", lambda m: chr(int(m.group(1), 16)), n) if kind == "label" else n
    except OSError:
        pass
    return out


def _existing(path: str) -> str:
    """realpath of the part that exists + the rest as written (a missing folder still names its mount)."""
    p, tail = os.path.abspath(os.path.expanduser(path)), []
    while p != "/" and not os.path.lexists(p):
        p, t = os.path.dirname(p), os.path.basename(p)
        tail.insert(0, t)
    return os.path.join(os.path.realpath(p), *tail)


def mount_of(path: str, info: str = MOUNTINFO, ids=None) -> dict:
    """The mount that holds path (or its nearest existing parent): {mnt, src, fs, uuid, label}; {} when unknown."""
    real = _existing(path)
    best = None
    for m in mounts(info):
        mp = m["mnt"].rstrip("/") or "/"
        if (real == mp or real.startswith(mp.rstrip("/") + "/") or mp == "/") and (best is None or len(mp) >= len(best["mnt"])):
            best = dict(m, mnt=mp)
    if not best:
        return {}
    uu, lb = ids if ids is not None else (_disk_ids("uuid"), _disk_ids("label"))
    src = os.path.realpath(best["src"]) if best["src"].startswith("/dev/") else best["src"]
    best.update(uuid=uu.get(src, ""), label=lb.get(src, ""))
    return best


def where_mounted(uuid: str, info: str = MOUNTINFO, ids=None) -> str:
    """Where the disk with that UUID is mounted now ('' = not mounted)."""
    uu = (ids if ids is not None else (_disk_ids("uuid"), {}))[0]
    devs = {d for d, u in uu.items() if u == uuid}
    for m in mounts(info):
        src = os.path.realpath(m["src"]) if m["src"].startswith("/dev/") else m["src"]
        if src in devs:
            return m["mnt"]
    return ""


def mount_verdict(path: str, rec: dict, cur: dict, info: str = MOUNTINFO, ids=None):
    """None when the folder is on the disk it was on before (and not an empty disk folder on the system disk)."""
    real = _existing(path)
    if rec and rec.get("uuid") and cur.get("uuid") != rec["uuid"]:
        name = rec.get("label") or rec["uuid"]
        now = where_mounted(rec["uuid"], info, ids)
        if now:
            new = os.path.join(now, os.path.relpath(os.path.abspath(path), rec["mnt"])) if rec.get("mnt") else now
            return (f"Disk {name} is mounted at {now} instead of {rec.get('mnt')}: the folder {path} is not on it. "
                    f"The project is probably at {new}. Mount the disk at {rec.get('mnt')} (and remove the empty "
                    f"{rec.get('mnt')} folder something created), or move the project there")
        return f"Disk {name} (that held {path}) is not mounted"
    if not rec and cur and cur.get("mnt") == "/" and any(real.startswith(d) or (real + "/").startswith(d) for d in DISK_DIRS):
        return f"{path} is under {next(d for d in DISK_DIRS if (real + '/').startswith(d))} but on the system disk: its disk is probably not mounted"
    return None


def foreign_owner(path: str):
    """A sync folder made by another user (docker / sudo create a missing bind-mount folder as root)."""
    if not hasattr(os, "getuid"):
        return None
    try:
        uid = os.stat(path).st_uid
    except OSError:
        return None
    if uid != os.getuid():
        try:
            import pwd
            who = pwd.getpwuid(uid).pw_name
        except (ImportError, KeyError):
            who = str(uid)
        return (f"{path} belongs to {who}, not to you: it was probably created by docker (a container's folder "
                f"while the disk was not mounted) or sudo, not by the sync")
    return None


# ----------------------------------------------------------------------------- counts
def config(raw) -> dict:
    c = dict(DEFAULTS)
    for k, d in DEFAULTS.items():
        v = (raw or {}).get(k) if isinstance(raw, dict) else None
        if isinstance(d, bool):
            if isinstance(v, bool):
                c[k] = v
        elif isinstance(v, (int, float)) and not isinstance(v, bool):
            c[k] = max(0, int(v))
    c["dropPct"] = min(100, c["dropPct"])
    return c


def lopsided(alpha_files, beta_files, cfg: dict):
    """One side (nearly) empty, the other full: never sync that."""
    if not isinstance(alpha_files, int) or not isinstance(beta_files, int):
        return None
    e, f = cfg["emptyFiles"], max(cfg["fullFiles"], cfg["emptyFiles"] + 1)
    if alpha_files <= e and beta_files >= f:
        return f"This computer's folder is (nearly) empty ({alpha_files} files) but the server has {beta_files}"
    if beta_files <= e and alpha_files >= f:
        return f"The server's folder is (nearly) empty ({beta_files} files) but this computer has {alpha_files}"
    return None


class DropWatch:
    """File counts of one side over time; a sudden drop (percent or count) is an alarm."""

    def __init__(self):
        self.hist = []        # [(time, files)]

    def reset(self):
        self.hist = []

    def check(self, files, cfg: dict, now: float = None):
        now = time.time() if now is None else now
        if not isinstance(files, int) or files < 0:
            return None
        self.hist = [(t, n) for t, n in self.hist if now - t <= WINDOW]
        base = max([n for _, n in self.hist] or [files])
        self.hist.append((now, files))
        drop = base - files
        if drop <= 0:
            return None
        if (cfg["dropFiles"] and drop >= cfg["dropFiles"]) or \
                (drop >= max(1, cfg["dropMin"]) and drop * 100 >= cfg["dropPct"] * base):
            return f"{drop} of {base} files disappeared at once"
        return None


def _ignored(rel: str, ignores) -> bool:
    """Mutagen's rule: a pattern with a "/" inside (docker/data, /dist) matches the path from the root,
    one without matches the name at any depth. rel is the path from the root ("a/b/c") or just a name."""
    rel = rel.replace(os.sep, "/").strip("/")
    name = rel.rsplit("/", 1)[-1]
    for pat in ignores or ():
        p = str(pat).strip().strip("/")
        if not p or str(pat).strip().startswith("!"):
            continue
        s = rel if "/" in p or str(pat).strip().startswith("/") else name
        if fnmatch.fnmatch(s, p) or ("/**/" in p and fnmatch.fnmatch(s, p.replace("/**/", "/"))):
            return True
    return False


def top_dirs(root: str, ignores=()) -> set:
    try:
        return {e.name for e in os.scandir(root) if e.is_dir(follow_symlinks=False) and e.name != ".git"
                and not _ignored(e.name, ignores)}
    except OSError:
        return set()


def count_files(root: str, ignores=(), cap: int = 500000) -> int:
    """Files under root (ignored names skipped), -1 when the folder cannot be read. Stops counting at cap."""
    if not os.path.isdir(root):
        return -1
    n, stack = 0, [(root, "")]
    while stack and n < cap:
        d, rel = stack.pop()
        try:
            with os.scandir(d) as it:
                for e in it:
                    r = rel + "/" + e.name if rel else e.name
                    if _ignored(r, ignores):
                        continue
                    if e.is_dir(follow_symlinks=False):
                        stack.append((e.path, r))
                    else:
                        n += 1
        except OSError:
            if d == root:
                return -1
    return n


def stat_root(root: str, ignores=()) -> dict:
    root = os.path.expanduser(root)
    return {"marker": read_marker(root), "files": count_files(root, ignores), "top": sorted(top_dirs(root, ignores))}


# ----------------------------------------------------------------------------- command line (on the server)
USAGE = """Simab Workspace sync guard — marker and file-count checks for synced folders.
  python3 ~/.simabworkspace/syncguard.py list                    list known project markers
  python3 ~/.simabworkspace/syncguard.py list FOLDER             show marker for one folder"""


def main(argv: list) -> int:
    op = argv[0] if argv else ""
    a = argv[1:]
    if op == "marker-read":
        print(json.dumps(stat_root(a[0], a[1:]) if a else {}))
    elif op == "marker-write":
        root = os.path.expanduser(a[0])
        print(json.dumps({"ok": write_marker(root, a[1], a[2] if len(a) > 2 else ""), "marker": read_marker(root)}))
    elif op == "install":                  # the source on stdin → ~/.simabworkspace/syncguard.py
        src = sys.stdin.read()
        p = os.path.expanduser(INSTALL_PATH)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p + ".tmp", "w") as f:
            f.write(src)
        os.replace(p + ".tmp", p)
        print(json.dumps({"ok": True, "path": p}))
    elif op == "list":
        if a:
            m = read_marker(os.path.expanduser(a[0]))
            print(json.dumps(m))
        else:
            print(USAGE)
    else:
        print(USAGE)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
