# Pakka GUI Milestone 3 Verification — Windows Installers & Android APK

- **Date**: 2026-12-02
- **Repository / Branch**: `mapleluvr/pakka-gui` (`gui/m3-packaging` targeting `dev`)
- **Upstream Base**: `mapleluvr/pakka` `dev @ 1c2d68b5ea6ed297200052dec36699bf34680eb4` (PR #29 merged), `mapleluvr/pakka-gui` `dev @ eb6b2df8c0951b570b6d6e233216a9841511b7db` (PR #1 merged)
- **Environment**: Windows 11 x64, Node.js `v24.15.0`, Rust `1.94.1`, `@tauri-apps/cli 2.13.0`, Android SDK API 36/37, NDK `28.2.13676358`, JDK `21.0.3`, Android Emulator `Medium_Phone_API_36.1` (`x86_64`)

## Scope & Fixes Verified

1. **Windows Native Installers (NSIS & MSI) and `pakka://` Protocol Registration**
   - Added `@tauri-apps/cli` (`2.13.0`) workspace tooling and `tauri:windows` / `tauri:android:apk` / `tauri:android:apk:debug` scripts.
   - Updated desktop single-instance handler (`apps/tauri/src-tauri/src/lib.rs`) to unminimize and focus the `main` window when a secondary instance forwards a `pakka://` deep link.
   - Built both NSIS (`Pakka GUI_0.1.0_x64-setup.exe`) and WiX MSI (`Pakka GUI_0.1.0_x64_en-US.msi`) bundles.
   - Verified silent NSIS install into an isolated temp directory, `HKCU\Software\Classes\pakka` (`URL Protocol` + `shell\open\command`), live launch + single-instance forwarding of `pakka://pair?...` (`exit=0` on forwarded instance while primary stayed alive), and silent uninstall with zero registry or file residue.

2. **Android Tauri v2 APK Build & Real Emulator End-to-End Verification**
   - Built `app-x86_64-debug.apk` (Android Emulator E2E) and compact stripped `arm64-v8a` Release APK (`17,427,737` bytes unsigned; `17,489,072` bytes zipaligned + debug-signed for local sideloading).
   - Verified `AndroidManifest.xml` inside the built APK declares `dev.pakka.gui.MainActivity` (`android.intent.action.VIEW` with `pakka://` scheme) and `dev.pakka.gui.PakkaShareActivity` (`ACTION_SEND` / `ACTION_SEND_MULTIPLE` for `*/*`).
   - Fixed two real runtime UI issues caught during live Android Emulator visual inspection:
     - `.fleet-modal` dialogs mount outside `.workspace` and previously lacked `--app-*` semantic color tokens (`style.css`, `fleet-experience.css`), causing transparent modal surfaces and unstyled buttons on both Desktop and Android.
     - Native Tauri WebViews (`fleet.hostKind === "tauri"`) previously attempted browser Web Push ServiceWorker registration/clear (`main.tsx`), triggering spurious notification warnings on startup.
   - Verified end-to-end on Android Emulator `Medium_Phone_API_36.1` against an isolated Ed25519 mock Pakka node (`adb reverse tcp:18899`):
     - Clean Home launch with zero spurious ServiceWorker warnings and zero horizontal overflow.
     - Real `ACTION_VIEW` `pakka://pair?...` intent opens opaque Pair Modal (`rgb(241, 241, 241)` surface, `rgb(0, 0, 0)` primary button).
     - Live Rust Ed25519 TOFU + `/pakka-webui/token-exchange` + encrypted native vault storage (`tokenExchanged=1`, `bearerRequests=6`), zero token leakage into WebView `localStorage`/`sessionStorage`, and paired host card rendered on Home.
     - Real `ACTION_SEND` Share Sheet intent routed through `PakkaShareActivity` -> bottom-nav `投递` badge `1` -> opaque Share Delivery Modal -> delivered into target Conversation Composer draft (`Android Real E2E\nVerify end-to-end Share Sheet delivery from Android APK`) -> `gui_share_ack` drained native share inbox to `0` items with zero horizontal overflow.

## Automated Regression Gate

- `npm run check` (4 workspaces): PASS
- `@pakka/gui-app`: `27/27` PASS (including real Chromium production React 19 security suite and M3 CSS/Tauri regression guard)
- `@pakka/gui-fleet`: `39/39` PASS
- `@pakka/gui-tauri-bridge`: `22/22` PASS
- Rust `cargo test` (`pakka-gui-host-core` + `pakka-gui-native`): `21/21` PASS
- **Total**: `109/109` PASS, `0` failed, `0` skipped

## Release Artifacts & Local Evidence (Not Committed to Git)

- **Local Verification Evidence Bundle**: `pakka-gui-m3-evidence-2026-12-02.zip` (`1,981,400` bytes)
  - Overall SHA-256: `162dbeb0da87f87640b7762e91bdf3858840be5802e6c66f489001f91d9b570d`
- **Built Local Binaries (SHA-256)**:
  - `Pakka GUI_0.1.0_x64-setup.exe` (`4,696,968` bytes): `b5e1c1f8343ae771648682af37d11d6fcacbbd227c4df6e064f2880e5b6af857`
  - `Pakka GUI_0.1.0_x64_en-US.msi` (`6,144,000` bytes): `0338ef5688e699340a78286f15511efe1c4c2bc8a1275b107b48a625f980d649`
  - `pakka-gui-native.exe` (`14,721,536` bytes): `6408eec6f9cca95f9659320092e06f175e71ee46eebe97856e73324853306763`
  - `pakka-gui-0.1.0-arm64-release-unsigned.apk` (`17,427,737` bytes): `ba78af59f66a149397c3bcdd257c0775715a559ddfb07847f08426d5042c2c7d`
  - `pakka-gui-0.1.0-arm64-release-debugsigned.apk` (`17,489,072` bytes): `567027a767e835f780edf6a04a9c037f5420d71e7b6d0ad93d0a9ab58ba95660`

## Known Scope Boundaries / Limitations

- Android end-to-end verification was executed on Android Emulator `Medium_Phone_API_36.1` (`x86_64`) against an isolated Ed25519 mock Pakka node over `adb reverse`; physical-device sideloading and multi-host P2P networking (Milestone 4) remain intentionally deferred pending user P2P research alignment.
- Release ARM64 APK signing uses Android Studio's local debug keystore for sideloading only; production release keystore management and iOS packaging are deferred.
- Local `127.0.0.1:8854` Pakka WebUI instance was untouched.
