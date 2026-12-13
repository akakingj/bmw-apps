#!/usr/bin/env python3
"""Pair-scoped, read-only HSFZ access on the BMW factory hotspot.

This deliberately accepts only a small VIN, ECU identification and fault-read
subset. There is no generic TCP/UDP forwarding or access to coding functions.
Unicast discovery returns only the gateway identity verified by the controller.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import errno
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import select
import signal
import socket
import stat
import struct
import subprocess
import tempfile
import threading
import time

AUTH_PATH = Path("/run/hotspot-studio/diag-authorization.json")
STATUS_PATH = Path("/run/hotspot-studio-diag/status.json")
FACTORY_NET = ipaddress.IPv4Network("172.16.222.96/27")
VEHICLE_NETS = tuple(map(ipaddress.IPv4Network, ("192.168.68.0/22", "169.254.0.0/16")))
FACTORY_IFACE = "wlan_bridge"
TCP_PORT, DISCOVERY_PORT = 6801, 6811
FALLBACK_TCP_PORT = 16801
HEADER = struct.Struct("!IH")
DIAGNOSTIC, ACK, IDENT = 0x01, 0x02, 0x11
TESTER = 0xF4
FUNCTIONAL = 0xDF
IDENT_REQUEST = HEADER.pack(0, IDENT)
VIN_DID = b"\xf1\x90"
IDENT_DIDS = frozenset({
    b"\xf1\x01",  # BMW software version key
    b"\xf1\x80", b"\xf1\x81", b"\xf1\x82",  # boot, application and data IDs
    b"\xf1\x87", b"\xf1\x88", b"\xf1\x89", b"\xf1\x8a",
    b"\xf1\x8c", VIN_DID, b"\xf1\x91", b"\xf1\x92", b"\xf1\x93",
    b"\xf1\x94", b"\xf1\x95", b"\xf1\x97",  # standardized ECU identification
})
AUTH_AGE = 5.0
POLL = 0.20
MAX_REQUEST = 24
MAX_RESPONSE = 8192
MAX_RESPONSES_PER_REQUEST = 10
MAX_REQUESTS_PER_CONNECTION = 512
CLIENT_IDLE = 12.0
FRAME_TIMEOUT = 2.0
REPLY_TIMEOUT = 4.0
MIN_REQUEST_SPACING = 0.07
IDENT_VIN = re.compile(rb"BMWVIN([A-HJ-NPR-Z0-9]{17})")
MAC = re.compile(r"(?:[a-f0-9]{2}:){5}[a-f0-9]{2}\Z", re.I)
IFACE = re.compile(r"(?:eth|eno|enp|ens|enx)[a-zA-Z0-9_.-]{1,12}\Z")


class Rejected(ValueError):
    """Malformed or unsafe frame. End the connection."""


class Closed(ConnectionError):
    """Either socket, the authorization or a bounded wait expired."""


@dataclass(frozen=True)
class Authorization:
    session: str
    address: str
    interface: str
    client: str
    client_mac: str
    # Renewing the same on-screen grant must not tear down the TCP connection.
    expires: float = field(compare=False)
    gateway: str
    vehicle_source: str
    vehicle_interface: str
    identity: bytes

    @property
    def vin(self):
        return IDENT_VIN.search(self.identity[HEADER.size:])[1]


def is_host(address, subnet):
    return address in subnet and address not in (subnet.network_address, subnet.broadcast_address)


def decode_identity(identity_hex):
    if not isinstance(identity_hex, str) or not re.fullmatch(r"[a-fA-F0-9]{14,1024}", identity_hex):
        raise ValueError("Invalid vehicle identification data")
    identity = bytes.fromhex(identity_hex)
    size, control = HEADER.unpack_from(identity)
    if size != len(identity) - HEADER.size or control != IDENT or not IDENT_VIN.search(identity[HEADER.size:]):
        raise ValueError("Invalid vehicle identification response")
    return identity


def decode_authorization(raw, now):
    if not isinstance(raw, dict):
        return None
    try:
        session_id = raw["id"]
        stamp, expires = raw["generatedMono"], raw["expiresMono"]
        station, nic, mac = raw["client"], raw["interface"], raw["clientMac"]
        ips = [raw[key] for key in ("address", "client", "gateway", "vehicleSource")]
        if not all(isinstance(item, str) for item in ips):
            return None
        address, peer, gateway, vehicle_source = map(ipaddress.IPv4Address, ips)
        vehicle_interface = raw["vehicleInterface"]
        if not (
            isinstance(session_id, str)
            and re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", session_id)
            and type(stamp) in (float, int) and type(expires) in (float, int)
            and math.isfinite(stamp) and math.isfinite(expires)
            and 0 <= now - stamp <= AUTH_AGE and now < expires
            and nic == FACTORY_IFACE
            and isinstance(station, str)
            and isinstance(mac, str) and MAC.fullmatch(mac)
            and int(mac[:2], 16) & 1 == 0 and mac != "00:00:00:00:00:00"
            and peer != address and is_host(peer, FACTORY_NET) and is_host(address, FACTORY_NET)
            and gateway != vehicle_source
            and any(is_host(gateway, net) and is_host(vehicle_source, net) for net in VEHICLE_NETS)
            and isinstance(vehicle_interface, str) and IFACE.fullmatch(vehicle_interface)
        ):
            return None
        identity = decode_identity(raw["identityHex"])
    except (ValueError, KeyError, TypeError, OverflowError, struct.error):
        return None
    return Authorization(session_id, str(address), nic, str(peer), mac.lower(),
                         float(expires), str(gateway), str(vehicle_source), vehicle_interface, identity)


def active_authorization(path=None, now=None):
    if path is None:
        path = AUTH_PATH
    if now is None:
        now = time.monotonic()
    try:
        # The controller atomically installs a root-owned regular file. Do not
        # wait on a FIFO or follow a replaced path when authorization is read.
        flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0)
        with os.fdopen(os.open(path, flags), encoding="utf-8") as file:
            st = os.fstat(file.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_size > 8192:
                return None
            if os.name == "posix" and (st.st_uid != 0 or st.st_mode & 0o022):
                return None
            raw = json.loads(file.read(8193))
        return decode_authorization(raw, now)
    except (OSError, ValueError, UnicodeError, RecursionError):
        return None


def frame(control, body):
    return HEADER.pack(len(body), control) + body


def encode_request(body):
    """Classify a full laptop request before connecting to the car."""
    if len(body) < 3 or body[0] != TESTER:
        raise Rejected("Invalid HSFZ tester or message")
    target, payload = body[1], body[2:]
    if not 1 <= target <= 0xEF:
        raise Rejected("Invalid HSFZ target")
    service = payload[0]
    if target == FUNCTIONAL:
        # Avoid forwarding requests that fan out across the vehicle. Only a
        # narrowly defined VIN read may use the functional identity address.
        return payload == b"\x22" + VIN_DID
    if service == 0x22:
        return len(payload) == 3 and payload[1:] in IDENT_DIDS
    if service == 0x19 and len(payload) >= 2:
        # Count, list or supported faults only. No fault-clear or snapshot jobs.
        return (len(payload) == 3 and payload[1] in (0x01, 0x02)) or payload == b"\x19\x0a"
    return False


def filtered_reply(request, body, expected_vin):
    """Accept only a read response attributable to the outstanding request."""
    if len(body) < 3 or body[1] != TESTER:
        raise Rejected("Invalid response route")
    _, target, service, *requested = request
    if target != FUNCTIONAL and body[0] != target:
        raise Rejected("Unmatched response ECU")
    if target == FUNCTIONAL and not 1 <= body[0] <= 0xEF:
        raise Rejected("Invalid functional response ECU")
    result = body[2:]
    if result[0] == 0x7F:
        if len(result) != 3 or result[1] != service:
            raise Rejected("Unmatched negative response")
        return result[2] == 0x78
    if service == 0x22:
        if len(result) <= 3 or result[:3] != bytes([0x62, *requested]):
            raise Rejected("Unmatched identification response")
        if bytes(requested) == VIN_DID and result[3:] != expected_vin:
            raise Rejected("Vehicle identity changed")
    elif service == 0x19:
        if len(result) < 3 or result[:2] != bytes([0x59, requested[0]]):
            raise Rejected("Unmatched fault response")
    else:
        raise Rejected("Unexpected read service")
    return False


def checked_ack(request, body):
    if len(body) < 2:
        raise Rejected("Short HSFZ acknowledgment")
    # HSFZ may echo a prefix of the request. Require the exact addresses and
    # bytes of that request rather than passing unclassified control traffic.
    if not (request.startswith(body) or (request[:2][::-1] + request[2:]).startswith(body)):
        raise Rejected("Unmatched HSFZ acknowledgment")


def recv_exact(sock, count, deadline, live):
    result = bytearray()
    while len(result) < count:
        if not live():
            raise Closed("Pairing ended")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise Closed("Read timed out")
        if not select.select([sock], [], [], min(POLL, remaining))[0]:
            continue
        chunk = sock.recv(count - len(result))
        if not chunk:
            raise Closed("Socket closed")
        result.extend(chunk)
    return bytes(result)


def read_frame(sock, max_payload, deadline, live):
    size, control = HEADER.unpack(recv_exact(sock, HEADER.size, deadline, live))
    if not 2 <= size <= max_payload:
        raise Rejected("Invalid HSFZ body length")
    return control, recv_exact(sock, size, min(deadline, time.monotonic() + FRAME_TIMEOUT), live)


def send(sock, data, live):
    if not live():
        raise Closed("Pairing ended")
    sock.sendall(data)


def inspect_vehicle_route(auth):
    result = subprocess.run(
        ["ip", "-4", "route", "get", auth.gateway, "from", auth.vehicle_source],
        capture_output=True, text=True, timeout=1.5, check=False,
    )
    lines = result.stdout.splitlines()
    fields = lines[0].split() if lines else []
    if (result.returncode != 0 or not fields or fields[0] != auth.gateway
            or "via" in fields or "dev" not in fields
            or fields.index("dev") + 1 >= len(fields)
            or fields[fields.index("dev") + 1] != auth.vehicle_interface):
        raise Closed("Verified direct vehicle route changed")


def connect_vehicle(auth):
    inspect_vehicle_route(auth)
    sock = socket.create_connection((auth.gateway, TCP_PORT), timeout=1.5,
                                    source_address=(auth.vehicle_source, 0))
    sock.settimeout(0.7)
    return sock


def local_denial(sock, request, live):
    # This local ACK confirms receipt by the read-only app, not acceptance by
    # the car. Never write denied service bytes to an upstream socket.
    send(sock, frame(ACK, request[:7]), live)
    code = 0x31 if request[2] in (0x19, 0x22) else 0x11
    send(sock, frame(DIAGNOSTIC, request[:2][::-1] + bytes((0x7F, request[2], code))), live)


def exchange(laptop, vehicle, request, expected_vin, live):
    send(vehicle, frame(DIAGNOSTIC, request), live)
    deadline = time.monotonic() + REPLY_TIMEOUT
    for _ in range(MAX_RESPONSES_PER_REQUEST):
        control, reply = read_frame(vehicle, MAX_RESPONSE, deadline, live)
        if control == ACK:
            checked_ack(request, reply)
            send(laptop, frame(ACK, reply), live)
        elif control == DIAGNOSTIC:
            pending = filtered_reply(request, reply, expected_vin)
            send(laptop, frame(DIAGNOSTIC, reply), live)
            if not pending:
                return
        else:
            raise Rejected("Unexpected upstream HSFZ control word")
    raise Rejected("Too many responses")


def serve_client(laptop, auth, live):
    vehicle = None
    try:
        with laptop:
            laptop.settimeout(0.7)
            next_request = 0.0
            for _ in range(MAX_REQUESTS_PER_CONNECTION):
                control, request = read_frame(laptop, MAX_REQUEST, time.monotonic() + CLIENT_IDLE, live)
                if control != DIAGNOSTIC:
                    raise Rejected("Unsupported HSFZ control word")
                allowed = encode_request(request)
                if not live():
                    return
                delay = next_request - time.monotonic()
                if delay > 0:
                    time.sleep(delay)
                next_request = time.monotonic() + MIN_REQUEST_SPACING
                if allowed:
                    if not live():
                        return
                    if vehicle is None:
                        vehicle = connect_vehicle(auth)
                    exchange(laptop, vehicle, request, auth.vin, live)
                else:
                    local_denial(laptop, request, live)
    except (OSError, Rejected, subprocess.SubprocessError):
        # Do not log VINs or diagnostic contents. The client sees the close.
        pass
    finally:
        if vehicle is not None:
            vehicle.close()


def discovery_reply(data, peer, auth, live):
    if data == IDENT_REQUEST and peer == auth.client and live():
        return auth.identity
    return None


def report(auth, port, error):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=STATUS_PATH.parent,
                                     delete=False) as file:
        temporary = Path(file.name)
        try:
            json.dump({"id": auth.session if auth else None, "listening": port is not None, "port": port,
                       "error": error, "generatedMono": time.monotonic()}, file)
            file.close()
            os.chmod(temporary, 0o644)
            os.replace(temporary, STATUS_PATH)
        finally:
            temporary.unlink(missing_ok=True)


def open_diagnostic_socket(address):
    """Keep 6801 when free; never replace or share a listener owned by another service."""
    for port in (TCP_PORT, FALLBACK_TCP_PORT):
        tcp = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            tcp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            tcp.bind((address, port))
            tcp.listen(2)
            tcp.setblocking(False)
            return tcp, port
        except OSError as exc:
            tcp.close()
            if port != TCP_PORT or exc.errno != errno.EADDRINUSE:
                raise


def bind_error(exc):
    return {
        errno.EADDRINUSE: "Diagnostics ports 6801 and 16801 are both in use.",
        errno.EADDRNOTAVAIL: "The BMW hotspot address is no longer available.",
        errno.EACCES: "The MGU denied permission to open the diagnostics port.",
        errno.EPERM: "The MGU denied permission to open the diagnostics port.",
    }.get(exc.errno, "Cannot open the diagnostics listener (socket error %s)." %
          (exc.errno if type(exc.errno) is int else "unknown"))


class PairedListener:
    def __init__(self, auth):
        self.auth = auth
        self.tcp, self.port = open_diagnostic_socket(auth.address)
        self.udp = None
        self.worker = None
        self.last_discovery = 0.0
        self.closed = False
        # The discovery packet cannot tell clients to use a different TCP port.
        if self.port != TCP_PORT:
            return
        try:
            udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            try:
                udp.bind((auth.address, DISCOVERY_PORT))
                udp.setblocking(False)
                self.udp = udp
            except OSError:
                # A firmware-owned discovery socket must not prevent manual
                # ISTA TCP targeting. Only advertise optional unicast support
                # when our socket can be bound without stealing another one.
                udp.close()
        except OSError:
            self.close()
            raise

    def live(self):
        return not self.closed and active_authorization() == self.auth

    def poll(self):
        sockets = [self.tcp] + ([self.udp] if self.udp else [])
        ready, _, _ = select.select(sockets, [], [], POLL)
        if self.tcp in ready:
            laptop, peer = self.tcp.accept()
            if peer[0] != self.auth.client or not self.live() or (self.worker and self.worker.is_alive()):
                laptop.close()
            else:
                self.worker = threading.Thread(target=serve_client,
                                               args=(laptop, self.auth, self.live), daemon=True)
                self.worker.start()
        if self.udp in ready:
            data, peer = self.udp.recvfrom(HEADER.size + 1)
            now = time.monotonic()
            if now - self.last_discovery >= 0.25:
                reply = discovery_reply(data, peer[0], self.auth, self.live)
                if reply is not None:
                    self.udp.sendto(reply, peer)
                    self.last_discovery = now

    def close(self):
        self.closed = True
        self.tcp.close()
        if self.udp:
            self.udp.close()


def main():
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    listener = None
    try:
        while not stop.is_set():
            auth = active_authorization()
            if listener and listener.auth != auth:
                listener.close()
                listener = None
            error = None
            if auth and listener is None:
                try:
                    listener = PairedListener(auth)
                except OSError as exc:
                    error = bind_error(exc)
            report(auth, listener.port if listener else None, error)
            if listener:
                try:
                    listener.poll()
                except OSError:
                    listener.close()
                    listener = None
            else:
                stop.wait(POLL if error is None else 0.6)
    finally:
        if listener:
            listener.close()
        report(None, None, None)


if __name__ == "__main__":
    main()
