# DPF Monitor

**DPF Monitor 0.5.0** is a read-only diesel particulate filter monitor for BMW MGU / iDrive 7. The Sport overview puts soot mass and exhaust temperature on either side of the G12. The centre shows the estimated distance and driving time to the next regeneration, the request while waiting for it to start, or the estimated time and distance left in the current cycle.

Tap the soot dial for **Soot trend**, the car for **Regeneration**, or the temperature dial for **Details**. The bottom strip links to filter health, regeneration and sensor readings. **Diagnostic link** shows the underlying engine data.

## Cluster and HUD alerts

This standalone dashboard is also built into [Seven](../cluster_light_keeper#dpf-monitor), formerly Cockpit Tools. To keep your supported preferences, leave DPF Monitor installed while updating **Seven background check** and **Seven** to 0.8.0. [Cluster and HUD alerts](../cluster_light_keeper#dpf-alerts) are separate and require a supported Cluster Functions build and a D83BX7C0 DDE (engine controller).

The cluster and HUD can show **Requested**, **Active** and **Complete**. The orange filter icon stays visible during active regeneration. A pause clears the icon. **Complete** requires both an end to active regeneration and an increase of one in the DDE's successful-regeneration count (`44B8`) relative to the count observed during that cycle. A pause, a lost signal or an estimated progress of 100% cannot confirm completion.

## What it reads

- DPF soot mass from DID `44BE`, with simulated and corrected channels retained for comparison
- exhaust temperature before the DPF
- DPF differential pressure
- coolant temperature from the native vehicle signal
- regeneration request and status codes
- estimated regeneration progress, time remaining and distance remaining
- estimated driving time and distance until the next regeneration starts
- distance, time and fuel since the last successful regeneration
- average regeneration interval and stored successful-regeneration count
- oil ash mass and BMW CBS remaining service distance

The app identifies the DDE with UDS `22 F1 50` at address `0x12`. The reviewed catalog covers D70BX7A0, D75BX7A0 and D83BX7C0. These definitions come from the public EdiabasX SGBD documentation and are kept as a small reviewed subset in `catalog.js`.

## Safety model

The reader uses `kit/runtime/readonly-diag.js`. That transport accepts only read operations and rejects diagnostic sessions, resets, DTC clearing, security access, dynamic identifiers, writes, I/O controls, routines and downloads before they can reach the car. The app never forces a regeneration and never resets learned DPF or CBS values.

On D83BX7C0, request codes `4`, `5` and `6` in `44BB` indicate a request. Bit mask `0x02` in the 32-bit operating mode `467E` indicates active regeneration. The two samples must be live, at most 12 seconds old and no more than six seconds apart. All-ones placeholders are rejected. This interpretation was checked against offline EDIABAS simulation.

Without that pair, **Regeneration inferred** requires a hot pre-filter temperature and a falling measured soot trend. Inference and demo data never trigger cluster or HUD alerts. Other live fields reject cached readings and samples older than 15 seconds.

During a confirmed or inferred regeneration, the app estimates progress from the first observed soot mass to the configurable end target (6 g by default). Remaining time uses the measured burn rate in grams per minute. Remaining distance uses that time and the session's average moving speed. **Learning soot burn rate** means there are too few usable readings for an estimate. Changing the target only affects the display.

The next-regeneration projection subtracts distance since the last successful regeneration (`44BF`) from the learned average interval (`44C7`). Driving time uses the average speed over that interval, calculated with operating time (`44B7`), or current speed when a usable average is unavailable. The engine can start earlier or later as driving conditions change. During regeneration the overview switches to the current cycle.

## Build and preview

```powershell
python kit/tools/build.py dpf_monitor
node kit/tools/preview.js dpf_monitor --demo on
```

Use Settings → Demo data → Always to inspect the UI without a car.
