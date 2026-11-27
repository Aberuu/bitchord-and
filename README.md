# BitChord Mobile (`bitchord-and`)

Unified Tauri v2 multi-platform mobile client for BitChord (Android initial release, architected for future iOS & macOS support), integrated with **BitChord Desktop** via end-to-end encrypted QR Pairing and local LAN Sync.

## Key Capabilities

- **Desktop QR Instant Sign-In:** Scan a single-use `bitchord://pair?...` QR code from BitChord Desktop using the native camera scanner (`tauri-plugin-barcode-scanner`) to transfer YouTube Music (and optional Spotify) sessions without typing credentials or cookies.
- **Auto LAN Pairing:** Saves the paired Desktop LAN endpoint and Sync PIN automatically for Listen Together parties and Desktop status checks.
- **Encrypted Mobile Vault:** Stores credentials on Android/iOS using XChaCha20-Poly1305 inside Tauri's sandboxed `app_local_data_dir()`.
- **Shared Core & Mobile-First Shell:** Reuses BitChord's Rust InnerTube proxy, lyrics, external sources (WebDAV/SMB/JioSaavn/addons), offline downloads, and SQLite listening stats behind a safe-area-aware mobile React UI.

## Quick Verification

```powershell
pnpm --dir web install
pnpm --dir web --filter @bitchord/app run typecheck
pnpm --dir web --filter @bitchord/app run test
pnpm --dir web --filter @bitchord/app run build
cargo test --workspace --lib --bins --exclude bitchord-mobile
cargo check --workspace
```

See [docs/MOBILE_ANDROID_SETUP.md](docs/MOBILE_ANDROID_SETUP.md) for Android SDK/NDK installation, APK building, and GitHub Actions CI details.
