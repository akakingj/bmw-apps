"""Offline checks for the finite factory-hotspot HSFZ read path."""
import importlib.util
import errno
from pathlib import Path
import socket
import sys
import threading
import time
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "components/hotspot-studio-helper/files/hotspot_studio_diag.py"
SPEC = importlib.util.spec_from_file_location("hotspot_factory_diag", SCRIPT)
diag = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = diag
SPEC.loader.exec_module(diag)

VIN = b"WBA00000000000001"
IDENTITY = diag.frame(diag.IDENT, b"\x00DIAGADR10BMWMAC001122334455BMWVIN" + VIN)
VIN_REQUEST = b"\xf4\x10\x22\xf1\x90"
VIN_RESPONSE = b"\x10\xf4\x62\xf1\x90" + VIN
FAULT_REQUEST = b"\xf4\x12\x19\x02\x0c"
FAULT_RESPONSE = b"\x12\xf4\x59\x02\xff"


def authorization(now=None, **changes):
    if now is None:
        now = time.monotonic()
    fields = {
        "id": "test-session", "address": "172.16.222.97", "interface": "wlan_bridge",
        "client": "172.16.222.99", "clientMac": "02:00:00:00:00:01",
        "generatedMono": now, "expiresMono": now + 60.0, "gateway": "192.168.68.104",
        "vehicleSource": "192.168.68.100", "vehicleInterface": "eth0",
        "identityHex": IDENTITY.hex(),
    }
    fields.update(changes)
    return fields


def auth():
    now = time.monotonic()
    return diag.decode_authorization(authorization(now), now)


def read(sock):
    # The mock streams are local. Bound test waits to avoid a broken daemon
    # hanging the runner.
    return diag.read_frame(sock, diag.MAX_RESPONSE, time.monotonic() + 2, lambda: True)


class AuthorizationChecks(unittest.TestCase):
    def test_require_exact_interfaces_direct_subnets_peer_and_fresh_identity(self):
        now = time.monotonic()
        valid = diag.decode_authorization(authorization(now), now)
        self.assertEqual(valid.identity, IDENTITY)
        self.assertEqual(valid.address, "172.16.222.97")
        for bad in (
            {"generatedMono": now - diag.AUTH_AGE - 0.1},
            {"expiresMono": now}, {"generatedMono": 10**3000}, {"client": "172.16.222.97"},
            {"client": "172.16.222.127"}, {"client": "192.168.68.123"},
            {"interface": "eth0"}, {"identityHex": b"not_ident".hex()},
            {"gateway": "8.8.8.8"}, {"vehicleSource": "172.16.222.97"},
            {"clientMac": "ff:ff:ff:ff:ff:ff"},
        ):
            with self.subTest(bad=bad):
                self.assertIsNone(diag.decode_authorization(authorization(now, **bad), now))
        self.assertIsNotNone(diag.decode_authorization(
            authorization(now, gateway="169.254.2.3", vehicleSource="169.254.2.4"), now))

    def test_discovery_responds_using_only_cached_identity_to_exact_request(self):
        a = auth()
        self.assertEqual(diag.discovery_reply(diag.IDENT_REQUEST, a.client, a,
                                              lambda: True), IDENTITY)
        for packet, peer, alive in (
            (diag.IDENT_REQUEST + b"\x00", a.client, True),
            (diag.HEADER.pack(0, 0x10), a.client, True),
            (diag.IDENT_REQUEST, "172.16.222.98", True),
            (diag.IDENT_REQUEST, a.client, False),
        ):
            with self.subTest(packet=packet, peer=peer, alive=alive):
                self.assertIsNone(diag.discovery_reply(packet, peer, a, lambda: alive))

    def test_bind_verified_vehicle_source_and_reject_route_change(self):
        a = auth()
        route_ok = mock.Mock(returncode=0, stdout=f"{a.gateway} from {a.vehicle_source} dev eth0\n")
        route_bad = mock.Mock(returncode=0, stdout=f"{a.gateway} via 192.168.68.1 dev eth0\n")
        with mock.patch.object(diag.subprocess, "run", side_effect=[route_ok, route_bad]) as route, \
             mock.patch.object(diag.socket, "create_connection") as connect:
            diag.connect_vehicle(a)
            self.assertEqual(route.call_args.args[0],
                             ["ip", "-4", "route", "get", a.gateway, "from", a.vehicle_source])
            connect.assert_called_once_with((a.gateway, diag.TCP_PORT), timeout=1.5,
                                            source_address=(a.vehicle_source, 0))
            with self.assertRaises(diag.Closed):
                diag.connect_vehicle(a)
            self.assertEqual(connect.call_count, 1)


class ListenerChecks(unittest.TestCase):
    def test_primary_port_taken_uses_one_fixed_fallback_on_the_same_address(self):
        primary, alternate = mock.Mock(), mock.Mock()
        primary.bind.side_effect = OSError(errno.EADDRINUSE, "in use")
        with mock.patch.object(diag.socket, "socket", side_effect=[primary, alternate]) as create:
            listener = diag.PairedListener(auth())
            self.addCleanup(listener.close)
        primary.bind.assert_called_once_with((auth().address, diag.TCP_PORT))
        primary.close.assert_called_once()
        alternate.bind.assert_called_once_with((auth().address, diag.FALLBACK_TCP_PORT))
        self.assertEqual(listener.port, diag.FALLBACK_TCP_PORT)
        self.assertIsNone(listener.udp, "Discovery would send the client to the occupied default port")
        self.assertEqual(create.call_count, 2)

    def test_missing_address_or_permission_does_not_try_another_port(self):
        for error, label in ((errno.EADDRNOTAVAIL, "address"), (errno.EACCES, "permission")):
            primary = mock.Mock()
            primary.bind.side_effect = OSError(error, "failure")
            with self.subTest(error=error), mock.patch.object(diag.socket, "socket", return_value=primary) as create:
                with self.assertRaises(OSError) as exc:
                    diag.open_diagnostic_socket(auth().address)
                self.assertIn(label, diag.bind_error(exc.exception))
                primary.close.assert_called_once()
                create.assert_called_once()

    def test_both_ports_taken_reports_both_and_closes_sockets(self):
        listeners = [mock.Mock(), mock.Mock()]
        for sock in listeners:
            sock.bind.side_effect = OSError(errno.EADDRINUSE, "in use")
        with mock.patch.object(diag.socket, "socket", side_effect=listeners):
            with self.assertRaises(OSError) as exc:
                diag.open_diagnostic_socket(auth().address)
        self.assertIn("6801 and 16801", diag.bind_error(exc.exception))
        for sock in listeners:
            sock.close.assert_called_once()


class TransportChecks(unittest.TestCase):
    def setUp(self):
        self.pairing = threading.Event()
        self.pairing.set()
        self.laptop, worker_socket = socket.socketpair()
        self.laptop.settimeout(2)
        self.addCleanup(self.laptop.close)
        self.worker = threading.Thread(target=diag.serve_client,
                                      args=(worker_socket, auth(), self.pairing.is_set), daemon=True)
        self.addCleanup(self.end_session)
        self.worker.start()

    def end_session(self):
        self.pairing.clear()
        self.worker.join(2)
        self.assertFalse(self.worker.is_alive())

    def test_transport_relays_only_vin_and_fault_read_requests(self):
        vehicle, simulator = socket.socketpair()
        with vehicle, simulator:
            simulator.settimeout(2)
            with mock.patch.object(diag, "connect_vehicle", return_value=vehicle) as connect:
                # Read with fragmented TCP segments to exercise framing.
                packet = diag.frame(diag.DIAGNOSTIC, VIN_REQUEST)
                self.laptop.sendall(packet[:4])
                self.laptop.sendall(packet[4:])
                self.assertEqual(read(simulator), (diag.DIAGNOSTIC, VIN_REQUEST))
                simulator.sendall(diag.frame(diag.ACK, VIN_REQUEST)
                                  + diag.frame(diag.DIAGNOSTIC, VIN_RESPONSE))
                self.assertEqual(read(self.laptop), (diag.ACK, VIN_REQUEST))
                self.assertEqual(read(self.laptop), (diag.DIAGNOSTIC, VIN_RESPONSE))
                self.laptop.sendall(diag.frame(diag.DIAGNOSTIC, FAULT_REQUEST))
                self.assertEqual(read(simulator), (diag.DIAGNOSTIC, FAULT_REQUEST))
                simulator.sendall(diag.frame(diag.DIAGNOSTIC, FAULT_RESPONSE))
                self.assertEqual(read(self.laptop), (diag.DIAGNOSTIC, FAULT_RESPONSE))
                connect.assert_called_once_with(mock.ANY)
                self.end_session()
                self.assertEqual(self.laptop.recv(1), b"")
                self.assertEqual(simulator.recv(1), b"")

    def test_wrong_vin_is_not_returned_to_the_laptop(self):
        vehicle, simulator = socket.socketpair()
        with vehicle, simulator, mock.patch.object(diag, "connect_vehicle", return_value=vehicle):
            self.laptop.sendall(diag.frame(diag.DIAGNOSTIC, VIN_REQUEST))
            self.assertEqual(read(simulator), (diag.DIAGNOSTIC, VIN_REQUEST))
            simulator.sendall(diag.frame(diag.DIAGNOSTIC, VIN_RESPONSE[:-1] + b"2"))
            self.assertEqual(self.laptop.recv(1), b"")
            self.assertEqual(simulator.recv(1), b"")

    def test_local_rejections_never_open_vehicle_socket(self):
        with mock.patch.object(diag, "connect_vehicle") as connect:
            for uds in (b"\x10\x03", b"\x11\x01", b"\x14\xff\xff\xff",
                        b"\x19\x04\x00\x00\x00\x01", b"\x22\x01\x02",
                        b"\x22\xf1\x90\xff", b"\x27\x01", b"\x2e\xf1\x90",
                        b"\x2f\xf1\x90", b"\x31\x01", b"\x3e\x80"):
                with self.subTest(uds=uds):
                    request = b"\xf4\x10" + uds
                    self.laptop.sendall(diag.frame(diag.DIAGNOSTIC, request))
                    self.assertEqual(read(self.laptop), (diag.ACK, request[:7]))
                    control, body = read(self.laptop)
                    self.assertEqual(control, diag.DIAGNOSTIC)
                    self.assertEqual(body[:4], b"\x10\xf4\x7f" + uds[:1])
            connect.assert_not_called()

    def test_oversized_and_unclassified_transport_frames_fail_closed(self):
        with mock.patch.object(diag, "connect_vehicle") as connect:
            self.laptop.sendall(diag.HEADER.pack(diag.MAX_REQUEST + 1, diag.DIAGNOSTIC))
            self.worker.join(2)
            self.assertFalse(self.worker.is_alive())
            self.assertEqual(self.laptop.recv(1), b"")
            connect.assert_not_called()

    def test_read_only_filter_rejects_functional_fault_broadcast_and_wrong_tester(self):
        self.assertTrue(diag.encode_request(b"\xf4\xdf\x22\xf1\x90"))
        self.assertFalse(diag.encode_request(b"\xf4\xdf\x19\x02\xff"))
        with self.assertRaises(diag.Rejected):
            diag.encode_request(b"\xf5\x10\x22\xf1\x90")


if __name__ == "__main__":
    unittest.main()
