"""Server Codex CLI maintenance. Run the fixed installer as a dedicated, unprivileged user."""
import base64
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

ROOT = Path("/opt/simab-codex")
CLI = Path("/usr/local/bin/codex")
HELPER = "/usr/local/lib/simabworkspace/codex_update.py"
USER = "sw-codex-update"
REGISTRY = "https://registry.npmjs.org/@openai%2fcodex/"
VERSION = r"[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}"


def version(path):
    r = subprocess.check_output([str(path), "--version"], timeout=8, stderr=subprocess.DEVNULL)
    return re.fullmatch("codex-cli (" + VERSION + ")", r.decode().strip())[1]


def metadata(tag):
    with urllib.request.urlopen(REGISTRY + tag, timeout=15) as response:
        data = json.loads(response.read(2_000_000))
    if data["name"] != "@openai/codex":
        raise ValueError("Unexpected package")
    return data


def latest():
    value = metadata("latest")["version"]
    if not re.fullmatch(VERSION, value):
        raise ValueError("Invalid version")
    return value


def newer(a, b):
    return tuple(map(int, a.split("."))) > tuple(map(int, b.split(".")))


def unpack(archive, dest, target):
    prefix = "package/vendor/" + target + "/"
    remaining = 2_000_000_000
    with tarfile.open(fileobj=archive, mode="r:gz") as tar:
        for member in tar:
            if not member.name.startswith(prefix) or member.isdir():
                continue
            name = Path(member.name[len(prefix):])
            remaining -= member.size
            if (not member.isfile() or not name.parts or name.is_absolute() or ".." in name.parts
                    or remaining < 0 or len(name.parts) > 24):
                raise ValueError("Unsafe package entry")
            path = dest / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as out:
                shutil.copyfileobj(tar.extractfile(member), out)
            path.chmod(0o755 if member.mode & 0o111 else 0o644)


def download(wanted, dest):
    arch, target = {"x86_64": ("x64", "x86_64-unknown-linux-musl"),
                    "aarch64": ("arm64", "aarch64-unknown-linux-musl")}[platform.machine()]
    tag = wanted + "-linux-" + arch
    data = metadata(tag)
    url = "https://registry.npmjs.org/@openai/codex/-/codex-" + tag + ".tgz"
    if data["version"] != tag or data["dist"]["tarball"] != url:
        raise ValueError("Unexpected distribution")
    with tempfile.TemporaryFile(dir=ROOT) as f:
        digest = hashlib.sha512()
        with urllib.request.urlopen(url, timeout=45) as src:
            for chunk in iter(lambda: src.read(1024 * 1024), b""):
                f.write(chunk)
                digest.update(chunk)
                if f.tell() > 600_000_000:
                    raise ValueError("Download too large")
        if "sha512-" + base64.b64encode(digest.digest()).decode() != data["dist"]["integrity"]:
            raise ValueError("Checksum mismatch")
        f.seek(0)
        unpack(f, dest, target)


def activate(wanted):
    current = ROOT / "current"
    previous = current.readlink()
    with tempfile.TemporaryDirectory(dir=ROOT) as stage:
        tmp = Path(stage)
        package = tmp / "package"
        package.mkdir()
        download(wanted, package)
        if version(package / "bin/codex") != wanted:
            raise ValueError("Version mismatch")
        dest = ROOT / ("codex-" + wanted)
        package.rename(dest)
        try:
            (tmp / "next").symlink_to(dest)
            os.replace(tmp / "next", current)
            if version(CLI) != wanted:
                raise ValueError("Activation failed")
        except Exception:
            (tmp / "rollback").symlink_to(previous)
            os.replace(tmp / "rollback", current)
            shutil.rmtree(dest)
            raise


def install(wanted):
    import fcntl
    import pwd
    if (pwd.getpwuid(os.getuid()).pw_name != USER or
            os.environ.get("SUDO_USER") not in json.loads(Path("/etc/simab-admin.json").read_text())["admins"]):
        raise PermissionError
    os.chdir(ROOT)
    os.umask(0o022)
    with (ROOT / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        current = version(CLI)
        if current == wanted:
            return
        if wanted != latest() or not newer(wanted, current):
            raise ValueError("Check again")
        activate(wanted)


def request(action, wanted=""):
    current = version(CLI)
    result = {"version": current, "managed": Path(HELPER).is_file() and
              CLI.is_symlink() and CLI.readlink() == ROOT / "current/bin/codex"}
    if action == "version":
        return result
    if action == "check":
        result["latest"] = latest()
        result["available"] = newer(result["latest"], current)
    elif action == "update" and result["managed"] and re.fullmatch(VERSION, wanted):
        p = subprocess.run(["/usr/bin/sudo", "-n", "-H", "-u", USER, "/usr/bin/python3", "-I", HELPER, "install"],
                           input=wanted.encode(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=300)
        result["version"] = version(CLI)
        result["updated"] = p.returncode == 0 and result["version"] == wanted
    else:
        raise ValueError("Unsupported request")
    return result


if __name__ == "__main__":
    if sys.argv[1:] == ["install"]:
        install(sys.stdin.read(32))
    else:
        try:
            print(json.dumps(request(*sys.argv[1:])))
        except Exception:
            print(json.dumps({"failed": True}))
