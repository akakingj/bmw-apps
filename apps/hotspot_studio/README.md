# Hotspot Studio

Share the MGU's Huawei LTE uplink with one laptop connected to the MikroTik's
`BMW-ENET` network. ISTA and E-Sys keep their direct ENET connection through
the MikroTik. Hotspot Studio does not relay or change diagnostic traffic.

1. Connect the MikroTik to the car's ENET port and join `BMW-ENET` from the laptop.
   Hotspot Studio pairs only with the MikroTik's away-mode DHCP pool
   (`192.168.70.200`–`192.168.70.220`). If the laptop has an old ASUS lease,
   reconnect to `BMW-ENET` once the MikroTik is in away mode.
2. Open Hotspot Studio and check the MGU's ENET address and Huawei uplink status.
3. Ping the displayed MGU address from the laptop to make it appear in the
   MGU's neighbour table. Refresh **Laptops** and select the entry matching
   your laptop's IP address.
4. Start sharing. Configure an HTTPS-capable HTTP proxy client with the
   displayed address, port (normally **3129**), username, and temporary
   password. The proxy uses authenticated HTTP CONNECT for public IPv4 HTTPS
   destinations on port 443. Ordinary HTTP, SOCKS, VPN traffic, and transparent
   internet routing are outside this feature.
5. Check that the selected app can load an HTTPS site. **Listening** means the
   proxy is accepting connections; it does not verify end-to-end LTE access.

The session ends after 60 minutes, when stopped on the car screen, or when
iDrive restarts. The password is shown on the car screen when generated and
isn't saved for later display. To replace it, select the laptop and start a
new session. No kernel forwarding, NAT, BMW hotspot, or Windows diagnostic
configuration change is required.
