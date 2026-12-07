# Cluster Light Keeper

Install **Cluster Light Keeper** from the AlexP50 BMW Apps source on the iDrive 7 Store. The Store installs its background tool as a dependency. Keep Cluster Functions connected to its original Store source. Install the keeper while the correct colours still work; after the next full iDrive boot, open the keeper and look for **Profile protected**.

On first use the keeper saves profile B only if Cluster Functions already has it set and its saved camera learning agrees (green 2, red 0). While the head unit is awake the background tool checks about every 40 seconds, skipping Store deployments in progress. If a compatible update resets the profile, it restores that single setting and preserves all other settings. If the installed version no longer describes B as green 2, red 0, or learned values contradict the profile, the tool leaves it alone.

The keeper does not patch Cluster Functions or restart it. If the running copy has cached the old setting, reopen it or let it reload at the next full iDrive boot. The screen reports saved settings; it does not verify a camera reading. Uninstall the background tool as well as the app to stop checking.
