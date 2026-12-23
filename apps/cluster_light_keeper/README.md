# Cockpit Tools

**Cockpit Tools 0.6.26** brings Green light, Display, Night Panel, Rear control and Vehicle power into one iDrive 7 menu. Use the iDrive dial or tap a row to choose an option. On **Display**, the illustration previews your settings; the status below reports whether the change has been applied.

Install or update **Cockpit Tools** and **Cockpit Tools background check** to **0.6.26** from AlexP50 BMW Apps. The app keeps the `cluster_light_keeper` package ID, so update your existing installation to retain your Keeper settings. For the Sport dashboard in iDrive, also install [DPF Monitor 0.5.0](../dpf_monitor).

## Night Panel

**Night Panel – one-time setup**

1. Update both packages. Open **Cockpit Tools → Night Panel → Connect apps**. This opts in to reversible changes to the matching Cluster Functions and Ambient Config files. It does not enable display cards. Wait up to 40 seconds for **Ready** for each installed app.
2. **Restart Cluster Functions and Ambient Config once after Ready** so their running code picks up the changes. Ready is a file check only. If the check stays pending, verify that the Store installed the matching background check.
3. For map hiding, turn on **Fullscreen map** in Cluster Functions, select **Central display area → Map view** in BMW’s cluster settings and start a phone map. Keep speed visible. For a first check while parked, have the custom lighting scene and the phone map visible.
4. Choose **Activate** or press the saved favorite. The center screen goes black only after at least one of the following: the renderer reports the map hidden, the BMW cluster brightness setting reads back minimum, Ambient Config acknowledges a zero-brightness scene, or BMW confirms switching off the original lighting. The HUD or rear displays alone cannot trigger blackout.
5. Tap the black screen, press the dial or use the favorite again to return. **Last activation** reports the results separately. A failure also brings back the results automatically and requests restoration. On the fallback bar choose **Wake**. Leaving the app or losing focus also requests restoration.

- **Cluster Functions**: Map hidden refers to the hosted phone map only. An idle feed, a call or a protected view may leave it visible. Camera views, Check Control, high temperatures, low tyres, speed and green-light alerts take priority. BMW dials, telltales and BMW navigation are not covered. The separate −10 brightness request is skipped if the existing display layout cannot be preserved (**Layout protected**).
- **Ambient Config 2.8.24** (`ambient_config2`): its own dimmer temporarily sets custom scenes to zero, while keeping warning effects and BMW-controlled lamps separate. **Scene at zero** is feedback from the app, not an optical reading. Original BMW colours use the vehicle settings with readback, saving the previous selection. If the integration is waiting for a restart, start Ambient Config again. Unknown or modified donor builds are skipped.
- **Disconnect**: Night Panel → Shortcut → Disconnect apps, wait for the background check, then restart both apps. The exact original Ambient Config control file is restored. The optional Display settings are independent; if enabled, they retain the Cluster Functions integration.

Offline tests cover Ambient Config 2.8.24 and Cluster Functions 0.9.162, 0.9.163, 0.9.166, 0.9.167 and 0.10.3. Physical brightness and actual renderer behavior still need an in-car check.

**Physical shortcut (optional, off by default)**

1. In **Night Panel → Shortcut**, switch **Shortcut** on.
2. In **Apps → Installed apps**, highlight **Cockpit Tools** without opening it. Hold an unused programmable favorite button (1–8, where available) until iDrive confirms. The app cannot assign a number for you.
3. Press the favorite to activate and press it again to wake. All favorites that launch Cockpit Tools share this behavior. A normal tile launch never activates Night Panel. Switch **Shortcut** off to return to regular favorite behavior.

This depends on iDrive accepting the tile as a favorite and sending a bookmark event. If it refuses the assignment or opens the normal page, use **Activate** instead.

Night Panel requests minimum brightness offset (−10) only for an active HUD, and switches off supported ambient lighting, active reading lights and visible rear displays. On return it lists confirmed changes. A control that cannot be read is skipped. After an interruption use **Restore** to retry any pending settings. If you changed a setting yourself, the app leaves that choice alone.

This is a black foreground view, not a physical backlight switch. The factory instrument cluster, warning indicators, button illumination and courtesy lights remain under BMW control. Availability of individual controls varies by vehicle. Tested offline; vehicle behavior is not yet verified.

## iDrive controller

Turn the dial to highlight a control and press to select it. With the full-screen canvas in focus, Cockpit Tools can also read the front iDrive controller directly when the renderer does not forward input. The log reports the selected source as `iDrive input: renderer` or `iDrive input: FrontCCU`. The app ignores direct dial events under popups and while iDrive owns the native bar.

## Rear control

Open **Rear control** for G12 rear climate, seat adjustments, massage, shades, lights and entertainment. The available controls depend on the car's equipment. If you only want these features, **Rear Comfort** remains available separately.

Tap a seat on the overview to open its controls. Tap an orange marker or choose a seat part in the list. Selecting a marker does not move the seat. Hold a direction to move it. Release or slide off to end the hold. **Stop adjustment** cancels the app's sequence; the car may continue a preset it already accepted.

On **Shades**, use the door and rear window controls or the two separate **Panoramic roof shades** buttons. Each roof button sends one press and release for the selected fabric shade, with no command to the glass. The position comes from the car. A dash means it is unknown.

On **Lighting**, each rear seat has a reading light and a courtesy light. Reading light buttons appear only when BMW FlexLight is connected and reports the respective seat. After a tap the app checks that seat's reported mode. This is not a measurement of light output.

Use the overhead switches for the courtesy lights. FlexLight can report interior mode for a seat but its interior light switch is cabin-wide. Cockpit Tools does not operate that switch. If FlexLight is unavailable, all four rows refer to the roof switches. The rear cabin illustration is generated artwork.

On **Climate**, the large numbers show the rear settings. **Set 22°C** is a shortcut for that side. **Sync** asks BMW to mirror the front climate settings at the rear.

### Executive Lounge

1. Park with the front passenger seat empty and the travel path clear. Open **Rear control → Seats → Right rear → Lounge on**.
2. Select a supported **front passenger** preset. **Overwrite M# and start** replaces that preset with the current passenger position. Choose **Start without saving** for the original sequence with no passenger recall.
3. With memory selected, Lounge waits for BMW to confirm the save before moving the front seat forward, extending the footrest and requesting the right rear preset. A missing confirmation stops the sequence; the preset may still have been written.
4. **Lounge off (M#)** requests footrest retraction and the rear reset. After BMW confirms that reset, the app requests the same passenger preset. It reports a return only after BMW confirms the position was reached.

Keep the car stationary for the memory sequence. If BMW cannot confirm a step, check the seats before retrying. The selected slot survives changing pages in the running app. **Forget return** or restarting the app clears the association, not the BMW preset. Do not change that preset until you've returned the seat. The memory sequence has been tested with simulated BMW signals, not in a vehicle.

## Vehicle power

The battery monitor and shutdown rows follow the iDrive controller's focus. Neither row is highlighted by default.

On the paired BMW, stop the car, select Park, apply the parking brake and switch off the engine. Select **Vehicle power → Prepare shutdown**. When the checks pass, press **Confirm shutdown** within 12 seconds. Switching pages or losing focus cancels the pending confirmation. The app repeats the checks before sending one request. Acceptance does not confirm that the car has finished going to sleep.

### Weather and traffic

Choose **Vehicle power → Check DNS** for separate BMW DNS, local DNS and iDrive lookup results for Weather and RTTI. A local cached answer can still work when the modem's resolver refuses a request. The system lookup is skipped for an unknown configuration or known override. LTE and working DNS cannot establish whether the two apps received fresh data. The old direct TCP checks were removed because they could time out even with both services working.

![Simulated connection check and manual upload](../../docs/cockpit-0626/power-dns-services.png)

**Fix DNS** stays separate and rechecks the exact issue before making any change. Only the known AdGuard override, an empty BMW resolver list or both can offer this temporary repair. A failed upload or missing Weather data never triggers a repair.

### Private ConnectedDrive reports

After both updates, restart iDrive if prompted and allow a minute for the helper. While iDrive is awake, the existing background check records changes in resolver configuration and Weather cache size category / write time. It keeps up to 160 snapshots with a 15-minute checkpoint if unchanged. File age is not the age of the forecast. There is no verified RTTI feed timestamp. No background DNS probes, vehicle commands or uploads are scheduled.

The app keeps the latest 48 manual checks, repairs and upload samples locally. Tap **Vehicle power → Upload logs** to capture the six DNS results and BMW mobile status, save the sample and send the history through the custom Internet uplink. A successful upload shows a private GitHub issue number. No location, VIN, forecast contents, raw system logs, resolved addresses or credentials are included. If offline, the log stays on the MGU; tap again later. Reports remain in the private repository until removed separately.

**One-time pairing at home (owner only)**

1. Create a [fine-grained token](https://github.com/settings/personal-access-tokens/new?name=Cockpit%20Tools%20reports&target_name=alexp50&issues=write) restricted to **Only select repositories → bmw-connecteddrive-logs**, with **Issues: Read and write** and mandatory metadata read only. Use an expiration date. Keep the token out of chat, Git, command arguments and shared files.
2. With both packages updated, iDrive awake and the MGU SSH identity verified, run from the repo in an interactive PC terminal:

   ```text
   python tools/pair_connecteddrive.py MGU_IP --identity KEY_FILE --known-hosts VERIFIED_HOSTS_FILE
   ```

   Enter the token at the hidden prompt. The tool checks repository identity and privacy, then transfers it on SSH stdin to a mode-0600 file readable by the app owner outside app data. To unpair, repeat with `--remove` and revoke the token on GitHub. Repeat setup for an expired token or changed app UID. The public Store package never contains credentials.
3. Tap **Upload logs** once to verify private issue creation. The uploader checks the repository ID and visibility before each POST and does not follow redirects. This build targets the owner's dedicated private repository only.

### Battery monitor

Open **Vehicle power → Battery monitor**. It reads while this page has focus, normally once every five seconds. The monitor sends read requests only. Leaving the view, switching apps or losing focus clears the readings. BMW parked-load warnings stop sampling. **Prepare shutdown** and **Confirm shutdown** are unavailable in this view.

When both renderers are installed, Cockpit Tools connects to the iDrive 7 kit renderer first. It falls back to the Store renderer if needed. A change between the full-screen renderer and iDrive's built-in display keeps an open battery monitor running while the page has focus. It also preserves BMW stop warnings. Leaving the screen or losing focus still ends monitoring.

While the monitor is open, the cluster battery page mirrors its main and converter readings through a temporary numeric snapshot in RAM. The cluster resumes independent sampling on exit or after four seconds without a heartbeat. Both screens use unsigned main current with green **Charging** or amber **Discharging**; below 0.10 A they show **Balanced**. Converter current retains its own sign. After updating both packages, restart Cluster Functions to load the new card.

After a missed refresh the last reading is labelled with its age for up to 30 seconds from capture. The reserve estimate and accessory timer are hidden until there is fresh data. With a recent reading, a busy or timed-out request gets one earlier retry after two seconds. Other failures start at five seconds. Continued failures back off to 10, 20 and then 30 seconds. A missing optional field leaves other valid readings visible. BMW load warnings and accessory power off stop polling until you reopen the page. The rotating app log in `data/cluster_light_keeper.log` records battery monitor starts, changed failures and recovery, including request IDs, error codes and elapsed time. It does not record raw battery replies.

- **Main battery** highlights charging in green and discharging in amber. Amps and watts are net flow at the battery, not the charger output or total vehicle consumption. The mean uses up to one minute of readings. A change of direction or a gap resets the mean.
- **Estimated time to start reserve** means time to BMW’s upper starting reserve at the present discharge rate. It needs four consistent samples over at least 15 seconds and the car’s valid reserve margin in Ah. A dash means no estimate. It is not a prediction of loss of starting ability or an exact time when the car will shut down. **Accessory timer** shows the separate terminal 30B run-on time when BMW supplies a finite value.
- **Auxiliary battery** adapts to the reported power control unit. BUM shows auxiliary rail voltage, converter current and whole-Ah charge and discharge counters since reset. After at least 15 minutes of continuous readings, a net change above 2 Ah allows a conservative average current range instead of the counters. LTO can report charge, health, voltage and signed battery current. Its sign is shown as reported. Converter amps are not net battery amps.
- **Consumer status** shows climate, seat heaters, steering wheel heating, rear screens and exterior lights together. The count includes only confirmed active groups. **All off** requires all five groups to report off. An orange **On** means at least one monitored function in that group is on. **Off** requires explicit off readings. **Unavailable** means there was not enough information to tell. These are switch states, not measured watts.

These previews use simulated values.

![Vehicle power menu](../../docs/cockpit-0620/power-idle.png)
![Battery monitor and consumer status](../../docs/cockpit-067/discharge.png)
![Charging and LTO layout](../../docs/cockpit-067/charge.png)

## Screen previews

Rendered with simulated readings. The signal illustrates the saved profile, not a live traffic light.

![Green light and BMW gong](../../docs/cockpit-0620/green-light.png)
![Cluster display settings](../../docs/cockpit-050/keeper-display.png)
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

Keep Cluster Functions connected to its original Store source. Install Cockpit Tools while the correct colours still work. After the next full iDrive boot, open **Green light** and look for **Profile protected**.

On first use the helper saves profile B only if Cluster Functions already has it set and its saved camera learning agrees (green 2, red 0). While the head unit is awake the helper checks about every 40 seconds, skipping Store deployments in progress. If a compatible update resets the profile, it restores that single setting and preserves all other settings. If the installed version no longer describes B as green 2, red 0, or learned values contradict the profile, the tool leaves it alone.

The same check repairs the green-light gong when the installed Cluster Functions build uses the known numeric request and the BMW audio interface confirms the expected enum names. It keeps a backup of the latest original source in the background tool's data directory and changes only the gong request. This check is independent of whether the camera profile has been saved. Builds with a different request or audio interface are left alone.

A ready gong means the fix is on disk. It takes effect the next time Cluster Functions starts. The background helper does not restart Cluster Functions or verify that the car's speakers played the gong. If settings were restored while the app was running, the next app start will load them too. Uninstall the tool as well as the app to stop checking; reinstalling Cluster Functions from its original Store source restores its supplied app files.

## BMW gong

**Green light → Test gong** and the automatic alert request the same single BMW POC cue. BMW controls volume and mixing. Cockpit Tools ignores older volume preferences. A request without a playback confirmation does not prove that the gong sounded.

Leaving the page cancels pending tests. Calls and priority audio can still interrupt playback. Automatic green-light cues require a fresh low-speed reading. If Cockpit Tools cannot submit a cue, Cluster Functions can still use its existing gong.

Update the app and background check together. Restart iDrive and allow about 40 seconds for the check. When ready, reopen Cluster Functions if it loaded the previous code.

## Optional cluster display

Keep the existing Cluster Functions, map and renderer installed. The display option starts off. It accepts only the matching pair of app.js and full_map.js tested offline for TheoneLT83 Cluster Functions 0.9.162, 0.9.163, 0.9.166, 0.9.167 or 0.10.3. Other builds, mixed versions and modified files are skipped. The camera and POC checks are independent.

**On** is your saved preference. **Ready** confirms that the background check applied it. The Cluster display row shows the detected Cluster Functions version. If it says **Version not supported**, check the Store for a Cockpit Tools update. File, permission and backup problems are reported separately; the helper will not overwrite unrecognized files.

1. Open **Display**, turn **Cluster display** on, then wait for **Ready** (about 40 seconds). This confirms the files on disk. Restart Cluster Functions to load them.
2. Select a map blend width, a speed digit style and a horizontal and vertical position for the right widget. Speed and units still come from Cluster Functions. Cameras retain their original map blend and alerts retain their original position.
3. Use **BC** on the full-screen map to select the battery or DPF page. Each can be switched off separately. The pages need a running engine and live readings. Pausing briefly on a page starts its first read; the battery page normally refreshes every five seconds and DPF every ten seconds. Missing readings show dashes.

The G12 main battery reading uses negative current for charging and positive for discharge. Aux circuit and Aux DC/DC show the N2 rail voltage and converter current. These do not measure the auxiliary battery's net current or charge percentage. Neither page estimates battery health.

The DPF page uses the engine's regeneration status when fresh D83 readings are available from the alert monitor. Otherwise it can infer activity from high temperature and falling measured soot. The next distance and driving time are estimates based on previous intervals and driving data.

**Restore before uninstalling:** disconnect Night Panel as described above, then turn **Cluster display** off, wait for **Off**, then restart Cluster Functions. This restores both original display files from verified backups without undoing the green-light fix. Removing Cockpit Tools settings alone is not a restore. If either file was independently modified or a backup is missing, keep the option off and reinstall Cluster Functions from its original source.

### DPF alerts

1. Update both Cockpit Tools packages to **0.6.26**. Keep a [supported Cluster Functions build](#optional-cluster-display) installed. In Cluster Functions, enable **Info bar** for the cluster and **Displays on HUD** for the head-up display.
2. In **Cockpit Tools → Display**, switch on **Cluster display** and **DPF alerts**. **DPF page** controls the separate BC page. It can stay off.
3. Wait for **Ready**, then restart Cluster Functions to load the updated files. Keep Cluster Functions running with both displays available. You can close Cockpit Tools and DPF Monitor.

With the engine running, a supported D83BX7C0 DDE can trigger three silent banners, each shown for up to six seconds:

| Banner | What triggered it |
| --- | --- |
| Requested | The engine requested regeneration and has not yet started it. |
| Active | The engine reports regeneration in progress. An orange filter icon remains while it is active. |
| Complete | Regeneration is inactive and the successful-regeneration count increased by one from a reading taken during the active cycle. |

If monitoring begins during a regeneration, the first notice can be **Active**. A pause clears the icon without announcing completion. The monitor ignores stale, simulated and inferred states. Brief interruptions do not replay alerts.

The overlays use the cluster info bar and available HUD data space. A narrow HUD layout may fit only the icon. Warnings, cameras, calls and green-light cues take priority. Interrupted banners are discarded; the icon returns if regeneration is still active. The alerts were tested offline, not verified on a vehicle.
