"""Offline checks for factory Wi-Fi client leases and actual gateway selection."""
import importlib.util
import ipaddress
import json
from pathlib import Path
import socket
import struct
import tempfile
import unittest
from unittest import mock

FOLDER = Path(__file__).resolve().parents[1] / "components/hotspot-studio-helper/files"
SPEC = importlib.util.spec_from_file_location("hotspot_factory_control", FOLDER / "hotspot_studio_helper.py")
helper = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(helper)

APP_ADDR = "172.16.222.97"
LAPTOP = "172.16.222.101"
MAC = "02:00:00:00:00:11"
WIRE_ADDR = "169.254.2.3"
GATEWAY = "169.254.0.2"
ARP = ("IP address HW type Flags HW address Mask Device\n"
       f"{LAPTOP} 0x1 0x2 {MAC} * wlan_bridge\n"
       "192.168.70.204 0x1 0x2 02:00:00:00:00:44 * eth0\n"
       "172.16.222.102 0x1 0x0 00:00:00:00:00:00 * wlan_bridge\n")
ADDR_OUTPUT = (f"2: eth0 inet {WIRE_ADDR}/16 scope link eth0\n"
               f"4: wlan_bridge inet {APP_ADDR}/27 scope global wlan_bridge\n")
IDENT_PAYLOAD = b"DIAGADRP BMWMAC001122334455 BMWVINWBATEST0000000123"
IDENT = struct.pack("!IH", len(IDENT_PAYLOAD), 0x11) + IDENT_PAYLOAD
GATEWAY_FIELDS = dict(gateway=GATEWAY, vehicleInterface="eth0", vehicleSource=WIRE_ADDR,
                      identityHex=IDENT.hex())


class GatewayDiscoveryTests(unittest.TestCase):
    def test_hotspot_selects_only_complete_peers_from_its_own_interface(self):
        rows = helper.ipv4_interfaces(ADDR_OUTPUT)
        hotspot = helper.factory_wifi(rows, ARP)
        self.assertEqual(hotspot["address"], APP_ADDR)
        self.assertEqual(hotspot["clients"], [{"ip": LAPTOP, "mac": MAC, "interface": "wlan_bridge"}])
        self.assertIsNone(helper.factory_wifi(rows[:-1], ARP))

    def test_gateway_is_discovered_from_the_wired_side_and_requires_identity(self):
        probe = mock.MagicMock()
        probe.__enter__.return_value = probe
        probe.recvfrom.side_effect = [(IDENT, (GATEWAY, 6811)), socket.timeout()]
        rows = helper.ipv4_interfaces(ADDR_OUTPUT)
        with mock.patch.object(helper.socket, "socket", return_value=probe), \
             mock.patch.object(helper, "routed_direct", return_value=True):
            self.assertEqual(helper.discover_wired_gateway(rows), GATEWAY_FIELDS)
        probe.bind.assert_called_once_with((WIRE_ADDR, 0))
        probe.sendto.assert_called_once_with(helper.DISCOVERY_PROBE, ("169.254.255.255", 6811))
        self.assertFalse(helper.verified_identity(b"\x00" + IDENT[2:]))
        self.assertFalse(helper.verified_identity(IDENT[:-1]))

    def test_multiple_gateways_fail_closed(self):
        probe = mock.MagicMock()
        probe.__enter__.return_value = probe
        probe.recvfrom.side_effect = [(IDENT, (GATEWAY, 6811)),
                                      (IDENT, ("169.254.0.9", 6811)), socket.timeout()]
        with mock.patch.object(helper.socket, "socket", return_value=probe), \
             mock.patch.object(helper, "routed_direct", return_value=True):
            with self.assertRaisesRegex(ValueError, "exactly one"):
                helper.discover_wired_gateway(helper.ipv4_interfaces(ADDR_OUTPUT))


class PairingTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.auth = Path(self.dir.name) / "diag-authorization.json"
        self.now = 100.0
        patches = (
            mock.patch.object(helper, "DIAG_AUTH_FILE", str(self.auth)),
            mock.patch.object(helper, "ip_output", return_value=ADDR_OUTPUT),
            mock.patch.object(helper, "read_arp", return_value=ARP),
            mock.patch.object(helper, "routed_direct", return_value=True),
            mock.patch.object(helper, "discover_wired_gateway", return_value=GATEWAY_FIELDS),
            mock.patch.object(helper.time, "monotonic", side_effect=lambda: self.now),
        )
        self.patches = []
        for obj in patches:
            self.patches.append(obj.start())
            self.addCleanup(obj.stop)
        self.factory = helper.FactoryDiagnostics()
        self.listener = {"id": None, "port": None, "listening": False}
        patch = mock.patch.object(helper, "read_json",
                                  side_effect=lambda *a, **k: dict(self.listener, generatedMono=self.now))
        patch.start()
        self.addCleanup(patch.stop)

    def worker_listening(self, port):
        self.listener.update(id=self.factory.session["id"], port=port, listening=True)

    def test_pairing_requires_park_selected_mac_and_actual_gateway(self):
        with self.assertRaisesRegex(ValueError, "Park"):
            self.factory.start(LAPTOP, MAC, False)
        with self.assertRaisesRegex(ValueError, "Select a laptop"):
            self.factory.start(LAPTOP, "02:00:00:00:00:99", True)
        self.assertFalse(self.auth.exists())
        self.patches[4].assert_not_called()
        self.factory.start(LAPTOP, MAC, True)
        grant = json.loads(self.auth.read_text())
        self.assertEqual(grant["clientMac"], MAC)
        self.assertEqual(grant["gateway"], GATEWAY)
        self.assertEqual(grant["expiresMono"], 105)
        self.assertTrue(self.factory.state()["active"])
        self.assertFalse(self.factory.state()["listening"])
        self.assertNotIn("identityHex", self.factory.state())

    def test_keepalive_can_extend_but_expired_grant_cannot_be_revived(self):
        self.factory.start(LAPTOP, MAC, True)
        self.worker_listening(16801)
        self.now = 104.0
        self.factory.heartbeat(True)
        self.factory.reconcile(helper.ipv4_interfaces(ADDR_OUTPUT))
        grant = json.loads(self.auth.read_text())
        self.assertEqual(grant["expiresMono"], 109)
        self.now = 109.0
        self.factory.heartbeat(True)
        self.assertFalse(self.auth.exists())
        self.assertFalse(self.factory.state()["active"])

    def test_inactive_worker_does_not_start_or_discover(self):
        self.listener.pop("port")
        with self.assertRaisesRegex(ValueError, "not running"):
            self.factory.start(LAPTOP, MAC, True)
        self.patches[4].assert_not_called()
        self.assertFalse(self.auth.exists())

    def test_report_and_revoke_only_a_listener_owned_by_this_session(self):
        self.factory.start(LAPTOP, MAC, True)
        self.listener.update(id="old-session", port=6801, listening=True)
        self.assertFalse(self.factory.state()["listening"])
        self.worker_listening(16801)
        self.assertEqual(self.factory.state()["port"], 16801)
        self.listener.update(port=None, listening=False, error="The BMW hotspot address is no longer available.")
        self.factory.reconcile(helper.ipv4_interfaces(ADDR_OUTPUT))
        self.assertFalse(self.auth.exists())
        self.assertFalse(self.factory.state()["active"])
        self.assertIn("address", self.factory.state()["error"])

    def test_listener_start_timeout_cannot_leave_authorization_active(self):
        self.factory.start(LAPTOP, MAC, True)
        self.now += helper.DIAG_START_SECONDS
        self.factory.reconcile(helper.ipv4_interfaces(ADDR_OUTPUT))
        self.assertFalse(self.auth.exists())
        self.assertIn("stopped responding", self.factory.state()["error"])

    def test_car_route_and_current_neighbor_must_still_match(self):
        self.factory.start(LAPTOP, MAC, True)
        self.patches[2].return_value = ARP.replace(MAC, "02:00:00:00:00:99")
        self.factory.reconcile(helper.ipv4_interfaces(ADDR_OUTPUT))
        self.assertFalse(self.auth.exists())
        self.patches[2].return_value = ARP
        self.factory.start(LAPTOP, MAC, True)
        self.patches[3].side_effect = lambda ip, *_: ip != GATEWAY
        self.factory.reconcile(helper.ipv4_interfaces(ADDR_OUTPUT))
        self.assertFalse(self.auth.exists())


if __name__ == "__main__":
    unittest.main()
