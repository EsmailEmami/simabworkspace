"""Run on the configured Codex host as the chat account."""
import json
import os
from pathlib import Path
import subprocess


def admin(*args):
    cmd = list(args) if os.geteuid() == 0 else ['/usr/bin/sudo', '-n', *args]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, timeout=65)


def probe():
    return subprocess.run(['/usr/bin/bwrap', '--unshare-user', '--unshare-net',
                           '--ro-bind', '/', '/', '--', '/usr/bin/true'],
                          capture_output=True, timeout=5).returncode == 0


def enable():
    if not Path('/usr/bin/bwrap').is_file():
        if not Path('/usr/bin/apt-get').is_file():
            raise SystemExit('Ask your server administrator to install bubblewrap.')
        admin('/usr/bin/apt-get', 'install', '-y', '--no-remove', 'bubblewrap')
    if probe():
        return
    profile = Path('/etc/apparmor.d/bwrap')
    if not profile.is_file():
        extra = Path('/usr/share/apparmor/extra-profiles/bwrap-userns-restrict')
        if not extra.is_file():
            raise SystemExit('Ask your server administrator to enable the distribution AppArmor profile for bubblewrap.')
        admin('/usr/bin/ln', '-sT', str(extra), str(profile))
    admin('/usr/sbin/apparmor_parser', '-r', str(profile))
    if not probe():
        raise SystemExit('User namespaces are still blocked. Ask the host administrator to check kernel and container restrictions.')


if __name__ == '__main__':
    try:
        enable()
    except (OSError, subprocess.SubprocessError):
        raise SystemExit('Setup failed. Check server packages and non-interactive sudo access.')
    print(json.dumps({'enabled': True}))
