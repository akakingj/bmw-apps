# THE 7

**0.9.3** opens on your 740Ld. Select a label with the controller, or tap a label or marker on the car. The native fallback uses Previous, Next and Select.

![THE 7 vehicle map](../../docs/seven-090/home.png)

- **DPF Monitor** opens the two gauges under **Overview**, with Regeneration, History, Health, Details and Settings in the same header.
- **Cluster** groups Display, BC pages, Green light gong and DPF alerts.
- **Rear cabin** opens Climate, Seats, Massage, Seat climate, Shades, Lights and Screens.
- **Battery** opens the battery map, details and active systems.
- **Wheels & xDrive** opens Wheel data, Dampers, Rolling comparison and History.
- **Services** groups Weather & traffic, Diagnostic reports and Shut down.

Home shows independent front and rear steering. While the map is visible, the app reads the measured rear steering angle at most four times a second during movement or briefly after steering at a stop. It uses the same read-only HSR signal as Wheel data. There is no background polling. Highlight Rear cabin to read rear temperatures. Night Panel remains hidden.

The automatic green-light alert uses the **Test gong** player, including the matching BMW playback confirmation. The illustrated 629 wheels rotate using signed wheel speed and blend into motion blur as spoke detail exceeds the display frame rate. Calipers and reflections stay fixed.

While parked, update **THE 7 background check** first, then **THE 7**. Allow about a minute. In **Cluster → Green light gong**, **POC saved** means the patch is on disk only. Select **Restart Cluster Functions** in Park and stay on this screen for the result. **Cluster Functions restarted. BMW POC loaded.** confirms the new process loaded the patch, not that a chime was heard.

## Wheels & xDrive

Open **Wheels & xDrive**. The reader runs only with this page in focus. It uses read-only status requests and notifications. It does not change driving modes or damper settings.

The artwork animates the visible wheels using fresh wheel speeds and nominal tyre sizes. It is an illustration, not a measured rotation source. On the vehicle map and Wheel data, front and rear steering follow separate axle signals. Other screens use passive front steering and corroborated wheel speeds only. Missing data stops the corresponding motion. Brakes and lighting do not spin with the rims.

![Wheel data with simulated axle angles and speeds](../../docs/seven-090/wheels.png)

- **Wheel data:** individual speeds (km/h), pressure (bar) and temperature (°C). The two front glyphs share the effective front axle angle; the two rear glyphs share the separate rear actuator angle. They do not measure individual toe. Native speed events update individual wheels after agreement with the brake controller. Amber numbers are last readings with an age limit in the footer. Expired readings disappear. Neither these held values nor the native speed overlay enter either calculation.
- **Dampers:** the VDP's compression and rebound valve currents (A) and high-side voltages (V) for each corner, where available. Each measured pair is from the same VDP 400F frame (ADC current and high-side voltage). A fresh nonzero DC75 request in current-target mode may appear separately as Target. Its independently sampled actual current is not repeated or substituted. Amber readings are held, not live. No shared session peak is shown. Sampling for both comparisons pauses on Dampers.
- **Rolling comparison:** open the page at a stop to verify zero rotation. Each GSZFBCE rotation check uses a fresh four-wheel DBE4 standstill reading both before and after the gearbox reply. A nonzero vehicle or wheel speed notification also vetoes confirmation. No reading is reused across a failed check. If unsupported or zero cannot be verified, the circumference estimate stays blank. Check the rotation status for the reason. Leave Wheels or Rolling comparison open and review after parking. A sample requires normal qualified wheel rotation, forward motion at 40 km/h or more, fresh steering on both axles, low yaw, stable speed, no detected braking and close left/right agreement. At least 15 samples and 8 seconds of accepted travel are needed. The last estimate can remain for up to three minutes; check the status before interpreting it.

The private diagnostic report includes only the latest stationary rotation check: time, status, reply length or refusal code, both DBE4 quality sets and the timing of each step. It identifies the source and, only for a timely response at a confirmed stop, can include the four DA1D words in wire order or one or four stationary bytes from the alternative source. No offsets are learned. Only a valid zero with stale standstill confirmation can retry, once after at least two seconds and a new stationary reading. Motion or an unrecognised response blocks the check for the rest of the visit. The page uses the existing serialized diagnostic budget, never uploads moving frames and does not trigger a separate upload.

**History:** Rolling comparison > History shows dated results (UTC) from this head unit, up to 12 per measurement type for 90 days. The latest result is updated within each three-minute window. Saved figures show their age and source, independently of live progress. No past result is an input to a new estimate. After changing tyres, while stopped, use History > New tyres > Clear history to reset both comparisons and the rotation check. This only clears the app's local wheel history.

Leaving Wheels stops diagnostic reads. In the same running app, a passive drive-ready signal can maintain continuity across page and focus changes for up to ten minutes away. A new process, interrupted session or invalid source requires a fresh check automatically at the next standstill with Wheels or Rolling comparison open. No validation is restored from storage. If the car does not provide continuity, the historical readings still work.

**Gearbox wheel rates:** the M-specific DA1D record must read 32768 per wheel at rest. Eight zero bytes or an out-of-range rejection select a separate read-only source: GSZFBCE service 22 identifiers 6021, 6022, 6023 and 6024 (hex, FL/FR/RL/RR). These report whole rad/s after subtracting 40. They must each return 40 while stopped. The reader tries a grouped request first and can switch to individual reads if the group is rejected. Individual readings only form a set during the same steady run, within 3.3 seconds and 0.15 km/h of each other.

Whole rad/s can only support an **estimated range**. It allows for rounding and can narrow across different steady speeds if the observations fit a shared integer scale. A range spanning zero is inconclusive. The range is model-based, not a guaranteed tolerance. The signal must actually be supported by the installed gearbox software; the diagnostic definition alone does not prove availability.

**Reported wheel speed difference** uses a single four-wheel IB_G05 DBE4 frame per sample, with the same motion and freshness checks, independently of gearbox support: 100 x (mean rear reported km/h / mean front reported km/h - 1). Positive means the rear reads faster. These signals can include corrections. This does not measure tyre size or imply a driveline problem.

The rolling circumference percentage is 100 × (mean front rotation / mean rear rotation − 1). Negative means a smaller rear rolling circumference. Neither IB_G05 DBE4 nor the native ActualValueRPMWheel road speeds substitute for rotation. DA1D uses four offset words in RL/RR/FL/FR order, 64 counts per rad/s after subtracting 32768. The D9EF brake switch and both axle angles gate sampling. The nominal −0.21% is for 255/35 R21 front and 295/30 R21 rear. Confidence describes repeatability; a persistent difference is a reason to check pressures, tread and approved sizes, not a diagnosis or a BMW tolerance.

Availability depends on the head unit and ECU variants. Front axle angle support on the diesel, rear sign, rotation source, valve readings and mode response still require in-car confirmation.

## DPF Monitor

Open **DPF Monitor**. **Overview** shows distance and engine running time since the last successful regeneration. A request appears while the engine waits to start. During an active cycle, the dashboard estimates progress, time and distance remaining as it learns the soot burn rate.

Tap the car for **Regeneration**. [**To average interval**](../dpf_monitor#comparing-intervals) compares the current distance with past cycles. The time estimate uses only this cycle’s average speed, never the current speed. Distance and time to the average disappear when a regeneration is requested or active, or once the average is reached. They do not predict the next start.

The soot dial starts at 0–60 g and expands in 20 g steps. **Health** shows raw differential pressure or, on D83BX7C0 when available, the engine’s corrected value. Either can be negative. **Details** lets you compare the two channels. The optional **Avg. soot at start** reading describes past cycles, not a trigger threshold.

![DPF Overview with demo data](../../docs/seven-090/dpf.png)

Use the header for Overview, Regeneration, History, Health, Details or Settings. Use the top-left arrow to return to THE 7. The native bar provides Previous page, Next page, DPF settings and Back. The dashboard pauses diagnostic reads when hidden or out of focus. [Cluster and HUD alerts](#dpf-alerts) are separate.

**Moving from standalone DPF Monitor:** Leave it installed, keep iDrive awake for about 45 seconds after updating both packages, then open THE 7’s DPF Monitor. The helper can copy your saved soot target, refresh interval, temperature unit and colour theme once. It retries on later visits and respects any settings already chosen in THE 7. Demo mode, permission to try an unverified engine, and stored readings and history stay with the original app. The standalone app is optional.

## iDrive controller

Turn the dial to highlight a control and press to select it. With the full-screen canvas in focus, THE 7 can also read the front iDrive controller directly when the renderer does not forward input. The log reports the selected source as `iDrive input: renderer` or `iDrive input: FrontCCU`. The app ignores direct dial events under popups and while iDrive owns the native bar.

## Rear cabin

Use the rear passenger shortcuts for G12 rear climate, seat adjustments, massage, shades, lights and entertainment. The available controls depend on the car's equipment. If you only want these features, **Rear Comfort** remains available separately.

Open **Seats** and tap a marker or choose a seat part in the list. Selecting a marker does not move the seat. Hold a direction to move it. Release or slide off to end the hold. **Stop adjustment** cancels the app's sequence; the car may continue a preset it already accepted.

On **Shades**, use the door and rear window controls or the two separate **Panoramic roof shades** buttons. Each roof button sends one press and release for the selected fabric shade, with no command to the glass. The position comes from the car. A dash means it is unknown.

On **Lights**, each rear seat has a reading light and a courtesy light. Reading light buttons appear only when BMW FlexLight is connected and reports the respective seat. After a tap the app checks that seat's reported mode. This is not a measurement of light output.

Use the overhead switches for the courtesy lights. FlexLight can report interior mode for a seat but its interior light switch is cabin-wide. THE 7 does not operate that switch. If FlexLight is unavailable, all four rows refer to the roof switches. The rear cabin illustration is generated artwork.

On **Climate**, the large numbers show the rear settings. **Set 22°C** is a shortcut for that side. **Sync** asks BMW to mirror the front climate settings at the rear.

### Executive Lounge

1. Park with the front passenger seat empty and the travel path clear. Open **Seats & massage → Right rear → Lounge on**.
2. Select a supported **front passenger** preset. **Overwrite M# and start** replaces that preset with the current passenger position. Choose **Start without saving** for the original sequence with no passenger recall.
3. With memory selected, Lounge waits for BMW to confirm the save before moving the front seat forward, extending the footrest and requesting the right rear preset. A missing confirmation stops the sequence; the preset may still have been written.
4. **Lounge off (M#)** requests footrest retraction and the rear reset. After BMW confirms that reset, the app requests the same passenger preset. It reports a return only after BMW confirms the position was reached.

Keep the car stationary for the memory sequence. If BMW cannot confirm a step, check the seats before retrying. The selected slot survives changing pages in the running app. **Forget return** or restarting the app clears the association, not the BMW preset. Do not change that preset until you've returned the seat. The memory sequence has been tested with simulated BMW signals, not in a vehicle.

## Vehicle services

Open **Battery** from the map, or **Services → Shut down** for shutdown. Selecting Shut down opens the prerequisites without sending a command.

On the paired BMW, stop the car, select Park, apply the parking brake and switch off the engine. Select **Shut down → Check parked vehicle**. When the checks pass, press **Confirm shutdown** within 12 seconds. Switching pages or losing focus cancels the pending confirmation. The app repeats the checks before sending one request. Acceptance does not confirm that the car has finished going to sleep.

### Weather and traffic

Choose **Weather & traffic → Check DNS** for separate BMW DNS, local DNS and iDrive lookup results for Weather and RTTI. A local cached answer can still work when the modem's resolver refuses a request. The system lookup is skipped for an unknown configuration or known override. LTE and working DNS cannot establish whether the two apps received fresh data. The old direct TCP checks were removed because they could time out even with both services working.

![Simulated connection check and manual upload](../../docs/cockpit-0626/power-dns-services.png)

**Fix DNS** stays separate and rechecks the exact issue before making any change. Only the known AdGuard override, an empty BMW resolver list or both can offer this temporary repair. A failed upload or missing Weather data never triggers a repair.

### Private app and ConnectedDrive reports

Open **Services → Diagnostic reports**. The page shows how many slots have readable log files, how many were checked for other sources, and the last confirmed private GitHub issue. Some slots belong to system services. The screenshot below uses sample data.

![Simulated app coverage, last upload and automatic reports](../../docs/cockpit-071/upload.png)

- **Upload now** captures a fresh connection check and sends one report. It also works when scheduled uploads are off.
- **Cluster display**: when available, `clusterDisplay` includes the helper’s last checked host version, result, failure category and switches for display, battery, DPF and alerts. Ready confirms file installation, not that Cluster Functions has restarted.
- **Log sources** is a read-only inventory included in both manual and automatic reports. Update the helper and app, then allow about a minute for the first scan. It refreshes roughly every ten minutes while awake, or when the app list changes. The report marks inventory older than 20 minutes as stale. A missing inventory never blocks normal error reports.
- The helper checks app data folders up to two levels deep, counting standard and nested logs, compressed logs, traces, databases and other likely diagnostic files by name pattern. It skips links and caps directory and file checks, marking incomplete searches as partial. No candidate file contents are opened for discovery. A database or trace filename alone does not establish that it contains errors.
- In the private report, `sources.fields` describes each row. `appIndex` is the zero-based index into that report's `apps`. The app's declared logging ID, a matching DLT trace filename and a journal UID match are separate clues. The inventory uses distinct UID and service fields only. An indexed UID can be historical or reused, and a service name suggesting Weather or traffic is not proof of an outage. A null match means the check was inconclusive.
- **System journal** is a separate, read-only collection while iDrive is awake. About every two minutes a bounded current-boot query looks for warnings and recognizable failures from installed app UIDs and indexed Weather or traffic services. Each group samples up to 64 recent entries, beginning with up to 30 minutes at first run. Up to 80 filtered events within 24 hours are retained; busy sources may be partial. A UID match is a clue, not definitive ownership. The version is the installed version at collection. Journal entries never trigger crash notifications.
- Both private upload modes include `system.status` and `system.rows` with redacted excerpts. They can overlap file events; do not add them to file counters. The sender filters messages again. No raw journal output, journal identifiers, service names, paths, or database contents are uploaded. An unavailable journal never blocks file reports.
- **DLT format check** samples only the first 4 KiB of up to eight existing regular trace files. It reports format counts (including daemon state text, storage/serial signatures or unknown binary), not trace contents. It does not activate tracing or contact the daemon.
- Ambient Config lamp checks now keep controller families, refusals and reply sizes. On upgrade, the helper tries to recover the previous shortened check from matching recent log entries without issuing vehicle commands or repeating error counts.
- **Automatic reports** is off by default. Once paired, switch it on for a first report, then a report 24 hours after the last confirmed upload. A new crash can bring the next report forward, at most once per hour. Any confirmed upload resets those intervals. Switching this off stops future automatic sends.
- The separate sender checks for due reports about two minutes after boot and then every three minutes while iDrive is awake. THE 7 need not be open. It uses the custom Internet uplink, with no scheduled DNS diagnostics, vehicle requests or wake timers. Connection failures retry after 15 minutes; access and repository errors wait six hours. Manual upload is available immediately. If an issue receipt was lost, it checks the newest issue in the dedicated repo before retrying.
- Classifier 3 adds short, redacted error and warning messages to manual and automatic reports. It recognizes failures even at INFO level, including individual lamp refusals (e.g. `strobe: high refused (NRC 22)`). Matching consecutive events in the same minute are counted together. SDK promise rejections and diagnostic refusals are not treated as crashes. A crash count indicates fatal log markers, not verified process death. The first collection after updating rebuilds counters from recent log tails.
- Every 40 seconds or so the background check scans installed OAP slots 12200–12450, including third-party apps. It reads regular .log files and numbered rotations, named diagnostic text/JSON-lines files in data, and log files in data/log or data/logs. Apps with no logs, partial reads or unreadable files are labelled. Screen-only messages, binary trace payloads and proprietary logs are not captured. Each pass reads up to eight files per app, 32 KiB of new tail per file and 512 KiB total. A deferred app gets priority next pass.
- Up to 300 grouped events are retained locally. Each event includes the app, installed version at collection, category, severity and occurrence count. Timestamps come from the log when recognized, otherwise from the scan (see `timeSource`). Messages use a limited diagnostic vocabulary and selected error codes, with unknown text replaced by dots and a 144-character cap. The sender filters messages again before upload. Older events may roll off while offline.
- Reports also include up to 160 resolver and Weather cache snapshots (on change and every 15 minutes), and up to 48 manual checks with DNS and mobile status. Weather cache write time is not the age of the forecast. There is no verified RTTI feed timestamp.
- Only structured diagnostics and filtered excerpts go to the private repository. Raw log files, credentials, VIN, addresses and coordinates are excluded. Large reports prioritize coverage and distinct failures over repeated messages. No public Store uploads of diagnostic data. Reports remain in the private repository until removed separately.

**Pair with an iPhone (owner only)**

Update **THE 7 background check**, then **THE 7**, both to 0.9.3. Allow up to a minute for the helper to prepare storage. Both devices need internet but do not need to be on the same network.

1. Prepare a fresh [fine-grained token](https://github.com/settings/personal-access-tokens/new?name=THE%207%20reports&target_name=alexp50&issues=write) restricted to **bmw-connecteddrive-logs**, with **Issues: Read and write** and mandatory metadata read only. Revoke any previously shared token.
2. While parked, select **Diagnostic reports → Pair with iPhone** (or **Pair a new token**). Scan the on-screen QR code with Camera. Check that Safari opens **https://alexp50.github.io/bmw-apps/** and the six digits match iDrive.
3. Tap **Codes match**, paste the token into the masked field and tap **Send to iDrive**. Stay on the iDrive pairing screen until it says **Paired**. Cancel, leaving the page or the five-minute timeout ends the session.
4. Select **Upload now** and look for a private issue number. The pairing check confirms private repository access; the issue number verifies permission to upload. Enable **Automatic reports** if desired.

The [phone page](../../phone-pair) uses a fresh P-256 key exchange, HKDF-SHA-256 and AES-GCM. The QR contains a public key and expiry, never a credential. The phone sends an encrypted envelope through [Piping Server](https://github.com/nwtgck/piping-server) at ppng.io to one waiting receiver. The phone waits for the transfer to finish; only iDrive confirms pairing. The relay can see connection metadata. Only the active iDrive session holds the receiving private key. iDrive checks the fixed private repository before saving the token outside app data, in a mode-0600 file in a mode-0700 directory. Reports go directly to GitHub. Revoke the old token on GitHub after replacement.

**Alternative: pair or remove using a PC**

1. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new?name=Cockpit%20Tools%20reports&target_name=alexp50&issues=write) restricted to **Only select repositories → bmw-connecteddrive-logs**, with **Issues: Read and write** and mandatory metadata read only. Use an expiration date. Keep the token out of chat, Git, command arguments and shared files.
2. With both packages updated, iDrive awake and the MGU SSH identity verified, run from the repo in an interactive PC terminal:

   ```text
   python tools/pair_connecteddrive.py MGU_IP --identity KEY_FILE --known-hosts VERIFIED_HOSTS_FILE
   ```

   Enter the token at the hidden prompt. The tool checks repository identity and privacy, then transfers it on SSH stdin to a mode-0600 file readable by the app owner outside app data. To unpair, repeat with `--remove` and revoke the token on GitHub. Repeat setup for an expired token or changed app UID. The public Store package never contains credentials.
3. Tap **Diagnostic reports → Upload now** once to verify private issue creation. The uploader checks the repository ID and visibility before each POST and does not follow redirects. This build targets the owner's dedicated private repository only.

### Battery monitor

Open **Battery monitor**. It reads while this page has focus, normally once every five seconds. The monitor sends read requests only. Leaving the view, switching apps or losing focus clears the readings. BMW parked-load warnings stop sampling. **Prepare shutdown** and **Confirm shutdown** are unavailable in this view.

When both renderers are installed, THE 7 connects to the iDrive 7 kit renderer first. It falls back to the Store renderer if needed. A change between the full-screen renderer and iDrive's built-in display keeps an open battery monitor running while the page has focus. It also preserves BMW stop warnings. Leaving the screen or losing focus still ends monitoring.

While the monitor is open, the cluster battery page mirrors its main and converter readings through a temporary numeric snapshot in RAM. The cluster resumes independent sampling on exit or after four seconds without a heartbeat. Both screens use unsigned main current with green **Charging** or amber **Discharging**; below 0.10 A they show **Balanced**. Converter current retains its own sign. After updating both packages, restart Cluster Functions to load the new card.

After a missed refresh the last reading is labelled with its age for up to 30 seconds from capture. The reserve estimate and accessory timer are hidden until there is fresh data. With a recent reading, a busy or timed-out request gets one earlier retry after two seconds. Other failures start at five seconds. Continued failures back off to 10, 20 and then 30 seconds. A missing optional field leaves other valid readings visible. BMW load warnings and accessory power off stop polling until you reopen the page. The rotating app log in `data/cluster_light_keeper.log` records battery monitor starts, changed failures and recovery, including request IDs, error codes and elapsed time. It does not record raw battery replies.

- **Main battery** highlights charging in green and discharging in amber. Amps and watts are net flow at the battery, not the charger output or total vehicle consumption. The mean uses up to one minute of readings. A change of direction or a gap resets the mean.
- **Estimated time to start reserve** means time to BMW’s upper starting reserve at the present discharge rate. It needs four consistent samples over at least 15 seconds and the car’s valid reserve margin in Ah. A dash means no estimate. It is not a prediction of loss of starting ability or an exact time when the car will shut down. **Accessory timer** shows the separate terminal 30B run-on time when BMW supplies a finite value.
- **Auxiliary battery** adapts to the reported power control unit. BUM shows auxiliary rail voltage, converter current and whole-Ah charge and discharge counters since reset. After at least 15 minutes of continuous readings, a net change above 2 Ah allows a conservative average current range instead of the counters. LTO can report charge, health, voltage and signed battery current. Its sign is shown as reported. Converter amps are not net battery amps.
- **Consumer status** shows climate, seat heaters, steering wheel heating, rear screens and exterior lights together. The count includes only confirmed active groups. **All off** requires all five groups to report off. An orange **On** means at least one monitored function in that group is on. **Off** requires explicit off readings. **Unavailable** means there was not enough information to tell. These are switch states, not measured watts.

These previews use simulated values.

![Parked vehicle checks](../../docs/cockpit-070/power-shortcut-shutdown.png)
![Battery monitor and consumer status](../../docs/cockpit-067/discharge.png)
![Charging and LTO layout](../../docs/cockpit-067/charge.png)

## Screen previews

Rendered with simulated readings. The signal illustrates the saved profile, not a live traffic light.

![Green light and BMW gong](../../docs/seven-080/gong.png)
![Cluster display settings](../../docs/seven-080/cluster.png)
![Map edge blend preview](../../docs/cockpit-050/keeper-blend.png)
![Rear control overview](../../docs/cockpit-0620/rear-overview.png)
![Right rear seat adjustments](../../docs/cockpit-050/rear-seats.png)
![Left rear seat adjustments](../../docs/cockpit-050/rear-left.png)
![Lumbar support](../../docs/cockpit-050/rear-lumbar.png)
![Passenger memory](../../docs/cockpit-050/lounge-pick.png)
![Overwrite warning](../../docs/cockpit-050/lounge-confirm.png)
![Return to preset](../../docs/cockpit-050/lounge-saved.png)
![Rear climate and Sync](../../docs/cockpit-050/rear-climate.png)
![Seat climate](../../docs/cockpit-0620/rear-temps.png)
![Massage](../../docs/cockpit-050/rear-massage.png)
![Window and panoramic roof shades](../../docs/cockpit-0620/rear-shades.png)
![Lighting](../../docs/cockpit-0620/rear-lighting.png)
![Rear screens](../../docs/cockpit-050/rear-screens.png)
![Parked shutdown confirmation](../../docs/cockpit-0620/power-ready.png)

## Green light

Keep Cluster Functions connected to its original Store source. Install THE 7 while the correct colours still work. After the next full iDrive boot, open **Green light gong** and look for **Profile protected**.

On first use the helper saves profile B only if Cluster Functions already has it set and its saved camera learning agrees (green 2, red 0). While the head unit is awake the helper checks about every 40 seconds, skipping Store deployments in progress. If a compatible update resets the profile, it restores that single setting and preserves all other settings. If the installed version no longer describes B as green 2, red 0, or learned values contradict the profile, the tool leaves it alone.

The same check replaces the known numeric or named sample gong with POC when the head unit confirms the expected audio interface. It also recognises the previous automatic alert code after an upgrade. It keeps a backup of the latest original source in the background tool's data directory and updates the alert handler and removes the old handler-only restart listener. This check is independent of whether the camera profile has been saved. Builds with a different request or audio interface are left alone.

The background check verifies the replacement bytes and checks for a matching startup receipt from Cluster Functions. An update that restores the original file gets a new receipt ID. Old receipts cannot acknowledge a new patch. Background checks never trigger a restart. Uninstall the tool as well as the app to stop checking; reinstalling Cluster Functions from its original Store source restores its supplied app files.

## BMW gong

**Green light gong → Test gong** and the automatic alert request the same single BMW POC cue. BMW controls volume and mixing. THE 7 ignores older volume preferences. A request without a playback confirmation does not prove that the gong sounded.

Leaving the page cancels pending tests. Automatic cues require an active GO alert and a fresh low-speed reading. The local player checks speed again. If its socket is unreachable before anything is sent, Cluster Functions can make one POC request directly. There is no sample gong or retry after handoff. The status and private report distinguish a direct request from BMW's matching PLAYING notification, which still cannot prove the sound was audible. If both green-light displays are off, enable the alert for the cluster or HUD inside Cluster Functions.

**Restart Cluster Functions** restarts the entire Cluster Functions app, including its display pages. This briefly interrupts its overlays. One manual press checks Park and zero speed, the installed patch, the exact running app and the active Store recovery policy. On supported iDrive 7 installations (MainApp 8.3.2 and verified App privacy 1.8.1–1.8.5), the helper drops privileges and sends one SIGTERM to Cluster Functions. The app manager handles relaunch. THE 7 checks for a different, stable process and separately verifies its POC receipt. There is a ten-minute cooldown, no queued retry, no change to Store recovery settings, and no restart of iDrive or the instrument cluster.

If protected restart cannot be verified, the process is left alone. Let iDrive sleep normally in that case. If the manager does not relaunch the app (for example after repeated crashes), open Cluster Functions from its tile. A restart without a matching POC receipt is reported separately.

## Optional cluster display

Keep the existing Cluster Functions, map and renderer installed. The display option starts off. The background check verifies app.js, full_map.js and hud_overlay.js together. Tested builds include TheoneLT83 Cluster Functions 0.9.162, 0.9.163, 0.9.166, 0.9.167, 0.10.3, 0.10.4, 0.10.5, 0.10.6, 0.10.7, 0.11.0, 0.12.0, 0.12.1, 0.13.0–0.13.2, 0.14.0–0.14.1, 0.15.0–0.15.6 0.16.0, 0.17.0, 0.17.2 and 0.18.0–0.18.4. Stable releases after 0.11.0 can reuse any one of these exact file sets. Existing settings are retained. The camera and POC checks are independent.

With Cluster display enabled, a newer stable 0.x install with changed files shows **Verifying release**. Leave iDrive online for about five minutes. The existing background service fetches the exact installed public tag from TheoneLT83/Cluster-apps and checks the package digest and all three local files. It does not search for updates, use the private reports token or upload files. Only the fingerprints are cached. No network is needed for a known set or after successful verification. If verification fails, reconnect, switch Cluster display off, wait for **Off**, then switch it on again.

THE 7 checks the BC page, renderer and HUD interfaces separately. If optional hooks change, **Ready: Stock layout** or **Ready: No alerts** indicates which features are unavailable. A breaking page change shows **Display changed** and requires a THE 7 update. Mixed or modified files, prereleases and unknown major versions are not adapted. Turn Cluster display off and wait for **Off** to restore the verified original files.

**On** is your saved preference. **Ready** confirms that the background check applied it. The Cluster display row shows the detected Cluster Functions version. If it says **Version not supported**, check the Store for updates to THE 7. File, permission and backup problems are reported separately; the helper will not overwrite unrecognized files.

1. Open **Cluster display**, turn **Cluster display** on, then wait for **Ready** (about 40 seconds). This confirms the files on disk. Restart Cluster Functions to load them.
2. Select a map blend width, a speed digit style and a horizontal and vertical position for the right widget. Speed and units still come from Cluster Functions. Cameras retain their original map blend and alerts retain their original position.
3. Use **BC** on the full-screen map to select the battery or DPF page. Each can be switched off separately. The pages need a running engine and live readings. Pausing briefly on a page starts its first read; the battery page normally refreshes every five seconds and DPF every ten seconds. Missing readings show dashes.

The G12 main battery reading uses negative current for charging and positive for discharge. Aux circuit and Aux DC/DC show the N2 rail voltage and converter current. These do not measure the auxiliary battery's net current or charge percentage. Neither page estimates battery health.

The DPF page reuses fresh D83 request and activity readings from the dashboard or alert monitor. Otherwise it can infer activity from high temperature and falling measured soot. **Since regen** shows distance covered. **To avg. interval** and **Est. time** refer to the historical average, not the next regeneration. Both show dashes when a request or active cycle is detected or the average is reached. Time also needs a usable average speed for the current cycle.

**Restore before uninstalling:** disconnect Night Panel as described above, then turn **Cluster display** off, wait for **Off**, then restart Cluster Functions. This restores both original display files from verified backups without undoing the green-light fix. Removing THE 7 settings alone is not a restore. If either file was independently modified or a backup is missing, keep the option off and reinstall Cluster Functions from its original source.

### DPF alerts

1. Update both THE 7 packages to **0.9.3**. Keep a [supported Cluster Functions build](#optional-cluster-display) installed. In Cluster Functions, enable **Info bar** for the cluster and **Displays on HUD** for the head-up display.
2. In **THE 7 → Cluster → Display**, switch on **Cluster display** and **DPF alerts**. **DPF page** controls the separate BC page. It can stay off.
3. Wait for **Ready**, then restart Cluster Functions to load the updated files. Keep Cluster Functions running with both displays available. You can close THE 7 and DPF Monitor.

With the engine running, a supported D83BX7C0 DDE can trigger three silent banners, each shown for up to six seconds:

| Banner | What triggered it |
| --- | --- |
| Requested | The engine requested regeneration and has not yet started it. |
| Active | The engine reports regeneration in progress. An orange filter icon remains while it is active. |
| Complete | Regeneration is inactive and the successful-regeneration count increased by one from a reading taken during the active cycle. |

If monitoring begins during a regeneration, the first notice can be **Active**. A pause clears the icon without announcing completion. The monitor ignores stale, simulated and inferred states. Brief interruptions do not replay alerts.

The overlays use the cluster info bar and available HUD data space. A narrow HUD layout may fit only the icon. Warnings, cameras, calls and green-light cues take priority. Interrupted banners are discarded; the icon returns if regeneration is still active. The alerts were tested offline, not verified on a vehicle.
