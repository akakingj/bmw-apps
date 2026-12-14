# Cluster Light Keeper

Install **Cluster Light Keeper** from the AlexP50 BMW Apps source on the iDrive 7 Store. The Store installs its background tool as a dependency. Keep Cluster Functions connected to its original Store source. Install the keeper while the correct colours still work; after the next full iDrive boot, open the keeper and look for **Profile protected**.

On first use the keeper saves profile B only if Cluster Functions already has it set and its saved camera learning agrees (green 2, red 0). While the head unit is awake the background tool checks about every 40 seconds, skipping Store deployments in progress. If a compatible update resets the profile, it restores that single setting and preserves all other settings. If the installed version no longer describes B as green 2, red 0, or learned values contradict the profile, the tool leaves it alone.

The same check repairs the green-light gong when the installed Cluster Functions build uses the known numeric request and the BMW audio interface confirms the expected enum names. It keeps a backup of the latest original source in the background tool's data directory and changes only the gong request. This check is independent of whether the camera profile has been saved. Builds with a different request or audio interface are left alone.

**Gong request ready** means the fix is on disk. It takes effect the next time Cluster Functions starts. The background helper does not restart Cluster Functions or verify that the car's speakers played the gong. If settings were restored while the app was running, the next app start will load them too. Uninstall the tool as well as the app to stop checking; reinstalling Cluster Functions from its original Store source restores its supplied app files.

## Automatic POC

Keeper requests the BMW bank's factory POC recording (BMW_POC.wav) when Cluster Functions signals green after red. The helper verifies the recording on the head unit and copies it into protected runtime storage so the app and overlay player can read it. The original sound bank stays untouched. If the verified recording or overlay route is unavailable, or the player rejects the request, Cluster Functions offers the existing gong.

After updating Keeper and its background tool, restart iDrive so the new socket can start. Wait for Keeper to show **POC selected**, then reopen Cluster Functions if it already loaded the old source. The status shows that the hook is installed; audio playback depends on the head unit's overlay support.
