import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
FILE = ROOT / "components/hotspot-studio-helper/files/hotspot_studio_helper.py"
SPEC = importlib.util.spec_from_file_location("hotspot_studio_control", FILE)
control = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(control)


class TopologyTests(unittest.TestCase):
    def test_selects_direct_enet_and_active_ecm_lease(self):
        interfaces = control.ipv4_interfaces(
            "2: eth0 inet 192.168.68.100/22 brd 192.168.71.255 scope global eth0\n"
            "7: vethuplink inet 192.168.8.100/24 brd 192.168.8.255 scope global vethuplink"
        )
        self.assertEqual(control.enet_interface(
            interfaces, "192.168.68.250 dev eth0 src 192.168.68.100 uid 0\n cache", "vethuplink"
        ), {"interface": "eth0", "address": "192.168.68.100", "network": "192.168.68.0/22"})
        for route in (
            "192.168.68.250 via 192.168.68.1 dev eth0 src 192.168.68.100",
            "192.168.68.250 dev wlan1 src 192.168.68.100",
            "192.168.68.250 dev eth1 src 192.168.68.100",
        ):
            with self.subTest(route=route):
                self.assertIsNone(control.enet_interface(interfaces, route, "vethuplink"))

        lease = {"interface": "vethuplink", "ip": "192.168.8.100", "dns": ["192.168.8.1"],
                 "leaseSeconds": 60, "updated": "2026-12-11T00:00:00Z"}
        live = {"state": "online", "device": {"kind": "usbecm", "name": "Huawei"}}
        start = 1796947200
        self.assertEqual(control.active_uplink(lease, live, interfaces, start + 1)["address"],
                         "192.168.8.100")
        self.assertIsNone(control.active_uplink(lease, live, interfaces, start + 61))
        self.assertIsNone(control.active_uplink(lease, live, interfaces[:1], start + 1))
        nameservers = ["fe80::1", "192.168.8.1", "192.168.8.1", "9.9.9.9",
                       "8.8.4.4", "1.1.1.1", "1.0.0.1"]
        self.assertEqual(control.active_uplink({**lease, "dns": nameservers}, live, interfaces,
                                               start + 1)["dns"],
                         ["192.168.8.1", "9.9.9.9", "8.8.4.4", "1.1.1.1"])
        self.assertIsNone(control.active_uplink({**lease, "dns": ["fe80::1"]}, live, interfaces,
                                                start + 1))
        self.assertIsNone(control.active_uplink(
            lease, {**live, "device": {"kind": "wifi"}}, interfaces, start + 1
        ))

    def test_ignores_neighbors_outside_pool_and_incomplete_entries(self):
        self.assertEqual(control.enet_neighbors(
            "IP address HW type Flags HW address Mask Device\n"
            "192.168.70.204 0x1 0x2 00:11:22:33:44:55 * eth0\n"
            "192.168.70.205 0x1 0x0 00:11:22:33:44:56 * eth0\n"
            "192.168.70.206 0x1 0x2 00:11:22:33:44:57 * wlan1\n"
            "192.168.70.221 0x1 0x2 00:11:22:33:44:58 * eth0\n",
            "eth0", "192.168.68.100"
        ), [{"ip": "192.168.70.204", "mac": "00:11:22:33:44:55", "interface": "eth0"}])


class ControlPeerTests(unittest.TestCase):
    def test_accepts_only_root_or_installed_app_uid(self):
        peer = mock.Mock()
        with mock.patch.object(control.socket, "SO_PEERCRED", 17, create=True), \
                mock.patch.object(control, "app_uid", return_value=12242):
            for uid, expected in ((0, True), (12242, True), (12243, False), (65534, False)):
                with self.subTest(uid=uid):
                    peer.getsockopt.return_value = struct.pack("iII", 110, uid, 12242)
                    self.assertIs(control.allowed_control(peer), expected)
            peer.getsockopt.side_effect = OSError("no peer credentials")
            self.assertFalse(control.allowed_control(peer))

    def test_only_reads_app_uid_below_protected_directory(self):
        with mock.patch.object(control, "protected_directory", return_value=False), \
                mock.patch.object(control, "read_json") as reader:
            self.assertIsNone(control.app_uid())
            reader.assert_not_called()
        payload = {"apps": {"hotspot_studio": {"uid": 12242}}}
        with mock.patch.object(control, "protected_directory", return_value=True), \
                mock.patch.object(control, "read_json", return_value=payload) as reader:
            self.assertEqual(control.app_uid(), 12242)
            reader.assert_called_once_with(control.DEPLOY_STATE, owner=0)


class PairingTests(unittest.TestCase):
    IP = "192.168.70.204"
    MAC = "00:11:22:33:44:55"
    REPLY_PATH = "192.168.70.204 dev eth0 src 192.168.68.100 uid 0"

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.auth = Path(temp.name) / "authorization.json"
        self.data = ({
            "address": "192.168.68.100", "interface": "eth0", "network": "192.168.68.0/22",
            "clients": [{"ip": self.IP, "mac": self.MAC, "interface": "eth0"}],
        }, {
            "interface": "vethuplink", "address": "192.168.8.100",
            "dns": ["192.168.8.1"], "kind": "usbecm", "device": "Huawei",
        })
        self.topology = lambda: copy.deepcopy(self.data)
        self.tick = 200
        self.route = self.REPLY_PATH
        for patch in (
            mock.patch.object(control, "AUTH_FILE", str(self.auth)),
            mock.patch.object(control, "topology", side_effect=lambda: self.topology()),
            mock.patch.object(control, "ip_output", side_effect=lambda *_: self.route),
            mock.patch.object(control.time, "monotonic", side_effect=lambda: self.tick),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.gateway = control.Gateway()

    def test_pairing_issues_secret_once_and_status_needs_fresh_proxy(self):
        reply = self.gateway.handle({"action": "start", "client": self.IP})
        secret = reply["credentials"]["password"]
        status = self.gateway.handle({"action": "status"})
        auth_text = self.auth.read_text(encoding="utf-8")
        auth = json.loads(auth_text)
        self.assertNotIn(secret, auth_text)
        self.assertNotIn(secret, repr(self.gateway.__dict__))
        self.assertNotIn("credentials", status)
        self.assertNotIn(auth["passwordHash"], json.dumps(status))
        self.assertEqual(auth["passwordHash"], hashlib.sha256(secret.encode()).hexdigest())
        self.assertEqual(auth["clientMac"], self.MAC)
        self.assertEqual(auth["expiresMono"], self.tick + 3600)
        proxy = status["state"]["proxy"]
        self.assertEqual(proxy["port"], 3129)
        self.assertTrue(proxy["active"])
        self.assertFalse(proxy["listening"])
        for event, expected in (
            ({"id": auth["id"], "listening": True, "generatedMono": self.tick}, True),
            ({"id": auth["id"], "listening": True, "generatedMono": self.tick - 10}, False),
            ({"id": "different", "listening": True, "generatedMono": self.tick}, False),
        ):
            with self.subTest(event=event), mock.patch.object(control, "read_json", return_value=event):
                self.assertIs(self.gateway.state()["proxy"]["listening"], expected)
        self.assertFalse(self.gateway.handle({"action": "stop"})["state"]["proxy"]["active"])
        self.assertFalse(self.auth.exists())

    def test_rejects_laptop_without_direct_route(self):
        self.route = "192.168.70.204 via 192.168.68.1 dev eth0 src 192.168.68.100"
        with self.assertRaisesRegex(ValueError, "No complete ENET neighbor"):
            self.gateway.handle({"action": "start", "client": self.IP})
        self.assertFalse(self.auth.exists())

    def test_loses_authorization_on_link_identity_change_or_expiry(self):
        previous = copy.deepcopy(self.data)
        for trigger in ("client_mac", "client_route", "enet_address", "uplink", "time"):
            with self.subTest(trigger=trigger):
                self.gateway = control.Gateway()
                self.route, self.tick, self.data = self.REPLY_PATH, 200, copy.deepcopy(previous)
                self.gateway.start(self.IP)
                self.assertTrue(self.auth.exists())
                if trigger == "client_mac":
                    self.data[0]["clients"][0]["mac"] = "00:11:22:33:44:56"
                elif trigger == "client_route":
                    self.route = "192.168.70.204 dev eth1 src 192.168.68.100"
                elif trigger == "enet_address":
                    self.data[0]["address"] = "192.168.68.101"
                elif trigger == "uplink":
                    self.data[1]["address"] = "192.168.8.101"
                else:
                    self.tick += 3600
                self.gateway.reconcile()
                self.assertFalse(self.auth.exists())
                self.assertFalse(self.gateway.state()["proxy"]["active"])
                self.assertTrue(self.gateway.state()["error"])


if __name__ == "__main__":
    unittest.main()
