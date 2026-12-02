# G15 instrument cluster and head-up display

## Captured configuration

The October 29, 2026 inspection used the head-unit capture at `out/downloads/head-unit-5e14f35a4092/files/`. Paths in the table are relative to that directory.

| Item | Observed value | Capture location |
| --- | --- | --- |
| MGU software | `O18_22w40.3-1-9`, `mgu-high`, `image-high-appl` | `usr/lib/os-release` |
| MGU hardware | `MGUVAR=high`, `HWGEN=18`, `HWREV=D1` | `run/etc/variant.env` |
| Instrument cluster variant | `high_4_1` | `run/variant/kombi/` |
| Head-up display variant | `high_4_1_with_hud` | `run/variant/kombi_hud/` |

The factory virtual-screen services in `lib/systemd/system/virtual-ic1.service` and `virtual-hud1.service` require the `basis_4_5` and `basis_4_5_with_hud` markers, respectively. Those conditions were unsatisfied in this capture.

## Upstream support

Upstream's `cluster-render` service draws to the instrument cluster and HUD on iDrive 7. Cluster Themes uses it for a full instrument panel, and HUD Widgets uses it for windshield readouts. [Cluster renderer](https://github.com/robertnisipeanu/idrive-apps/blob/1ad0d6d43e255815f09759a58179891f4de921ae/native/cluster-render/README.md) · [Cluster Themes](https://github.com/bimmer-lab/apps/blob/bfecc14c23053159a461fe39f8977fa9686d66bf/apps/cluster_themes/README.md) · [HUD Widgets](https://github.com/bimmer-lab/apps/blob/bfecc14c23053159a461fe39f8977fa9686d66bf/apps/idrive_hud_widgets/README.md)

## Open questions for this G15

- **Hardware and software identity.** Which cluster and HUD part numbers and software revisions are fitted to the car today? The saved markers identify the configured variants at the time of capture.
- **Factory display priority.** With a custom layout active on this G15, do BMW warning lights and Check Control messages remain visible? Do factory navigation prompts and camera views take priority when requested? Upstream also lists warning-light visibility as an open vehicle check. [Cluster Themes vehicle observations](https://github.com/bimmer-lab/apps/blob/bfecc14c23053159a461fe39f8977fa9686d66bf/apps/cluster_themes/README.md)
- **Return to stock.** Does disabling or removing the custom display restore the factory cluster and HUD through a head-unit restart? The existing capture covers the MGU filesystem. Recovery of the fitted cluster if normal removal fails still needs separate evidence.
