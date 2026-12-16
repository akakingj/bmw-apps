# Vehicle Power Down

**Archived:** Use **Vehicle power** in [Cluster Light Keeper](../cluster_light_keeper) 0.3.0 or later. The same vehicle pairing applies. The instructions below cover the historical standalone release.

This iDrive 7 release is paired to one enrolled G12. It is not a general-purpose BMW shutdown tool.

With the engine off, transmission in Park and the parking brake applied, open **Vehicle Power Down** and press **Check vehicle**. When all four checks pass, press **Power down** within 12 seconds. Leaving the screen or losing focus cancels confirmation.

The app reads the vehicle identity and body state, checks the transmission, parking brake and engine speed, and confirms zero road speed from both the engine controller and iDrive. It repeats these checks immediately before sending one request. A missing or unexpected reading blocks shutdown.

The app uses BMW's parked state request with a short afterrun. It does not stop the engine, initiate a diagnostic session, unlock the car, or force a shutdown. It never retries a refused or unconfirmed request. A positive reply confirms acceptance; it cannot tell you when the vehicle networks finish going to sleep.

The package contains a salted PBKDF2 verifier for the enrolled car. It contains neither the VIN nor enrollment keys. The check is local and can distinguish a matching VIN; the verifier is not a secret or a substitute for access control.

The request was checked against the BMW job interpreter. The head unit path has passed offline simulations only. It still needs a parked test on the enrolled vehicle.
