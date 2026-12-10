# Cluster Light Keeper

Install **Cluster Light Keeper** from the AlexP50 BMW Apps source on the iDrive 7 Store. The Store installs its background tool as a dependency. Keep Cluster Functions connected to its original Store source. Install the keeper while the correct colours still work; after the next full iDrive boot, open the keeper and look for **Profile protected**.

On first use the keeper saves profile B only if Cluster Functions already has it set and its saved camera learning agrees (green 2, red 0). While the head unit is awake the background tool checks about every 40 seconds, skipping Store deployments in progress. If a compatible update resets the profile, it restores that single setting and preserves all other settings. If the installed version no longer describes B as green 2, red 0, or learned values contradict the profile, the tool leaves it alone.

The same check repairs the green-light gong when the installed Cluster Functions build uses the known numeric request and the BMW audio interface confirms the expected enum names. It keeps a backup of the latest original source in the background tool's data directory and changes only the gong request. This check is independent of whether the camera profile has been saved. Builds with a different request or audio interface are left alone.

**Gong request ready** means the fix is on disk. It takes effect the next time Cluster Functions starts. The background helper does not restart Cluster Functions or verify that the car's speakers played the gong. If settings were restored while the app was running, the next app start will load them too. Uninstall the tool as well as the app to stop checking; reinstalling Cluster Functions from its original Store source restores its supplied app files.

## MINI_POC preview

With the car in Park and iDrive awake, tap **Play MINI_POC**. This tests the exact MINI recording stored on the head unit. The app requests a short overlay and releases its own connection afterwards. A successful request still needs a listening check; it does not prove that the speakers played it. This preview leaves the automatic green-light gong and the BMW sound theme as they are.
