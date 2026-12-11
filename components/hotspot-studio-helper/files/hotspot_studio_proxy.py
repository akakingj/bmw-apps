#!/usr/bin/env python3
"""A paired HTTPS CONNECT proxy over the existing BMW-ENET bridge.

This process has no vehicle controls or IP forwarding. The root helper supplies
short-lived authorization and a verified USB lease; no password is stored.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler
import ipaddress
import json
import math
import os
import pathlib
import re
import select
import signal
import socket
import socketserver
import struct
import subprocess
import tempfile
import threading
import time

AUTH_PATH = pathlib.Path("/run/hotspot-studio/authorization.json")
STATUS_PATH = pathlib.Path("/run/hotspot-studio-proxy/status.json")
PORT = 3129
USERNAME = "bmw-enet"
AUTH_AGE = 8.0
STATUS_INTERVAL = 0.4
SOCKET_TIMEOUT = 5
MAX_TUNNELS = 16
HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\Z", re.I)


def ipv4(value):
    return ipaddress.IPv4Address(str(value))


def public_ipv4(value):
    address = ipv4(value)
    if not address.is_global or address.is_multicast or address.is_reserved:
        raise ValueError("Only public IPv4 destinations are supported")
    return str(address)


def split_target(target):
    host, sep, port = target.rpartition(":")
    if not sep or port != "443" or len(host) > 253:
        raise ValueError("Only HTTPS CONNECT on port 443 is supported")
    host = host.removesuffix(".")
    # Require ordinary ASCII DNS names (browsers send IDNs as punycode).
    labels = host.split(".")
    if len(labels) < 2 or any(not HOST_LABEL.fullmatch(label) for label in labels):
        raise ValueError("Invalid HTTPS target")
    try:
        # Reject private numeric destinations before doing any DNS traffic.
        addr = ipv4(host)
    except ValueError:
        if all(label.isdecimal() for label in labels):
            raise ValueError("Invalid IPv4 destination")
    else:
        return public_ipv4(addr)
    return host


def active_auth(path=None, now=None):
    if path is None:
        path = AUTH_PATH
    if now is None:
        now = time.monotonic()
    try:
        with path.open(encoding="utf-8") as file:
            auth = json.loads(file.read(8193))
        stamp = float(auth["generatedMono"])
        expiry = float(auth["expiresMono"])
        if not (math.isfinite(stamp) and math.isfinite(expiry)
                and 0 <= now - stamp <= AUTH_AGE and now < expiry):
            return None
        if not isinstance(auth["id"], str) or not re.fullmatch(r"[a-f0-9]{64}", auth["passwordHash"]):
            return None
        ipv4(auth["address"])
        ipv4(auth["client"])
        uplink = auth["uplink"]
        ipv4(uplink["address"])
        if not isinstance(uplink["dns"], list) or not 1 <= len(uplink["dns"]) <= 4:
            return None
        for address in uplink["dns"]:
            ipv4(address)
        if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,15}", uplink["interface"]):
            return None
        return auth
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return None


def current_session(expected, peer):
    auth = active_auth()
    if auth and auth["id"] == expected["id"] and auth["client"] == peer:
        return auth
    return None


def authorized(header, auth):
    if not isinstance(header, str):
        return False
    scheme, sep, value = header.partition(" ")
    if not sep or scheme.lower() != "basic" or len(value) > 256:
        return False
    try:
        decoded = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error):
        return False
    username, sep, password = decoded.partition(b":")
    digest = hashlib.sha256(password).hexdigest()
    return bool(sep and hmac.compare_digest(username, USERNAME.encode("ascii"))
                and hmac.compare_digest(digest, auth["passwordHash"]))


def check_route(destination, wan):
    # The source rule in mgu-uplink selects its table, but require the result
    # to use the exact lease interface too; never fall back to another WAN.
    try:
        route = subprocess.run(
            ["ip", "-4", "route", "get", str(ipv4(destination)),
             "from", str(ipv4(wan["address"]))],
            capture_output=True, text=True, timeout=2, check=False,
        )
        device = re.search(r"\bdev\s+(\S+)", route.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise OSError("USB modem route is unavailable") from exc
    if route.returncode or not device or device[1] != wan["interface"]:
        raise OSError("Destination is not routed through the USB modem")


def skip_dns_name(packet, offset):
    while offset < len(packet):
        size = packet[offset]
        offset += 1
        if size == 0:
            return offset
        if size & 0xC0 == 0xC0:
            if offset < len(packet):
                return offset + 1
            break
        if size > 63:
            break
        offset += size
    raise OSError("Malformed DNS response")


def dns_answer(packet, txid, question):
    if (len(packet) < 12 + len(question) or packet[:2] != txid
            or not packet[2] & 0x80 or packet[2] & 0x02 or packet[3] & 0x0F
            or packet[12:12 + len(question)].lower() != question.lower()):
        raise OSError("Malformed DNS response")
    qdcount, ancount = struct.unpack_from("!HH", packet, 4)
    if qdcount != 1:
        raise OSError("Malformed DNS response")
    offset = 12 + len(question)
    addresses = []
    for _ in range(ancount):
        offset = skip_dns_name(packet, offset)
        rtype, rclass, _, length = struct.unpack_from("!HHIH", packet, offset)
        offset += 10
        end = offset + length
        if end > len(packet):
            raise OSError("Malformed DNS record")
        if rtype == 1 and rclass == 1 and length == 4:
            addresses.append(socket.inet_ntoa(packet[offset:end]))
        offset = end
    if not addresses:
        raise OSError("No IPv4 answer from USB modem DNS")
    # Don't create a tunnel if the answer contains a local/non-public address.
    for address in addresses:
        public_ipv4(address)
    return addresses[0]


def resolve_ipv4(host, wan):
    try:
        address = ipv4(host)
    except ValueError:
        pass
    else:
        return public_ipv4(address)
    question = b"".join(bytes((len(label),)) + label.encode("ascii") for label in host.split("."))
    question += b"\0\0\1\0\1"
    txid = os.urandom(2)
    query = txid + b"\1\0\0\1\0\0\0\0\0\0" + question
    for server in wan["dns"][:2]:
        try:
            server = str(ipv4(server))
            check_route(server, wan)
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as dns:
                dns.settimeout(2)
                dns.bind((wan["address"], 0))
                dns.connect((server, 53))
                dns.sendall(query)
                packet = dns.recv(4096)
            return dns_answer(packet, txid, question)
        except (OSError, struct.error):
            continue
    raise OSError("USB modem DNS did not return an IPv4 address")


def internet_connect(host, wan):
    address = resolve_ipv4(host, wan)
    check_route(address, wan)
    return socket.create_connection((address, 443), timeout=SOCKET_TIMEOUT,
                                    source_address=(wan["address"], 0))


def relay(left, right, live):
    left.settimeout(1)
    right.settimeout(1)
    upstream = {left: right, right: left}
    while live():
        ready, _, _ = select.select(list(upstream), [], [], STATUS_INTERVAL)
        for source in ready:
            data = source.recv(65536)
            if not data:
                # A peer may half-close its sending side and still need to
                # receive data from the other end.
                destination = upstream.pop(source)
                destination.shutdown(socket.SHUT_WR)
                if not upstream:
                    return
            elif live():
                upstream[source].sendall(data)
            else:
                return


class ConnectProxy(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "BMW-ENET"
    sys_version = ""
    timeout = SOCKET_TIMEOUT
    rbufsize = 0

    def log_message(self, _format, *_args):
        # Do not log request lines, auth information, or visited destinations.
        return

    def respond(self, code, authenticate=False):
        self.close_connection = True
        self.send_response(code)
        if authenticate:
            self.send_header("Proxy-Authenticate", 'Basic realm="BMW-ENET"')
        self.send_header("Connection", "close")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_CONNECT(self):
        peer = self.client_address[0]
        expected = self.server.authorization
        auth = current_session(expected, peer)
        if not auth:
            self.respond(403)
            return
        credentials = self.headers.get_all("Proxy-Authorization", [])
        if len(credentials) != 1 or not authorized(credentials[0], auth):
            self.respond(407, authenticate=True)
            return
        if self.headers.get("Transfer-Encoding") or self.headers.get("Content-Length") not in (None, "0"):
            self.respond(400)
            return
        try:
            host = split_target(self.path)
            upstream = internet_connect(host, auth["uplink"])
        except ValueError:
            self.respond(403)
            return
        except OSError:
            self.respond(502)
            return
        with upstream:
            if not current_session(expected, peer):
                self.respond(403)
                return
            self.close_connection = True
            self.send_response(200, "Connection Established")
            self.end_headers()
            try:
                relay(self.connection, upstream, lambda: current_session(expected, peer) is not None)
            except OSError:
                pass

    def do_GET(self):
        self.respond(405)

    do_HEAD = do_POST = do_GET


class ProxyServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 8

    def __init__(self, address, authorization):
        self.authorization = authorization
        self.slots = threading.BoundedSemaphore(MAX_TUNNELS)
        super().__init__(address, ConnectProxy)

    def verify_request(self, _request, client_address):
        return current_session(self.authorization, client_address[0]) is not None

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, _request, _client_address):
        # Normal disconnects and timeouts must not log client inputs.
        pass


def report(auth, listening, error):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8",
                                     dir=STATUS_PATH.parent, delete=False) as file:
        path = file.name
        try:
            json.dump({"id": auth["id"] if auth else None, "listening": listening,
                       "error": error, "generatedMono": time.monotonic()}, file)
            file.close()
            os.chmod(path, 0o644)
            os.replace(path, STATUS_PATH)
        finally:
            if os.path.exists(path):
                os.unlink(path)


def serve():
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    server = None
    try:
        while not stop.is_set():
            auth = active_auth()
            error = None
            if server and (not auth or auth["id"] != server.authorization["id"]
                           or auth["address"] != server.authorization["address"]):
                server.shutdown()
                server.server_close()
                server = None
            if auth and server is None:
                try:
                    server = ProxyServer((auth["address"], PORT), auth)
                    threading.Thread(target=server.serve_forever,
                                     kwargs={"poll_interval": STATUS_INTERVAL}, daemon=True).start()
                except OSError:
                    error = "Could not open HTTPS proxy on the ENET address"
            report(auth, server is not None, error)
            stop.wait(STATUS_INTERVAL if not error else 1)
    finally:
        if server:
            server.shutdown()
            server.server_close()
        report(None, False, None)


if __name__ == "__main__":
    serve()
