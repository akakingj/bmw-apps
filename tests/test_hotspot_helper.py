"""Offline tests for the explicit proxy; sockets use loopback or a fake WAN."""
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import socket
import struct
import tempfile
import threading
import time
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "components/hotspot-studio-helper/files/hotspot_studio_proxy.py"
SPEC = importlib.util.spec_from_file_location("hotspot_proxy", SCRIPT)
proxy = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(proxy)
PASSWORD = "a temporary credential only used in tests"
UPLINK = {"interface": "vethuplink", "address": "192.168.8.100",
          "dns": ["192.168.8.1"]}


def headers(stream):
    data = b""
    while b"\r\n\r\n" not in data:
        byte = stream.recv(1)
        if not byte:
            break
        data += byte
    return data


class ConnectProxyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.auth_path = Path(self.temp.name) / "authorization.json"
        auth_patch = mock.patch.object(proxy, "AUTH_PATH", self.auth_path)
        auth_patch.start()
        self.addCleanup(auth_patch.stop)
        self.auth = {"id": "test-session", "address": "127.0.0.1",
                     "client": "127.0.0.1", "interface": "eth0",
                     "passwordHash": hashlib.sha256(PASSWORD.encode()).hexdigest(),
                     "uplink": UPLINK, "generatedMono": time.monotonic(),
                     "expiresMono": time.monotonic() + 60}
        self.auth_path.write_text(json.dumps(self.auth), encoding="utf-8")
        self.server = proxy.ProxyServer(("127.0.0.1", 0), self.auth)
        threading.Thread(target=self.server.serve_forever,
                         kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def request(self, target="example.com:443", password=PASSWORD, method="CONNECT"):
        client = socket.create_connection(self.server.server_address, timeout=2)
        self.addCleanup(client.close)
        request = f"{method} {target} HTTP/1.1\r\nHost: {target}\r\n"
        if password is not None:
            value = base64.b64encode(f"bmw-enet:{password}".encode()).decode()
            request += f"Proxy-Authorization: Basic {value}\r\n"
        client.sendall((request + "\r\n").encode())
        return client, headers(client)

    def test_requires_password_before_egress(self):
        with mock.patch.object(proxy, "internet_connect") as egress:
            for password in (None, "incorrect"):
                with self.subTest(password=password):
                    _, response = self.request(password=password)
                    self.assertIn(b"407", response.splitlines()[0])
                    self.assertIn(b'Proxy-Authenticate: Basic realm="BMW-ENET"', response)
            egress.assert_not_called()

    def test_rejects_non_https_and_local_targets_before_egress(self):
        with mock.patch.object(proxy, "internet_connect") as egress:
            for target in ("example.com:80", "127.0.0.1:443", "169.254.169.254:443",
                           "192.168.68.104:443", "224.0.0.1:443", "100.64.0.4:443",
                           "http://example.com:443", "2130706433:443"):
                with self.subTest(target=target):
                    _, response = self.request(target)
                    self.assertIn(b"403", response.splitlines()[0])
            _, response = self.request("http://example.com", method="GET")
            self.assertIn(b"405", response.splitlines()[0])
            egress.assert_not_called()

    def test_authenticated_connect_carries_bytes_and_closes_on_stop(self):
        proxy_end, simulated_wan = socket.socketpair()
        with proxy_end, simulated_wan:
            simulated_wan.settimeout(2)
            with mock.patch.object(proxy, "internet_connect", return_value=proxy_end) as egress:
                client, response = self.request()
                self.assertIn(b"200 Connection Established", response)
                client.sendall(b"data toward server")
                self.assertEqual(simulated_wan.recv(4096), b"data toward server")
                simulated_wan.sendall(b"data toward client")
                self.assertEqual(client.recv(4096), b"data toward client")
                egress.assert_called_once_with("example.com", UPLINK)
                # Windows can briefly deny unlink while the server is reading.
                # On the MGU this file is managed atomically on Linux.
                for retry in range(20):
                    try:
                        self.auth_path.unlink()
                        break
                    except PermissionError:
                        if retry == 19:
                            raise
                        time.sleep(0.01)
                self.assertEqual(client.recv(4096), b"")
                self.assertEqual(simulated_wan.recv(4096), b"")

    def test_expired_or_stale_session_is_not_accepted(self):
        now = time.monotonic()
        self.assertIsNone(proxy.active_auth(now=self.auth["expiresMono"]))
        self.assertIsNone(proxy.active_auth(now=now + proxy.AUTH_AGE + 1))
        self.assertFalse(self.server.verify_request(None, ("127.0.0.2", 3388)))


class WanRoutingTests(unittest.TestCase):
    def test_egress_is_bound_to_lease_and_rejects_wrong_interface(self):
        result = mock.Mock(returncode=0, stdout="8.8.4.4 from 192.168.8.100 dev vethuplink\n")
        with mock.patch.object(proxy.subprocess, "run", return_value=result) as route, \
             mock.patch.object(proxy.socket, "create_connection") as connect:
            proxy.internet_connect("8.8.4.4", UPLINK)
            self.assertEqual(route.call_args.args[0],
                             ["ip", "-4", "route", "get", "8.8.4.4", "from", "192.168.8.100"])
            connect.assert_called_once_with(("8.8.4.4", 443), timeout=proxy.SOCKET_TIMEOUT,
                                            source_address=("192.168.8.100", 0))
            result.stdout = "8.8.4.4 from 192.168.8.100 dev wlan_bridge\n"
            connect.reset_mock()
            with self.assertRaises(OSError):
                proxy.internet_connect("8.8.4.4", UPLINK)
            connect.assert_not_called()

    def test_rejects_dns_answers_with_local_addresses(self):
        question = b"\7example\3com\0\0\1\0\1"
        answer_header = b"\xc0\x0c" + struct.pack("!HHIH", 1, 1, 30, 4)
        head = b"\xab\xcd\x81\x80" + struct.pack("!HHHH", 1, 2, 0, 0)
        packet = head + question + answer_header + socket.inet_aton("8.8.4.4")
        with self.assertRaises(ValueError):
            proxy.dns_answer(packet + answer_header + socket.inet_aton("127.0.0.1"),
                             b"\xab\xcd", question)
        self.assertEqual(proxy.dns_answer(packet + answer_header + socket.inet_aton("8.8.8.8"),
                                         b"\xab\xcd", question), "8.8.4.4")


if __name__ == "__main__":
    unittest.main()
