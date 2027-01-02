"""Standalone SSH transport and chat launcher. Also sent to remote Python."""
import json
import os
import re
import socket
import socketserver
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request


def desktop_proxies():
    """urllib covers environment variables, macOS preferences and Windows Internet Settings."""
    proxies = urllib.request.getproxies()
    if any(proxies.get(k) for k in ("https", "http", "all", "socks")) or not sys.platform.startswith("linux"):
        return proxies

    def setting(section, key):
        return subprocess.check_output(["gsettings", "get", "org.gnome.system.proxy" + section, key],
                                       text=True, timeout=2, stderr=subprocess.DEVNULL).strip().strip("'")

    try:
        if setting("", "mode") == "manual":
            for kind in ("https", "http", "socks"):
                host = setting("." + kind, "host")
                if host:
                    port = setting("." + kind, "port")
                    return {kind: ("[%s]" % host if ":" in host else host) + ":" + port}
    except (OSError, subprocess.SubprocessError):
        pass
    return proxies


def endpoint(mode, address, target):
    if mode == "system":
        if urllib.request.proxy_bypass(target):
            raise ValueError("System proxy bypasses this host")
        proxies = desktop_proxies()
        address = next((proxies[k] for k in ("https", "all", "http", "socks") if proxies.get(k)), "")
        if not address:
            raise ValueError("No system proxy found")
        mode = "socks5" if address == proxies.get("socks") else "http"
        if mode == "socks5" and address.startswith("http://"):
            address = address[7:]
    if mode not in ("http", "socks5") or not isinstance(address, str):
        raise ValueError("Choose HTTP or SOCKS5")
    url = urllib.parse.urlsplit(address if "://" in address else mode + "://" + address)
    scheme = {"socks": "socks5", "socks5h": "socks5"}.get(url.scheme, url.scheme)
    if (scheme not in ("http", "socks5") or not url.hostname or url.username is not None
            or url.path.strip("/") or url.query or url.fragment or not url.port
            or not re.fullmatch(r"[a-zA-Z0-9._:-]+", url.hostname)):
        raise ValueError("Use host:port without credentials (HTTP or SOCKS5)")
    return scheme, url.hostname, url.port


def read_exact(sock, n):
    data = b""
    while len(data) < n:
        part = sock.recv(n - len(data))
        if not part:
            raise OSError("Proxy closed the connection")
        data += part
    return data


def tunnel(proxy, host, port):
    scheme, server, number = proxy
    if not re.fullmatch(r"[a-zA-Z0-9._:-]+", host) or not 0 < port <= 65535:
        raise ValueError("Invalid destination")
    sock = socket.create_connection((server, number), timeout=7)
    try:
        if scheme == "http":
            dest = ("[%s]" % host if ":" in host else host) + ":" + str(port)
            sock.sendall(f"CONNECT {dest} HTTP/1.1\r\nHost: {dest}\r\n\r\n".encode())
            with sock.makefile("rb", buffering=0) as stream:
                status = stream.readline(2048).split()
                if len(status) < 2 or status[1] != b"200":
                    raise OSError("HTTP CONNECT rejected")
                for _ in range(100):
                    if stream.readline(4096) == b"\r\n":
                        break
                else:
                    raise OSError("Invalid CONNECT response")
        else:
            sock.sendall(b"\x05\x01\x00")
            if read_exact(sock, 2) != b"\x05\x00":
                raise OSError("SOCKS5 requires authentication or refused")
            name = host.encode("ascii")
            sock.sendall(b"\x05\x01\x00\x03" + bytes([len(name)]) + name + port.to_bytes(2, "big"))
            reply = read_exact(sock, 4)
            if reply[:3] != b"\x05\x00\x00":
                raise OSError("SOCKS5 connection refused")
            size = read_exact(sock, 1)[0] if reply[3] == 3 else {1: 4, 4: 16}.get(reply[3])
            if size is None:
                raise OSError("Invalid SOCKS5 response")
            read_exact(sock, size + 2)
        return sock
    except Exception:
        sock.close()
        raise


def probe(mode, address, host, port, ssh=False):
    start = time.monotonic()
    proxy = endpoint(mode, address, host)
    with tunnel(proxy, host, port) as sock:
        if ssh:
            with sock.makefile("rb") as stream:
                for _ in range(10):
                    line = stream.readline(512)
                    if line.startswith(b"SSH-"):
                        break
                    if not line:
                        raise OSError("No SSH banner")
                else:
                    raise OSError("No SSH banner")
        else:
            with ssl.create_default_context().wrap_socket(sock, server_hostname=host):
                pass
    return {"protocol": proxy[0].upper(), "ms": round((time.monotonic() - start) * 1000)}


def relay(sock, reader, writer):
    sock.settimeout(None)

    def upload():
        try:
            while True:
                data = reader.read1(65536)
                if not data:
                    break
                sock.sendall(data)
            sock.shutdown(socket.SHUT_WR)
        except OSError:
            pass

    threading.Thread(target=upload, daemon=True).start()
    while True:
        data = sock.recv(65536)
        if not data:
            break
        writer.write(data)
        writer.flush()


class Connect(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(10)
        try:
            verb, dest, _ = self.rfile.readline(2048).decode("ascii").split()
            if verb != "CONNECT":
                raise ValueError()
            host, port = dest.rsplit(":", 1)
            for _ in range(64):
                if self.rfile.readline(8192) == b"\r\n":
                    break
            else:
                raise ValueError()
            sock = tunnel(self.server.proxy, host.strip("[]"), int(port))
        except (ValueError, OSError):
            self.wfile.write(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
            return
        with sock:
            self.wfile.write(b"HTTP/1.1 200 OK\r\n\r\n")
            relay(sock, self.rfile, self.wfile)


def launch(mode, address, args):
    if mode == "off":
        for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
            os.environ.pop(key, None)
            os.environ.pop(key.lower(), None)
        os.execvp(args[0], args)
    proxy = endpoint(mode, address, "api.anthropic.com" if "claude" in args[0] else "chatgpt.com")
    # Claude and other HTTP-only clients need a CONNECT adapter for SOCKS.
    if proxy[0] == "socks5":
        server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Connect)
        server.daemon_threads = True
        server.proxy = proxy
        threading.Thread(target=server.serve_forever, daemon=True).start()
        host, port = server.server_address
    else:
        _, host, port = proxy
    url = "http://%s:%s" % ("[" + host + "]" if ":" in host else host, port)
    for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"):
        os.environ[key] = os.environ[key.lower()] = "localhost,127.0.0.1,::1" if key == "NO_PROXY" else url
    if proxy[0] == "http":
        os.execvp(args[0], args)
    try:
        return subprocess.call(args)
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    action, mode, address, *args = sys.argv[1:]
    if action == "test":
        try:
            print(json.dumps(probe(mode, address, args[0], 443)))
        except (ValueError, OSError) as exc:
            print(json.dumps({"error": str(exc)}))
    elif action == "ssh":
        with tunnel(endpoint(mode, address, args[0]), args[0], int(args[1])) as conn:
            relay(conn, os.fdopen(os.dup(0), "rb"), sys.stdout.buffer)
    else:
        sys.exit(launch(mode, address, args))
