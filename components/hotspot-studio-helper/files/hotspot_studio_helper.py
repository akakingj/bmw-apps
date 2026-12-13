#!/usr/bin/env python3
"""Pair one laptop with the Huawei HTTPS proxy over the vehicle's ENET link.

The controller only reads vehicle/uplink topology and writes runtime state. It
does not configure routing, forwarding, firewall rules or a diagnosis relay.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import ipaddress
import json
import os
import re
import secrets
import selectors
import signal
import socket
import stat
import struct
import subprocess
import tempfile
import time

APP_NAME = "hotspot_studio"
DEPLOY_STATE = "/var/opt/mgu-deploy/state.json"
RUN_DIR = "/run/hotspot-studio"
SOCKET_FILE = os.path.join(RUN_DIR, "control.sock")
AUTH_FILE = os.path.join(RUN_DIR, "authorization.json")
PROXY_STATUS = "/run/hotspot-studio-proxy/status.json"
UPLINK_LEASE = "/run/mgu-uplink/lease.json"
UPLINK_STATUS = "/run/mgu-uplink/status.json"
PROXY_PORT = 3129
PROXY_UID = 65534
USERNAME = "bmw-enet"
PAIR_SECONDS = 3600
TICK = 1.0
STATUS_MAX_AGE = 4.0
CONTROL_TIMEOUT = 4.0
REQUEST_LIMIT = 4096
MAX_CONTROL_CLIENTS = 12

CAR_NETWORK = ipaddress.IPv4Network("192.168.68.0/22")
MIKROTIK = "192.168.68.250"
AWAY_MIN = ipaddress.IPv4Address("192.168.70.200")
AWAY_MAX = ipaddress.IPv4Address("192.168.70.220")
IFACE = re.compile(r"[A-Za-z0-9_.-]{1,15}")
ETHERNET = re.compile(r"(?:eth|eno|enp|ens|enx)[A-Za-z0-9_.-]{1,12}")
MAC = re.compile(r"(?:[0-9a-f]{2}:){5}[0-9a-f]{2}")
USB_MODEM_KINDS = frozenset({"usb", "usbecm"})


def ipv4(value):
    """Canonical unicast IPv4 literal, or None."""
    if not isinstance(value, str):
        return None
    try:
        addr = ipaddress.IPv4Address(value)
    except ValueError:
        return None
    if addr.is_unspecified or addr.is_loopback or addr.is_multicast or addr.is_reserved:
        return None
    return addr


def away_ip(value):
    addr = ipv4(value)
    return addr if addr and AWAY_MIN <= addr <= AWAY_MAX else None


def read_json(path, owner=None):
    """Read bounded JSON from a regular, non-symlink file."""
    flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(path, flags)
        with os.fdopen(fd, "r", encoding="utf-8") as stream:
            meta = os.fstat(stream.fileno())
            if (not stat.S_ISREG(meta.st_mode) or meta.st_size > 262144
                    or (owner is not None and
                        (meta.st_uid != owner or meta.st_mode & 0o022))):
                return {}
            result = json.loads(stream.read(262145))
        return result if isinstance(result, dict) else {}
    except (OSError, ValueError):
        return {}


def protected_directory(path):
    """Directories containing root-owned policy must not allow replacement."""
    try:
        meta = os.stat(path, follow_symlinks=False)
        return stat.S_ISDIR(meta.st_mode) and meta.st_uid == 0 and not meta.st_mode & 0o022
    except OSError:
        return False


def app_uid(path=None):
    path = path or DEPLOY_STATE
    if not protected_directory(os.path.dirname(path)):
        return None
    data = read_json(path, owner=0)
    apps = data.get("apps")
    app = apps.get(APP_NAME) if isinstance(apps, dict) else None
    uid = app.get("uid") if isinstance(app, dict) else None
    return uid if type(uid) is int and 0 < uid < 0xffffffff else None


def allowed_control(client):
    try:
        creds = client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
        _, uid, _ = struct.unpack("iII", creds)
    except (OSError, AttributeError, struct.error):
        return False
    return uid == 0 or uid == app_uid()


def atomic_json(path, value):
    fd, tmp = tempfile.mkstemp(prefix=".auth-", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, separators=(",", ":"), allow_nan=False)
            stream.write("\n")
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    finally:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass


def revoke_file(path=None):
    try:
        os.unlink(path or AUTH_FILE)
    except FileNotFoundError:
        pass


def ip_output(*args):
    try:
        result = subprocess.run(
            ["ip", *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, timeout=1.0, check=False,
        )
        return result.stdout if result.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def ipv4_interfaces(output):
    rows = []
    for line in output.splitlines():
        match = re.match(r"^\d+:\s+([^\s:@]+)(?:@\S+)?\s+inet\s+(\S+)", line)
        if not match:
            continue
        name, cidr = match.groups()
        try:
            iface = ipaddress.IPv4Interface(cidr)
        except ValueError:
            continue
        if IFACE.fullmatch(name) and ipv4(str(iface.ip)):
            rows.append({"name": name, "address": str(iface.ip), "network": iface.network})
    return rows


def direct_route(destination, output):
    lines = output.splitlines()
    fields = lines[0].split() if lines else []
    if not fields or fields[0] != destination or "via" in fields:
        return None
    try:
        interface = fields[fields.index("dev") + 1]
        source = ipv4(fields[fields.index("src") + 1])
    except (ValueError, IndexError):
        return None
    if not ETHERNET.fullmatch(interface) or not source or source not in CAR_NETWORK:
        return None
    return {"interface": interface, "address": str(source)}


def enet_interface(interfaces, route_output, uplink_name):
    route = direct_route(MIKROTIK, route_output)
    if not route or route["interface"] == uplink_name:
        return None
    connected = next((row for row in interfaces
                      if row["name"] == route["interface"] and
                      row["address"] == route["address"] and
                      ipaddress.IPv4Address(MIKROTIK) in row["network"]), None)
    if connected is None or any(
        ipaddress.IPv4Address(ip) not in connected["network"] for ip in (AWAY_MIN, AWAY_MAX)
    ):
        return None
    return {**route, "network": str(connected["network"])}


def enet_neighbors(output, interface, own_address):
    """Keep only complete unicast MAC entries for MikroTik fallback leases."""
    candidates = {}
    for line in output.splitlines():
        fields = line.split()
        if len(fields) != 6:
            continue
        ip, hw_type, flags, raw_mac, _, name = fields
        if name != interface or ip == own_address or not away_ip(ip):
            continue
        mac = raw_mac.lower()
        try:
            if int(hw_type, 16) != 1 or not (int(flags, 16) & 2):
                continue
        except ValueError:
            continue
        if (not MAC.fullmatch(mac) or mac == "00:00:00:00:00:00"
                or int(mac[:2], 16) & 1):
            continue
        candidates.setdefault(ip, set()).add(mac)
    return [
        {"ip": ip, "mac": next(iter(macs)), "interface": interface}
        for ip, macs in sorted(candidates.items(), key=lambda row: ipaddress.IPv4Address(row[0]))
        if len(macs) == 1
    ]


def lease_is_current(lease, wall_now):
    # mgu-uplink omits lease.json while offline. A positive advertised DHCP
    # duration provides an extra fail-closed check if its daemon stops.
    seconds = lease.get("leaseSeconds", 0)
    if type(seconds) is not int or seconds < 0:
        return False
    if not seconds:
        return True
    updated = lease.get("updated")
    if not isinstance(updated, str):
        return False
    try:
        at = datetime.datetime.fromisoformat(updated.replace("Z", "+00:00"))
        return at.tzinfo is not None and -15 <= wall_now - at.timestamp() < seconds
    except (ValueError, OSError, OverflowError):
        return False


def active_uplink(lease, status, interfaces, wall_now):
    device = status.get("device")
    interface = lease.get("interface")
    address = ipv4(lease.get("ip"))
    raw_dns = lease.get("dns")
    if (status.get("state") != "online" or not isinstance(device, dict)
            or device.get("kind") not in USB_MODEM_KINDS
            or not isinstance(interface, str) or not IFACE.fullmatch(interface)
            or not address or address.is_link_local
            or not isinstance(raw_dns, list)
            or not lease_is_current(lease, wall_now)):
        return None
    dns = []
    for item in raw_dns:
        resolver = ipv4(item)
        if resolver and str(resolver) not in dns:
            dns.append(str(resolver))
            if len(dns) == 4:
                break
    if not dns or not any(
        row["name"] == interface and row["address"] == str(address) for row in interfaces
    ):
        return None
    device_name = device.get("name")
    return {"interface": interface, "address": str(address),
            "dns": dns, "kind": device["kind"],
            "device": device_name[:160] if isinstance(device_name, str) else ""}


def topology():
    lease = read_json(UPLINK_LEASE, owner=0)
    status = read_json(UPLINK_STATUS, owner=0)
    interfaces = ipv4_interfaces(ip_output("-o", "-4", "address", "show"))
    enet = enet_interface(interfaces, ip_output("-4", "route", "get", MIKROTIK),
                          lease.get("interface"))
    if enet:
        try:
            with open("/proc/net/arp", "r", encoding="ascii") as stream:
                arp = stream.read(262144)
        except (OSError, UnicodeError):
            arp = ""
        enet["clients"] = enet_neighbors(arp, enet["interface"], enet["address"])
    return enet, active_uplink(lease, status, interfaces, time.time())



DIAG_AUTH_FILE = os.path.join(RUN_DIR, "diag-authorization.json")
DIAG_STATUS = "/run/hotspot-studio-diag/status.json"
DIAG_SECONDS = 12 * 60
PARK_HEARTBEAT = 5.0
DIAG_START_SECONDS = 3.0
DIAG_PORTS = (6801, 16801)
DISCOVERY_PORT = 6811
DISCOVERY_PROBE = b"\0\0\0\0\0\x11"
FACTORY_WIFI = "wlan_bridge"
VEHICLE_NETWORKS = (CAR_NETWORK, ipaddress.IPv4Network("169.254.0.0/16"))
FACTORY_NETWORK = ipaddress.IPv4Network("172.16.222.96/27")
VIN_PATTERN = re.compile(rb"BMWVIN[A-HJ-NPR-Z0-9]{17}(?:$|BMW|[^A-HJ-NPR-Z0-9])")


def read_arp():
    try:
        with open("/proc/net/arp", "r", encoding="ascii") as stream:
            return stream.read(262144)
    except (OSError, UnicodeError):
        return ""


def hotspot_laptops(arp, interface, network, own):
    candidates = {}
    for fields in (line.split() for line in arp.splitlines()):
        if len(fields) != 6 or fields[-1] != interface:
            continue
        ip, kind, flags, address, _, _ = fields
        ipaddr = ipv4(ip)
        mac = address.lower()
        if (not ipaddr or ipaddr not in network or ip == own
                or ipaddr in (network.network_address, network.broadcast_address)
                or not MAC.fullmatch(mac) or mac == "00:00:00:00:00:00"
                or int(mac[:2], 16) & 1):
            continue
        try:
            if int(kind, 16) != 1 or not (int(flags, 16) & 2):
                continue
        except ValueError:
            continue
        candidates.setdefault(ip, set()).add(mac)
    return [{"ip": ip, "mac": next(iter(macs)), "interface": interface}
            for ip, macs in sorted(candidates.items(), key=lambda row: ipv4(row[0]))
            if len(macs) == 1][:48]


def factory_wifi(interfaces, arp):
    matches = [row for row in interfaces if row["name"] == FACTORY_WIFI
               and row["network"] == FACTORY_NETWORK]
    if len(matches) != 1:
        return None
    local = matches[0]
    return {"address": local["address"], "interface": FACTORY_WIFI,
            "network": local["network"],
            "clients": hotspot_laptops(arp, FACTORY_WIFI, local["network"], local["address"])}


def routed_direct(destination, interface, source):
    output = ip_output("-4", "route", "get", destination)
    fields = output.splitlines()[0].split() if output.strip() else []
    try:
        return (fields[0] == destination and "via" not in fields
                and fields[fields.index("dev") + 1] == interface
                and fields[fields.index("src") + 1] == source)
    except (ValueError, IndexError):
        return False


def verified_identity(packet):
    if not 6 < len(packet) <= 512:
        return False
    size, control = struct.unpack_from("!IH", packet)
    if size != len(packet) - 6 or control != 0x11:
        return False
    return bool(VIN_PATTERN.search(packet[6:]))


def discover_wired_gateway(interfaces):
    # A single bounded discovery window, sourced only from the car's wired
    # ENET interface. The source IP and direct route must agree on every reply.
    rows = [row for row in interfaces if ETHERNET.fullmatch(row["name"])
            and any(row["network"].subnet_of(net) for net in VEHICLE_NETWORKS)
            and row["network"].prefixlen <= 30]
    if not rows or len(rows) > 2:
        raise ValueError("No unambiguous wired vehicle network is available.")
    found = {}
    for row in rows:
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
                if hasattr(socket, "SO_BINDTODEVICE"):
                    probe.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE,
                                     row["name"].encode("ascii") + b"\0")
                probe.bind((row["address"], 0))
                probe.sendto(DISCOVERY_PROBE, (str(row["network"].broadcast_address), DISCOVERY_PORT))
                deadline = time.monotonic() + 0.6
                for _ in range(8):
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    probe.settimeout(remaining)
                    try:
                        packet, (peer, port) = probe.recvfrom(513)
                    except socket.timeout:
                        break
                    address = ipv4(peer)
                    if (port == DISCOVERY_PORT and address and address in row["network"]
                            and address not in (row["network"].broadcast_address,
                                                row["network"].network_address)
                            and peer != row["address"] and verified_identity(packet)
                            and routed_direct(peer, row["name"], row["address"])):
                        found[(peer, row["name"], row["address"], packet)] = {
                            "gateway": peer, "vehicleInterface": row["name"],
                            "vehicleSource": row["address"], "identityHex": packet.hex()}
        except OSError:
            continue
    if len(found) != 1:
        raise ValueError("The MGU did not find exactly one BMW gateway on its wired side.")
    return next(iter(found.values()))


class FactoryDiagnostics:
    """One local on-screen Park grant; the separate relay is read-only."""
    def __init__(self):
        self.hotspot = None
        self.session = None
        self.notice = ""
        self.revoke()

    def revoke(self, reason=""):
        self.session = None
        self.notice = reason
        revoke_file(DIAG_AUTH_FILE)

    def publish(self, now):
        session = self.session
        keys = ("id", "address", "interface", "client", "clientMac", "expiresMono",
                "gateway", "vehicleSource", "vehicleInterface", "identityHex")
        data = {key: session[key] for key in keys}
        data["generatedMono"] = now
        data["expiresMono"] = min(session["expiresMono"], session["parkAt"] + PARK_HEARTBEAT)
        atomic_json(DIAG_AUTH_FILE, data)

    def reconcile(self, interfaces):
        self.hotspot = factory_wifi(interfaces, read_arp())
        session = self.session
        if not session:
            return
        now = time.monotonic()
        client = self.find_laptop(session["client"])
        if now >= session["expiresMono"]:
            self.revoke("The diagnostic session expired.")
        elif now - session["parkAt"] >= PARK_HEARTBEAT:
            self.revoke("Park confirmation expired. Open Diagnostics to reconnect.")
        elif not self.hotspot or self.hotspot["address"] != session["address"]:
            self.revoke("The factory hotspot address changed.")
        elif not client or client["mac"] != session["clientMac"]:
            self.revoke("The paired laptop left the factory hotspot or changed address.")
        elif not routed_direct(client["ip"], session["interface"], session["address"]):
            self.revoke("The laptop is no longer directly on the hotspot.")
        elif not routed_direct(session["gateway"], session["vehicleInterface"], session["vehicleSource"]):
            self.revoke("The vehicle gateway route changed.")
        else:
            # Route checks can take time; re-evaluate the deadline before refreshing auth.
            now = time.monotonic()
            listener = self.worker_report(now)
            owns_listener = listener.get("id") == session["id"]
            if now >= session["expiresMono"] or now - session["parkAt"] >= PARK_HEARTBEAT:
                self.revoke("The diagnostic session authorization expired.")
            elif owns_listener and isinstance(listener.get("error"), str) and listener["error"]:
                self.revoke(listener["error"][:200])
            elif now >= session["startedAt"] + DIAG_START_SECONDS and not (
                    owns_listener and listener.get("listening") is True
                    and listener.get("port") in DIAG_PORTS):
                self.revoke("The diagnostics listener did not start or stopped responding.")
            else:
                self.publish(now)

    def find_laptop(self, ip):
        return next((row for row in (self.hotspot or {}).get("clients", ())
                     if row["ip"] == ip), None)

    def start(self, client_ip, client_mac, parked):
        if parked is not True:
            raise ValueError("Fresh Park and stationary readings are required.")
        interfaces = ipv4_interfaces(ip_output("-o", "-4", "address", "show"))
        self.hotspot = factory_wifi(interfaces, read_arp())
        client = self.find_laptop(client_ip)
        if (not self.hotspot or not client or not isinstance(client_mac, str)
                or client["mac"] != client_mac.lower() or not routed_direct(
                    client["ip"], FACTORY_WIFI, self.hotspot["address"])):
            raise ValueError("Select a laptop directly connected to the BMW hotspot.")
        if not self.worker_report(time.monotonic()):
            raise ValueError("The diagnostics service is not running. Restart iDrive after updating the helper.")
        self.revoke()
        now = time.monotonic()
        gateway = discover_wired_gateway(interfaces)
        if time.monotonic() - now >= PARK_HEARTBEAT:
            raise ValueError("The Park confirmation expired during gateway identification.")
        started = time.monotonic()
        self.session = {
            "id": secrets.token_hex(16),
            "address": self.hotspot["address"], "interface": FACTORY_WIFI,
            "client": client["ip"], "clientMac": client["mac"],
            "expiresAt": time.time() + DIAG_SECONDS, "expiresMono": now + DIAG_SECONDS,
            "parkAt": now, "startedAt": started, **gateway,
        }
        try:
            self.publish(time.monotonic())
        except OSError:
            self.revoke("Could not start the diagnostic listener.")
            raise

    def heartbeat(self, parked):
        if not self.session:
            return
        now = time.monotonic()
        if parked is not True:
            self.revoke("Park or stationary confirmation ended.")
        elif now - self.session["parkAt"] >= PARK_HEARTBEAT or now >= self.session["expiresMono"]:
            self.revoke("The diagnostic session authorization expired.")
        else:
            self.session["parkAt"] = now

    def worker_report(self, now):
        listener = read_json(DIAG_STATUS, owner=PROXY_UID)
        stamp = listener.get("generatedMono")
        if type(stamp) in (float, int) and 0 <= now - stamp <= STATUS_MAX_AGE and "port" in listener:
            return listener
        return {}

    def state(self):
        session = self.session
        now = time.monotonic()
        listener = self.worker_report(now)
        live = bool(session and listener.get("id") == session["id"])
        error = listener.get("error") if live else None
        port = listener.get("port") if live and listener.get("listening") is True else None
        port = port if port in DIAG_PORTS else None
        local = self.hotspot or {}
        return {"address": local.get("address", ""), "interface": local.get("interface", ""),
                "clients": local.get("clients", []), "active": bool(session),
                "client": session["client"] if session else "",
                "expiresAt": session["expiresAt"] if session else 0,
                "listening": port is not None, "port": port, "workerReady": bool(listener),
                "error": self.notice or (error[:200] if isinstance(error, str) else None)
                         or (None if self.hotspot else "Turn on the BMW built-in hotspot.")}


class Gateway:
    def __init__(self):
        self.enet = None
        self.uplink = None
        self.session = None
        self.notice = ""
        self.factory = FactoryDiagnostics()
        self.revoke()

    def revoke(self, reason=""):
        self.session = None
        self.notice = reason
        revoke_file()

    def client_route_matches(self, ip):
        route = direct_route(ip, ip_output("-4", "route", "get", ip))
        return bool(self.enet and route and route["address"] == self.enet["address"]
                    and route["interface"] == self.enet["interface"])

    def current_client(self, ip):
        return next((row for row in (self.enet or {}).get("clients", [])
                     if row["ip"] == ip), None)

    def publish(self, now):
        session = self.session
        atomic_json(AUTH_FILE, {
            "id": session["id"], "passwordHash": session["passwordHash"],
            "address": session["address"], "interface": session["interface"],
            "client": session["client"], "clientMac": session["clientMac"],
            "generatedMono": now, "expiresMono": session["expiresMono"],
            "uplink": {key: session["uplink"][key] for key in ("interface", "address", "dns")},
        })

    def reconcile(self):
        self.enet, self.uplink = topology()
        self.factory.reconcile(ipv4_interfaces(ip_output("-o", "-4", "address", "show")))
        session = self.session
        if not session:
            return
        now = time.monotonic()
        client = self.current_client(session["client"])
        if now >= session["expiresMono"]:
            self.revoke("The Huawei session expired.")
        elif not self.enet or any(self.enet[key] != session[key]
                                  for key in ("address", "interface", "network")):
            self.revoke("The vehicle's ENET route changed.")
        elif not client or client["mac"] != session["clientMac"]:
            self.revoke("The paired laptop is no longer on the same ENET address.")
        elif self.uplink != session["uplink"]:
            self.revoke("The Huawei uplink changed or went offline.")
        elif not self.client_route_matches(session["client"]):
            self.revoke("The paired laptop's ENET route changed.")
        else:
            now = time.monotonic()
            if now >= session["expiresMono"]:
                self.revoke("The Huawei session expired.")
            else:
                self.publish(now)

    def proxy_status(self):
        session = self.session
        status = read_json(PROXY_STATUS, owner=PROXY_UID) if session else {}
        timestamp = status.get("generatedMono")
        now = time.monotonic()
        if (not session or status.get("id") != session["id"]
                or type(timestamp) not in (int, float)
                or not now - STATUS_MAX_AGE <= timestamp <= now):
            return False, ""
        error = status.get("error")
        return status.get("listening") is True, error[:250] if isinstance(error, str) else ""

    def state(self):
        session = self.session
        listening, proxy_error = self.proxy_status()
        error = self.notice or proxy_error
        if not error and not self.enet:
            error = "A direct MikroTik route on the vehicle's ENET interface was not found."
        if not error and not self.uplink:
            error = "An online USB modem with an IPv4 lease and DNS was not found."
        return {
            "factoryDiag": self.factory.state(),
            "enet": self.enet or {"address": "", "interface": "", "clients": []},
            "uplink": ({**self.uplink, "state": "online"} if self.uplink else
                       {"state": "offline", "interface": "", "address": "", "device": "", "dns": []}),
            "proxy": {
                "active": bool(session), "listening": listening,
                "address": (self.enet or {}).get("address", ""), "port": PROXY_PORT,
                "client": session["client"] if session else "",
                "expiresAt": session["expiresAt"] if session else 0,
                "error": proxy_error or None,
            },
            "error": error or None,
        }

    def start(self, client_ip):
        if not away_ip(client_ip):
            raise ValueError("Select a laptop with a BMW-ENET fallback DHCP address.")
        self.reconcile()
        if not self.enet:
            raise ValueError("The MikroTik must be directly reachable on vehicle ENET.")
        if not self.uplink:
            raise ValueError("The USB modem must be online before pairing.")
        client = self.current_client(client_ip)
        if not client or not self.client_route_matches(client_ip):
            raise ValueError("No complete ENET neighbor was found for that laptop.")
        password = secrets.token_urlsafe(16)
        now = time.monotonic()
        self.session = {
            "id": secrets.token_hex(16),
            "passwordHash": hashlib.sha256(password.encode("ascii")).hexdigest(),
            "client": client_ip, "clientMac": client["mac"],
            "expiresMono": now + PAIR_SECONDS, "expiresAt": time.time() + PAIR_SECONDS,
            "uplink": self.uplink,
            **{key: self.enet[key] for key in ("address", "interface", "network")},
        }
        try:
            self.publish(now)
        except OSError:
            self.revoke("Could not write the proxy authorization.")
            raise
        self.notice = ""
        return {"ok": True, "state": self.state(),
                "credentials": {"username": USERNAME, "password": password}}

    def handle(self, request):
        if not isinstance(request, dict):
            raise ValueError("Expected a JSON object.")
        action = request.get("action")
        if action == "start":
            return self.start(request.get("client"))
        if action == "stop":
            self.revoke()
        elif action == "diag-start":
            self.factory.start(request.get("client"), request.get("clientMac"),
                               request.get("parked"))
        elif action == "diag-stop":
            self.factory.revoke()
        elif action == "diag-heartbeat":
            self.factory.heartbeat(request.get("parked"))
        elif action != "status":
            raise ValueError("Unknown Hotspot Studio action.")
        return {"ok": True, "state": self.state()}


def unlink_control_socket():
    try:
        meta = os.lstat(SOCKET_FILE)
        if not stat.S_ISSOCK(meta.st_mode) or meta.st_uid != 0:
            raise RuntimeError("Unexpected entry at the Hotspot Studio control socket.")
        os.unlink(SOCKET_FILE)
    except FileNotFoundError:
        pass


def serve():
    os.makedirs(RUN_DIR, mode=0o755, exist_ok=True)
    if not protected_directory(RUN_DIR):
        raise RuntimeError("Hotspot Studio runtime directory is not protected.")
    gateway = Gateway()
    unlink_control_socket()
    selector = selectors.DefaultSelector()
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    clients = {}
    stopping = False

    def request_stop(_signo, _frame):
        nonlocal stopping
        stopping = True

    def close_client(client):
        selector.unregister(client)
        client.close()
        del clients[client]

    def respond(client, reply):
        clients[client]["response"] = json.dumps(reply, separators=(",", ":")).encode() + b"\n"
        selector.modify(client, selectors.EVENT_WRITE)

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    try:
        server.setblocking(False)
        server.bind(SOCKET_FILE)
        os.chmod(SOCKET_FILE, 0o660)
        server.listen(MAX_CONTROL_CLIENTS)
        selector.register(server, selectors.EVENT_READ)
        next_tick = 0.0
        while not stopping:
            now = time.monotonic()
            if now >= next_tick:
                gateway.reconcile()
                next_tick = time.monotonic() + TICK
            for client in tuple(clients):
                if time.monotonic() >= clients[client]["until"]:
                    close_client(client)
            for key, mask in selector.select(0.25):
                client = key.fileobj
                if client is server:
                    try:
                        peer, _ = server.accept()
                    except BlockingIOError:
                        continue
                    if len(clients) >= MAX_CONTROL_CLIENTS:
                        peer.close()
                        continue
                    peer.setblocking(False)
                    clients[peer] = {"pending": bytearray(), "until": time.monotonic() + CONTROL_TIMEOUT}
                    selector.register(peer, selectors.EVENT_READ)
                    continue
                try:
                    record = clients[client]
                    if mask & selectors.EVENT_WRITE:
                        sent = client.send(record["response"])
                        record["response"] = record["response"][sent:]
                        if not sent or not record["response"]:
                            close_client(client)
                        continue
                    data = client.recv(REQUEST_LIMIT + 1)
                    if not data:
                        close_client(client)
                        continue
                    record["pending"].extend(data)
                    pending = record["pending"]
                    if len(pending) > REQUEST_LIMIT:
                        respond(client, {"ok": False, "error": "Control request is too large."})
                    elif b"\n" in pending:
                        if not allowed_control(client):
                            respond(client, {"ok": False, "error": "Control client is not authorized."})
                            continue
                        line, _, extra = pending.partition(b"\n")
                        if extra.strip():
                            respond(client, {"ok": False, "error": "Send one request per connection."})
                            continue
                        try:
                            message = json.loads(line.decode("utf-8"))
                        except (ValueError, RecursionError):
                            respond(client, {"ok": False, "error": "Malformed request JSON."})
                            continue
                        try:
                            reply = gateway.handle(message)
                        except ValueError as exc:
                            reply = {"ok": False, "error": str(exc), "state": gateway.state()}
                        except OSError:
                            reply = {"ok": False, "error": "Could not update proxy runtime state."}
                        respond(client, reply)
                except BlockingIOError:
                    continue
                except OSError:
                    close_client(client)
    finally:
        try:
            try:
                gateway.revoke()
            finally:
                gateway.factory.revoke()
        finally:
            selector.close()
            for client in clients:
                client.close()
            server.close()
            unlink_control_socket()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--serve", action="store_true")
    action.add_argument("--cleanup", action="store_true")
    args = parser.parse_args()
    if args.cleanup:
        if protected_directory(RUN_DIR):
            revoke_file()
            revoke_file(DIAG_AUTH_FILE)
    else:
        serve()


if __name__ == "__main__":
    main()
