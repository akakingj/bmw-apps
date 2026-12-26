# DPF Monitor

**DPF Monitor 0.5.1** is a read-only diesel particulate filter monitor for BMW MGU / iDrive 7. The Sport overview puts soot mass and exhaust temperature on either side of the G12. The soot scale starts at 0–60 g and expands in 20 g steps as needed. The centre changes with the engine’s regeneration state:

| Sport display | Meaning |
| --- | --- |
| Since last regeneration | Distance and engine running time since the last successful regeneration. |
| Regeneration requested | The engine has requested a cycle but has not started it. |
| Remaining this cycle | Estimated distance and time left in an active cycle. The progress bar appears when enough measured soot data is available. |

Tap the soot dial for **Soot trend**, the car for **Regeneration**, or the temperature dial for **Details**. The bottom strip links to filter health, regeneration and sensor readings. **Diagnostic link** shows the underlying engine data.

## Cluster and HUD alerts

This standalone dashboard is also built into [THE 7](../cluster_light_keeper#dpf-monitor), formerly Cockpit Tools. To keep your supported preferences, leave DPF Monitor installed while updating **THE 7 background check** and **THE 7** to 0.8.10. [Cluster and HUD alerts](../cluster_light_keeper#dpf-alerts) are separate and require a supported Cluster Functions build and a D83BX7C0 DDE (engine controller).

The cluster and HUD can show **Requested**, **Active** and **Complete**. The orange filter icon stays visible during active regeneration. A pause clears the icon. **Complete** requires both an end to active regeneration and an increase of one in the DDE's successful-regeneration count (`44B8`) relative to the count observed during that cycle. A pause, a lost signal or an estimated progress of 100% cannot confirm completion.

## What it reads

- DPF soot mass from DID `44BE`, with simulated and corrected channels retained for comparison
- exhaust temperature before the DPF
- DPF differential pressure
- coolant temperature from the native vehicle signal
- regeneration request and status codes
- distance, time and fuel since the last successful regeneration
- average regeneration interval and stored successful-regeneration count
- oil ash mass and BMW CBS remaining service distance

The app identifies the DDE with UDS `22 F1 50` at address `0x12`. The reviewed catalog covers D70BX7A0, D75BX7A0 and D83BX7C0. These definitions come from the public EdiabasX SGBD documentation and are kept as a small reviewed subset in `catalog.js`.

**Differential pressure:** Sport and Health use the engine-corrected value (`44F8`) on D83BX7C0 when it is available and fresh. Otherwise they show the raw reading (`44ED`). On D83BX7C0, **Details** lists both channels separately. Either reading can be negative, even after correction. The app preserves the sign and highlights negative values in amber on Sport rather than replacing them with zero.

**Optional D83 readings:** If the DDE rejects `44F8` or `4B52` as unsupported, the reader skips that channel for the rest of the session. A timeout or invalid reply pauses retries for one minute. The other readings continue.

## Comparing intervals

Open **Regeneration**, or choose **History → Compare intervals**. **To average interval** subtracts distance since the last successful cycle (`44BF`) from the engine’s historical average interval (`44C7`). For example, 300 km covered against a 400 km average leaves 100 km to the average. It does **not** mean regeneration will start in 100 km.

To estimate time to the average, the app divides the remaining distance by this cycle’s average speed. It calculates that speed from distance and engine running time (`44B7`) since the last successful cycle. It needs at least 1 km and 10 minutes, with a resulting average speed of 1–180 km/h. Without a usable average speed, the time stays blank. Current speed is never substituted.

The app stops showing distance and time to the average once the average is reached or regeneration is requested or active. The interval percentage can exceed 100%.

On D83BX7C0, **Avg. soot at start** (`4B52`) is an optional historical mean. It is not a trigger threshold. If unavailable, the page shows **Completed cycles** instead.

## Reading the active cycle

On D83BX7C0, request codes `4`, `5` and `6` in `44BB` indicate a request. Bit mask `0x02` in the 32-bit operating mode `467E` indicates active regeneration. The two samples must be live, at most 12 seconds old and no more than six seconds apart. All-ones placeholders are rejected. This interpretation was checked against offline EDIABAS simulation.

Without that pair, **Regeneration inferred** requires a hot pre-filter temperature and a falling measured soot trend. Inference and demo data never trigger cluster or HUD alerts. Other live fields reject cached readings and samples older than 15 seconds.

During a confirmed or inferred regeneration, the app estimates progress from the first observed soot mass to the configurable end target (6 g by default). Remaining time uses the measured burn rate in grams per minute. Remaining distance uses that time and the vehicle’s speed during the active cycle. **Learning soot burn rate** means the app cannot yet estimate a finish. Changing the target only affects the display.

## Safety model

The reader uses `kit/runtime/readonly-diag.js`. That transport accepts only read operations and rejects diagnostic sessions, resets, DTC clearing, security access, dynamic identifiers, writes, I/O controls, routines and downloads before they can reach the car. The app never forces a regeneration and never resets learned DPF or CBS values.

## Build and preview

```powershell
python kit/tools/build.py dpf_monitor
node kit/tools/preview.js dpf_monitor --demo on
```

Use Settings → Demo data → Always to inspect the UI without a car.
