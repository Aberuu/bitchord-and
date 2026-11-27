# BitChord Android Setup & Multi-Platform Guide

BitChord Mobile (`bitchord-and`) shares its Rust core crates (`core-auth`, `core-youtube`, `core-lyrics`, `core-stats`, `core-downloads`, `core-sources`, `core-integrations`) and React 19 UI (`web/app`) with BitChord Desktop on a unified Tauri v2 architecture.

## 1. Local Android Build Prerequisites (Windows)

1. **Android Studio & SDK/NDK**
   - Install Android Studio and open **SDK Manager**.
   - Install **Android SDK Platform 35**, **Android SDK Build-Tools**, and **NDK (Side by side)**.
   - Set environment variables:
     ```powershell
     setx ANDROID_HOME "$env:LOCALAPPDATA\Android\Sdk"
     ```
2. **Java 17+**
   - Ensure `JAVA_HOME` points to JDK 17 or newer (Android Studio bundles JetBrains Runtime / JDK, or use Eclipse Adoptium).
3. **Rust Android Targets**
   ```powershell
   rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
   ```
4. **Tauri CLI v2**
   ```powershell
   cargo install tauri-cli --version "^2" --locked
   ```

## 2. Initialize & Run on Android

Run the helper script from the `bitchord-and` root to initialize the Tauri Android project, add `CAMERA` permission for QR scanning, and apply the local LAN `network_security_config.xml`:

```powershell
pnpm --dir web install
.\scripts\init-android.ps1
```

To run live on a USB-connected Android device (with USB Debugging enabled):

```powershell
cargo tauri android dev
```

To build an installable APK locally:

```powershell
cargo tauri android build --debug --apk --target aarch64
```

## 3. Desktop <-> Android QR Pairing on Wi-Fi

1. Sign in to YouTube Music (and optionally Spotify) on **BitChord Desktop**.
2. Open **Settings > Pair Mobile Device** (or **Account & Integrations > Pair Mobile (QR)**) on Desktop to display the pairing QR code.
3. On **BitChord Android**, tap **Scan Desktop QR** and point the camera at the Desktop screen.
4. Both devices must be on the same local Wi-Fi/LAN. If Android cannot reach Desktop, allow `bitchord-desktop.exe` on **Private networks** in Windows Defender Firewall.
5. Credentials are encrypted end-to-end with XChaCha20-Poly1305 using the ephemeral 32-byte key carried only inside the QR image.

## 4. Future iOS & macOS Roadmap

Because `bitchord-and` separates platform-specific shells cleanly inside Tauri v2:
- **iOS (on a Mac with Xcode):** run `cargo tauri ios init` and `cargo tauri ios dev` / `cargo tauri ios build`.
- **macOS Desktop:** `bitchord-dsk` / `src-tauri` builds natively on macOS once `core-playback` uses CoreAudio via `cpal`.
