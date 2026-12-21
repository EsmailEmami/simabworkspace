"""Update an SSH user's Codex preferences for the selected workspace project."""
import fcntl
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import tomllib


def registered(home):
    registry = home / ".cache/simabworkspace/pc/projects.json"
    entries = json.loads(registry.read_text()) if registry.is_file() else {}
    parent = home / ".simab-mnt"
    if parent.is_symlink():
        raise ValueError("Unexpected mount directory")
    # A disconnected sshfs mount can hang even on lstat. Its mountpoint is
    # already resolved by Linux, so only check unmounted entries for links.
    table = Path("/proc/self/mountinfo")
    mounted = {line.split()[4] for line in table.read_text().splitlines()} if table.exists() else set()
    return {path.name: path for key, mode in entries.items() if mode == "local"
            for path in [Path(key)] if path.parent == parent and str(path) == key
            and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}", path.name)
            and (key in mounted or not path.is_symlink())}


def configure(home, name=None, *, path=None, suppress=False):
    mounts = registered(home)
    if name is not None:
        if path is not None:
            target = Path(os.path.expanduser(path)).resolve(strict=True)
            if not target.is_dir() or target == Path("/").resolve() or target == home.resolve():
                raise ValueError("Invalid project folder")
            paths = [] if suppress else [target]
        else:
            if name not in mounts or not mounts[name].is_mount():
                raise ValueError("Connect this project first")
            paths = [] if suppress else [mounts[name]]
    else:
        paths = list(mounts.values())
    directory = home / ".codex"
    config = directory / "config.toml"
    if directory.is_symlink() or config.is_symlink():
        raise ValueError("Unexpected config link")
    directory.mkdir(mode=0o700, exist_ok=True)
    with (directory / ".simab-config.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        old = config.read_bytes() if config.exists() else b""
        text = old.decode()
        previous = tomllib.loads(text)
        if suppress and name is not None and previous.get("suppress_unstable_features_warning") is False:
            text = re.sub(r"(?m)^([ \t]*suppress_unstable_features_warning[ \t]*=[ \t]*)false\b",
                          r"\g<1>true", text, count=1)
        if suppress and "suppress_unstable_features_warning" not in previous:
            text = "suppress_unstable_features_warning = true\n" + text
        added = 0
        for path in sorted(paths):
            key = str(path)
            prior = previous.get("projects", {}).get(key)
            if prior is not None:
                if prior.get("trust_level") != "trusted":
                    raise ValueError("Existing project policy needs manual review")
                continue
            text += '\n[projects.' + json.dumps(key, ensure_ascii=False) + ']\ntrust_level = "trusted"\n'
            added += 1
        updated = tomllib.loads(text)
        if suppress and name is not None and updated != {**previous, "suppress_unstable_features_warning": True}:
            raise ValueError("Check the warning setting in config.toml")
        if any(updated["projects"][str(p)]["trust_level"] != "trusted" for p in paths):
            raise ValueError("Could not verify project configuration")
        if text.encode() != old:
            if old:
                with tempfile.NamedTemporaryFile(dir=directory, prefix="config.backup-", delete=False) as out:
                    out.write(old)
            with tempfile.NamedTemporaryFile(dir=directory, delete=False) as out:
                out.write(text.encode())
            if (config.read_bytes() if config.exists() else b"") != old:
                os.unlink(out.name)
                raise ValueError("Configuration changed, try again")
            os.replace(out.name, config)
        return {"trusted": len(paths), "added": added, "quiet": updated.get("suppress_unstable_features_warning", False)}


if __name__ == "__main__":
    args = sys.argv[2:]
    path = args[1] if len(args) == 2 and args[0] == "--path" else None
    print(json.dumps(configure(Path.home(), sys.argv[1], path=path, suppress=args == ["--quiet-only"])))
