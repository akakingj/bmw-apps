# Hotspot Studio

**Diagnostics** works through the BMW's built-in Wi-Fi hotspot. **Internet**
shares the Huawei LTE uplink through the separate MikroTik `BMW-ENET` network.

## Factory Wi-Fi diagnostics (read only)

After updating Hotspot Studio and its helper, restart iDrive so that the
running services use the new release. Close any Huawei sharing session first.

1. Park the car, keep iDrive awake and turn on the BMW's built-in Wi-Fi hotspot.
   Join that hotspot from the laptop. The MikroTik and Huawei aren't needed
   for this mode.
2. Open **Diagnostics** in Hotspot Studio. Find your laptop's IPv4 address and
   Wi-Fi MAC, then select that matching row. If it is missing, ping the MGU
   hotspot address shown on this page from the laptop and refresh.
3. Choose **Start read-only diagnostics**. Keep the Diagnostics screen open.
   The helper expires the grant automatically, and stops renewing it when
   Hotspot Studio loses visibility or no longer sees fresh Park and zero-speed
   readings. Use **Stop diagnostics** when finished.
4. Use the displayed **Manual ENET target**. If it shows **6801**, use the
   standard ENET diagnostic port. If it shows **16801**, port 6801 is already in
   use on the MGU and this session is on the fallback port. Select ISTA's
   EDIABAS interface and set `RemoteHost` to the displayed IP and
   `DiagnosticPort = 16801` in the active `[XEthernet]` section of
   `EDIABAS.INI`. Back up that file and restore it for normal ENET use.
   The standard automatic ENET connection does not advertise the fallback
   port. **Listening** only confirms the local listener; a successful VIN
   read in ISTA on the laptop is the vehicle test.

Only selected read-only diagnostics, such as VIN and supported fault reads,
are permitted. Fault clearing, coding, programming and service functions are
blocked. ISTA versions or workflows that require other requests may stop; a
complete ISTA vehicle test over the hotspot has not been verified. This is a
custom diagnostic path, separate from the standard wired ENET/ICOM connection.

## Huawei internet over the MikroTik

Share the MGU's Huawei LTE uplink with one laptop on `BMW-ENET`. If using ISTA
or E-Sys on that network, keep their direct ENET connection through the MikroTik.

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
