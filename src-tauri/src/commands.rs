use crate::AppState;
use base64::Engine;
use core_auth::{
    app_data_dir, current_epoch_ms, decode_one_key, encode_one_key, DesktopSessionPersistence,
    OneKeyPayload, PairedDesktopConfig, StoredAddonConfig, YtAuthState, YtFetchParams,
};
use core_downloads::{DownloadRequest, DownloadedTrack, LocalTrack};
use core_integrations::{
    check_desktop_health, parse_pairing_qr, redeem_desktop_pairing, updater, CastDevice,
    CastLoadRequest, CastSessionState, CastSupportStatus, DesktopHealthSnapshot, DiscordNowPlaying,
    DiscordPresenceOptions, LastFmTokenAuth, MobileSyncStatus, ParsedPairingQr,
    ScrobbleConfigUpdate, ScrobbleState, ScrobbleTrack,
};
use updater::{UpdateCheckResult, UpdateTargetPlatform, UpdaterPrefsPayload};
use core_lyrics::HttpRequestParams;
use core_sources::{
    AddonHealthStatus, AddonProbeResult, RemoteTrackItem, ResolvedSourceStream,
    SourceCandidateTrack, SourcesSnapshot,
};
use core_stats::{
    save_file_bytes, BackupSummary, ListeningSampleInput, PeerDeviceSummary, PeerSyncResult,
    ReplayPeriod, ReplaySummary,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeCallResult {
    pub ok: bool,
    pub result: Option<Value>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
}

impl BridgeCallResult {
    fn success(value: Value) -> Self {
        Self {
            ok: true,
            result: Some(value),
            error_code: None,
            error_message: None,
        }
    }

    fn failure(code: &str, msg: impl Into<String>) -> Self {
        Self {
            ok: false,
            result: None,
            error_code: Some(code.to_string()),
            error_message: Some(msg.into()),
        }
    }

    fn from_anyhow(err: anyhow::Error) -> Self {
        let msg = err.to_string();
        let code = if msg.starts_with("unauthenticated:") {
            "unauthenticated"
        } else if msg.starts_with("forbidden:") {
            "forbidden"
        } else {
            "network"
        };
        Self::failure(code, msg)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopBootstrap {
    pub proxy_base_url: String,
    pub audio_tap_url: String,
    pub vibrancy_mode: String,
    pub minimize_to_tray: bool,
    pub version: String,
    pub platform: String,
    pub is_mobile: bool,
    pub app_mode: String,
}

fn current_platform_name() -> &'static str {
    if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "windows"
    }
}

fn default_mobile_device_name() -> String {
    if cfg!(target_os = "ios") {
        "BitChord iPhone".to_string()
    } else if cfg!(target_os = "android") {
        "BitChord Android".to_string()
    } else {
        "BitChord Mobile".to_string()
    }
}

#[tauri::command]
pub fn get_desktop_bootstrap(state: State<'_, AppState>) -> DesktopBootstrap {
    DesktopBootstrap {
        proxy_base_url: state.proxy.base_url().to_string(),
        audio_tap_url: String::new(),
        vibrancy_mode: "none".to_string(),
        minimize_to_tray: false,
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: current_platform_name().to_string(),
        is_mobile: cfg!(any(target_os = "android", target_os = "ios")),
        app_mode: "mobile".to_string(),
    }
}

#[tauri::command]
pub fn set_minimize_to_tray(_enabled: bool) -> Result<bool, String> {
    Ok(false)
}

#[tauri::command]
pub async fn bridge_call(
    method: String,
    params: Value,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BridgeCallResult, String> {
    let outcome = match method.as_str() {
        "ping" => BridgeCallResult::success(json!({
            "version": env!("CARGO_PKG_VERSION"),
            "protocol": 1,
            "browser": "mobile-webview",
            "capabilities": ["yt", "yt.auth", "yt.stats", "addon", "lyrics", "spotify", "discord"]
        })),
        "yt.fetch" => match serde_json::from_value::<YtFetchParams>(params) {
            Ok(req) => match state.yt_auth.yt_fetch(req).await {
                Ok(resp) => {
                    BridgeCallResult::success(serde_json::to_value(resp).unwrap_or(Value::Null))
                }
                Err(err) => BridgeCallResult::from_anyhow(err),
            },
            Err(err) => BridgeCallResult::failure("protocol", err.to_string()),
        },
        "yt.authState" => {
            let refresh = params
                .get("refresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let auth = state.yt_auth.auth_state(refresh).await;
            BridgeCallResult::success(serde_json::to_value(auth).unwrap_or(Value::Null))
        }
        "yt.selectChannel" => {
            let id = params
                .get("channelId")
                .and_then(Value::as_str)
                .unwrap_or("");
            match state.yt_auth.select_channel(id).await {
                Ok(auth) => {
                    let val = serde_json::to_value(&auth).unwrap_or(Value::Null);
                    let _ = app.emit(
                        "bridge://event",
                        json!({ "event": "yt.authState", "data": val }),
                    );
                    BridgeCallResult::success(val)
                }
                Err(err) => BridgeCallResult::from_anyhow(err),
            }
        }
        "yt.setConnected" => {
            let connected = params
                .get("connected")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            match state.yt_auth.set_connected(connected).await {
                Ok(auth) => {
                    let val = serde_json::to_value(&auth).unwrap_or(Value::Null);
                    let _ = app.emit(
                        "bridge://event",
                        json!({ "event": "yt.authState", "data": val }),
                    );
                    BridgeCallResult::success(val)
                }
                Err(err) => BridgeCallResult::from_anyhow(err),
            }
        }
        "lyrics.fetch" => match serde_json::from_value::<HttpRequestParams>(params) {
            Ok(req) => match state.lyrics.fetch_lyrics(req).await {
                Ok(resp) => {
                    BridgeCallResult::success(serde_json::to_value(resp).unwrap_or(Value::Null))
                }
                Err(err) => BridgeCallResult::from_anyhow(err),
            },
            Err(err) => BridgeCallResult::failure("protocol", err.to_string()),
        },
        "lyrics.permissions" => {
            let origins = params
                .get("origins")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            BridgeCallResult::success(json!({ "granted": origins }))
        }
        "lyrics.requestPermissions" => BridgeCallResult::success(json!({})),
        "addon.fetch" => match serde_json::from_value::<HttpRequestParams>(params) {
            Ok(req) => match state.lyrics.fetch_addon(req).await {
                Ok(resp) => {
                    BridgeCallResult::success(serde_json::to_value(resp).unwrap_or(Value::Null))
                }
                Err(err) => BridgeCallResult::from_anyhow(err),
            },
            Err(err) => BridgeCallResult::failure("protocol", err.to_string()),
        },
        "spotify.authState" => {
            let refresh = params
                .get("refresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let auth = state.spotify.auth_state(refresh).await;
            BridgeCallResult::success(serde_json::to_value(auth).unwrap_or(Value::Null))
        }
        "spotify.setConnected" => {
            let connected = params
                .get("connected")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            match state.spotify.set_connected(connected).await {
                Ok(auth) => {
                    let val = serde_json::to_value(&auth).unwrap_or(Value::Null);
                    let _ = app.emit(
                        "bridge://event",
                        json!({ "event": "spotify.authState", "data": val }),
                    );
                    BridgeCallResult::success(val)
                }
                Err(err) => BridgeCallResult::from_anyhow(err),
            }
        }
        "spotify.signIn" => BridgeCallResult::failure(
            "unsupported",
            "Transfer Spotify from BitChord Desktop by scanning the Desktop Pairing QR code.",
        ),
        "spotify.playlists" => {
            let offset = params.get("offset").and_then(Value::as_u64).unwrap_or(0);
            match state.spotify.playlists(offset).await {
                Ok(page) => {
                    BridgeCallResult::success(serde_json::to_value(page).unwrap_or(Value::Null))
                }
                Err(err) => BridgeCallResult::from_anyhow(err),
            }
        }
        "spotify.tracks" => {
            let pid = params
                .get("playlistId")
                .and_then(Value::as_str)
                .unwrap_or("");
            let offset = params.get("offset").and_then(Value::as_u64).unwrap_or(0);
            match state.spotify.tracks(pid, offset).await {
                Ok(page) => {
                    BridgeCallResult::success(serde_json::to_value(page).unwrap_or(Value::Null))
                }
                Err(err) => BridgeCallResult::from_anyhow(err),
            }
        }
        "spotify.playlist" => {
            let pid = params
                .get("playlistId")
                .and_then(Value::as_str)
                .unwrap_or("");
            match state.spotify.playlist_info(pid).await {
                Ok(info) => {
                    BridgeCallResult::success(serde_json::to_value(info).unwrap_or(Value::Null))
                }
                Err(err) => BridgeCallResult::from_anyhow(err),
            }
        }
        "spotify.searchTracks" => {
            let q = params.get("query").and_then(Value::as_str).unwrap_or("");
            match state.spotify.search_tracks(q).await {
                Ok(tracks) => {
                    BridgeCallResult::success(serde_json::to_value(tracks).unwrap_or(Value::Null))
                }
                Err(err) => BridgeCallResult::from_anyhow(err),
            }
        }
        "spotify.canvas" => {
            let tid = params.get("trackId").and_then(Value::as_str).unwrap_or("");
            match state.spotify.canvas(tid).await {
                Ok(url) => BridgeCallResult::success(json!({ "url": url })),
                Err(err) => BridgeCallResult::from_anyhow(err),
            }
        }
        "discord.state" => BridgeCallResult::success(
            serde_json::to_value(state.discord.state()).unwrap_or(Value::Null),
        ),
        "discord.connect" => BridgeCallResult::failure(
            "unsupported",
            "Discord sign-in runs on BitChord Desktop.",
        ),
        "discord.disconnect" => match state.discord.disconnect() {
            Ok(st) => BridgeCallResult::success(serde_json::to_value(st).unwrap_or(Value::Null)),
            Err(err) => BridgeCallResult::failure("internal", err.to_string()),
        },
        "discord.setEnabled" => {
            let on = params
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            match state.discord.set_enabled(on) {
                Ok(st) => BridgeCallResult::success(serde_json::to_value(st).unwrap_or(Value::Null)),
                Err(err) => BridgeCallResult::failure("internal", err.to_string()),
            }
        }
        "discord.presence" => {
            #[derive(Deserialize)]
            struct PresenceParams {
                track: Option<DiscordNowPlaying>,
                options: DiscordPresenceOptions,
            }
            match serde_json::from_value::<PresenceParams>(params) {
                Ok(p) => match state.discord.set_presence(p.track, p.options).await {
                    Ok(()) => BridgeCallResult::success(json!({})),
                    Err(err) => BridgeCallResult::from_anyhow(err),
                },
                Err(err) => BridgeCallResult::failure("protocol", err.to_string()),
            }
        }
        other => BridgeCallResult::failure("unsupported", format!("Unknown bridge method: {other}")),
    };
    Ok(outcome)
}

#[tauri::command]
pub async fn open_yt_sign_in(_keep_signed_in: Option<bool>) -> Result<(), String> {
    Err("Scan your BitChord Desktop QR code to sign in on mobile.".to_string())
}

#[tauri::command]
pub async fn sign_out_yt(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.yt_auth.sign_out().map_err(|e| e.to_string())?;
    let auth = state.yt_auth.auth_state(false).await;
    let _ = app.emit(
        "bridge://event",
        json!({ "event": "yt.authState", "data": auth }),
    );
    let sp_auth = state.spotify.auth_state(false).await;
    let _ = app.emit(
        "bridge://event",
        json!({ "event": "spotify.authState", "data": sp_auth }),
    );
    let _ = app.emit("auth://session-meta-changed", json!({}));
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSessionMeta {
    pub persistence: DesktopSessionPersistence,
    pub source: Option<String>,
    pub skip_sign_in_prompt: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedOneKeyPayload {
    pub key: String,
    pub has_pin: bool,
    pub expires_at_ms: Option<i64>,
    pub include_spotify: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnlockWithOneKeyResult {
    pub auth: YtAuthState,
    pub persistence: DesktopSessionPersistence,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeemPairingResult {
    pub auth: YtAuthState,
    pub persistence: DesktopSessionPersistence,
    pub paired_desktop: Option<PairedDesktopConfig>,
}

fn build_session_meta(state: &AppState) -> DesktopSessionMeta {
    DesktopSessionMeta {
        persistence: state.vault.session_persistence(),
        source: state.vault.ephemeral_source(),
        skip_sign_in_prompt: state.prefs.lock().skip_sign_in_prompt,
    }
}

#[tauri::command]
pub fn auth_get_session_meta(state: State<'_, AppState>) -> DesktopSessionMeta {
    build_session_meta(&state)
}

#[tauri::command]
pub fn auth_set_skip_sign_in_prompt(
    skip: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DesktopSessionMeta, String> {
    let snapshot = {
        let mut prefs = state.prefs.lock();
        prefs.skip_sign_in_prompt = skip;
        prefs.clone()
    };
    snapshot
        .save_to(&state.prefs_path)
        .map_err(|e| format!("Failed to persist sign-in prompt setting: {e}"))?;
    let _ = app.emit("auth://session-meta-changed", json!({}));
    Ok(build_session_meta(&state))
}

#[tauri::command]
pub fn auth_promote_temporary_session(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DesktopSessionMeta, String> {
    state
        .vault
        .promote_ephemeral_to_persistent()
        .map_err(|e| format!("Failed to save temporary session: {e}"))?;
    let _ = app.emit("auth://session-meta-changed", json!({}));
    Ok(build_session_meta(&state))
}

#[tauri::command]
pub fn auth_generate_one_key(
    include_spotify: bool,
    ttl_minutes: Option<u64>,
    pin: Option<String>,
    state: State<'_, AppState>,
) -> Result<GeneratedOneKeyPayload, String> {
    let snap = state.vault.snapshot();
    let yt_cookie = snap
        .yt_cookie_header
        .filter(|c| !c.trim().is_empty())
        .ok_or_else(|| "Sign in to YouTube Music first before generating a 1-Key Session.".to_string())?;
    let issued_at_ms = current_epoch_ms();
    let expires_at_ms = ttl_minutes
        .filter(|m| *m > 0)
        .map(|mins| issued_at_ms + (mins as i64) * 60_000);
    let spotify_sp_dc = if include_spotify {
        snap.spotify_sp_dc.filter(|s| !s.trim().is_empty())
    } else {
        None
    };
    let payload = OneKeyPayload {
        v: 1,
        yt_cookie_header: yt_cookie,
        yt_selected_channel_id: snap.yt_selected_channel_id,
        spotify_sp_dc: spotify_sp_dc.clone(),
        issued_at_ms,
        expires_at_ms,
    };
    let clean_pin = pin.as_deref().map(str::trim).filter(|p| !p.is_empty());
    let key = encode_one_key(&payload, clean_pin).map_err(|e| e.to_string())?;
    Ok(GeneratedOneKeyPayload {
        key,
        has_pin: clean_pin.is_some(),
        expires_at_ms,
        include_spotify: spotify_sp_dc.is_some(),
    })
}

async fn apply_and_validate_credentials(
    yt_cookie: String,
    channel_id: Option<String>,
    spotify_sp_dc: Option<String>,
    keep_signed_in: bool,
    source: &str,
    app: &AppHandle,
    state: &AppState,
) -> Result<YtAuthState, String> {
    let prev_data = state.vault.snapshot();
    let prev_eph = state.vault.ephemeral_snapshot();

    state
        .yt_auth
        .save_session(Some(yt_cookie), channel_id, keep_signed_in, source)
        .map_err(|e| e.to_string())?;
    if let Some(ref sp) = spotify_sp_dc {
        let _ = state.spotify.save_session(Some(sp.clone()), keep_signed_in);
    }

    let auth = state.yt_auth.auth_state(true).await;
    if !auth.signed_in {
        state.vault.restore_ephemeral(prev_eph);
        if keep_signed_in {
            let _ = state.vault.update(|d| {
                d.yt_cookie_header = prev_data.yt_cookie_header;
                d.yt_connected = prev_data.yt_connected;
                d.yt_selected_channel_id = prev_data.yt_selected_channel_id;
            });
        }
        state.yt_auth.invalidate_cache();
        return Err(auth
            .problem
            .unwrap_or_else(|| "YouTube rejected the transferred session.".to_string()));
    }

    let _ = app.emit(
        "bridge://event",
        json!({ "event": "yt.authState", "data": auth }),
    );
    if spotify_sp_dc.is_some() {
        let sp_auth = state.spotify.auth_state(true).await;
        let _ = app.emit(
            "bridge://event",
            json!({ "event": "spotify.authState", "data": sp_auth }),
        );
    }
    let _ = app.emit("auth://session-meta-changed", json!({}));
    Ok(auth)
}

#[tauri::command]
pub async fn auth_unlock_with_one_key(
    key: String,
    pin: Option<String>,
    keep_signed_in: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<UnlockWithOneKeyResult, String> {
    let decoded = decode_one_key(&key, pin.as_deref()).map_err(|e| e.to_string())?;
    let auth = apply_and_validate_credentials(
        decoded.yt_cookie_header,
        decoded.yt_selected_channel_id,
        decoded.spotify_sp_dc,
        keep_signed_in,
        "one_key",
        &app,
        &state,
    )
    .await?;

    Ok(UnlockWithOneKeyResult {
        auth,
        persistence: state.vault.session_persistence(),
    })
}

fn ensure_mobile_device_id(state: &AppState) -> String {
    let mut prefs = state.prefs.lock();
    if let Some(ref id) = prefs.device_id {
        if !id.trim().is_empty() {
            return id.clone();
        }
    }
    let generated = uuid::Uuid::new_v4().to_string();
    prefs.device_id = Some(generated.clone());
    let _ = prefs.save_to(&state.prefs_path);
    generated
}

#[tauri::command]
pub async fn pairing_redeem_qr(
    qr_payload: String,
    pin: Option<String>,
    device_name: Option<String>,
    keep_signed_in: bool,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RedeemPairingResult, String> {
    let parsed = parse_pairing_qr(&qr_payload).map_err(|e| e.to_string())?;
    match parsed {
        ParsedPairingQr::OneKey { key, needs_pin } => {
            if needs_pin && pin.as_deref().map(str::trim).unwrap_or("").is_empty() {
                return Err("This BC1P- key requires its PIN code.".to_string());
            }
            let decoded = decode_one_key(&key, pin.as_deref()).map_err(|e| e.to_string())?;
            let auth = apply_and_validate_credentials(
                decoded.yt_cookie_header,
                decoded.yt_selected_channel_id,
                decoded.spotify_sp_dc,
                keep_signed_in,
                "qr_one_key",
                &app,
                &state,
            )
            .await?;
            Ok(RedeemPairingResult {
                auth,
                persistence: state.vault.session_persistence(),
                paired_desktop: state.prefs.lock().paired_desktop.clone(),
            })
        }
        ParsedPairingQr::DesktopPair {
            host,
            port,
            offer_id,
            key_b64,
            code,
        } => {
            let device_id = ensure_mobile_device_id(&state);
            let clean_name = device_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(default_mobile_device_name);

            let bundle = redeem_desktop_pairing(
                &state.http,
                &host,
                port,
                &offer_id,
                &key_b64,
                &code,
                &device_id,
                &clean_name,
                current_platform_name(),
            )
            .await
            .map_err(|e| e.to_string())?;

            let auth = apply_and_validate_credentials(
                bundle.yt_cookie_header,
                bundle.yt_selected_channel_id,
                bundle.spotify_sp_dc,
                keep_signed_in,
                "desktop_qr",
                &app,
                &state,
            )
            .await?;

            let paired = PairedDesktopConfig {
                desktop_id: bundle.desktop_id,
                desktop_name: bundle.desktop_name,
                lan_url: bundle.lan_url,
                sync_pin: bundle.sync_pin,
                paired_at_ms: current_epoch_ms(),
                capabilities: bundle.capabilities,
            };

            let snapshot = {
                let mut prefs = state.prefs.lock();
                prefs.paired_desktop = Some(paired.clone());
                prefs.clone()
            };
            snapshot
                .save_to(&state.prefs_path)
                .map_err(|e| format!("Signed in, but failed to save paired desktop settings: {e}"))?;

            let _ = app.emit("pairing://desktop-paired", &paired);

            Ok(RedeemPairingResult {
                auth,
                persistence: state.vault.session_persistence(),
                paired_desktop: Some(paired),
            })
        }
    }
}

#[tauri::command]
pub fn pairing_get_paired_desktop(state: State<'_, AppState>) -> Option<PairedDesktopConfig> {
    state.prefs.lock().paired_desktop.clone()
}

#[tauri::command]
pub async fn pairing_check_desktop_health(
    state: State<'_, AppState>,
) -> Result<DesktopHealthSnapshot, String> {
    let cfg = state
        .prefs
        .lock()
        .paired_desktop
        .clone()
        .ok_or_else(|| "No Desktop paired yet.".to_string())?;
    Ok(check_desktop_health(&state.http, &cfg.lan_url, &cfg.sync_pin).await)
}

#[tauri::command]
pub fn pairing_disconnect_desktop(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let snapshot = {
        let mut prefs = state.prefs.lock();
        prefs.paired_desktop = None;
        prefs.clone()
    };
    snapshot
        .save_to(&state.prefs_path)
        .map_err(|e| format!("Failed to update paired desktop configuration: {e}"))?;
    let _ = app.emit("pairing://desktop-paired", Value::Null);
    Ok(())
}

#[tauri::command]
pub fn smtc_update_metadata(_meta: Value) {}

#[tauri::command]
pub fn smtc_update_playback(_playback: Value) {}

#[tauri::command]
pub fn scrobble_get_state(state: State<'_, AppState>) -> ScrobbleState {
    state.scrobble.state()
}

#[tauri::command]
pub fn scrobble_update_config(
    update: ScrobbleConfigUpdate,
    state: State<'_, AppState>,
) -> Result<ScrobbleState, String> {
    state.scrobble.update_config(update).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn scrobble_disconnect_lastfm(state: State<'_, AppState>) -> Result<ScrobbleState, String> {
    state.scrobble.disconnect_lastfm().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn scrobble_lastfm_start(state: State<'_, AppState>) -> Result<LastFmTokenAuth, String> {
    state
        .scrobble
        .lastfm_start_auth()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn scrobble_lastfm_finish(
    token: String,
    state: State<'_, AppState>,
) -> Result<ScrobbleState, String> {
    state
        .scrobble
        .lastfm_finish_auth(&token)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn scrobble_now_playing(
    track: ScrobbleTrack,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.scrobble.update_now_playing(track).await;
    Ok(())
}

#[tauri::command]
pub async fn scrobble_submit(
    track: ScrobbleTrack,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.scrobble.scrobble(track).await;
    Ok(())
}

#[tauri::command]
pub fn downloads_list(state: State<'_, AppState>) -> Result<Vec<DownloadedTrack>, String> {
    state.library.list_downloads().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn downloads_start(
    req: DownloadRequest,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DownloadedTrack, String> {
    let h = app.clone();
    state
        .library
        .download_track(req, move |progress| {
            let _ = h.emit("downloads://progress", progress);
        })
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn downloads_delete(video_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state
        .library
        .delete_download(&video_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn downloads_media_url(video_id: String, state: State<'_, AppState>) -> Option<String> {
    let path = state.library.get_download_path(&video_id)?;
    Some(state.proxy.register_local_file(format!("dl-{video_id}"), path))
}

#[tauri::command]
pub fn local_list_folders(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state
        .library
        .list_local_folders()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn local_add_folder(folder: String, state: State<'_, AppState>) -> Result<Vec<LocalTrack>, String> {
    state
        .library
        .add_local_folder(folder)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn local_remove_folder(folder: String, state: State<'_, AppState>) -> Result<(), String> {
    state
        .library
        .remove_local_folder(&folder)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn local_scan(state: State<'_, AppState>) -> Result<Vec<LocalTrack>, String> {
    state.library.scan_local_folders().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn local_list_tracks(state: State<'_, AppState>) -> Result<Vec<LocalTrack>, String> {
    state.library.list_local_tracks().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn local_media_url(id: String, state: State<'_, AppState>) -> Option<String> {
    let path = state.library.get_local_track_path(&id)?;
    Some(state.proxy.register_local_file(id.replace(':', "-"), path))
}

fn empty_mobile_audio_snapshot() -> Value {
    json!({
        "active": false,
        "tapActive": false,
        "status": "stopped",
        "trackId": null,
        "positionSec": 0.0,
        "durationSec": 0.0,
        "volume": 1.0,
        "playbackRate": 1.0,
        "codec": null,
        "sampleRateHz": 48000,
        "bitDepth": 16,
        "channels": 2,
        "bitPerfect": {
            "active": false,
            "driver": null,
            "deviceName": null,
            "sampleRateHz": 48000,
            "outputBits": 16,
            "sourceBits": 16,
            "sourceRateHz": 48000,
            "exact": false,
            "dacLimited": false,
            "fallbackReason": null
        },
        "asioAvailable": false,
        "eqCurvePoints": [],
        "settings": {
            "outputMode": "shared",
            "deviceId": null,
            "playbackRate": 1.0,
            "sleepTimerEndEpochMs": null,
            "sleepAfterTrack": false,
            "eq": {
                "enabled": false,
                "mode": "manual",
                "preset": "flat",
                "bandsDb": [0, 0, 0, 0, 0, 0, 0],
                "toneX": 0.0,
                "toneY": 0.0,
                "toneFocused": false
            }
        }
    })
}

#[tauri::command]
pub fn audio_list_devices() -> Vec<Value> {
    Vec::new()
}

#[tauri::command]
pub fn audio_snapshot() -> Value {
    empty_mobile_audio_snapshot()
}

#[tauri::command]
pub fn audio_update_settings(_settings: Value) -> Value {
    empty_mobile_audio_snapshot()
}

#[tauri::command]
pub fn audio_play_file(
    _track_id: String,
    _file_path: String,
    _start_sec: Option<f64>,
) -> Result<Value, String> {
    Err("Mobile playback uses the Web Audio player pipeline.".to_string())
}

#[tauri::command]
pub fn audio_queue_gapless_next(_track_id: String, _file_path: String) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub fn audio_pause() {}

#[tauri::command]
pub fn audio_resume() {}

#[tauri::command]
pub fn audio_stop() {}

#[tauri::command]
pub fn audio_seek(_seconds: f64) {}

#[tauri::command]
pub fn audio_set_volume(_volume: f32, _muted: bool) {}

#[tauri::command]
pub fn audio_start_tap() -> Result<Value, String> {
    Err("Native desktop audio tap is not used on mobile.".to_string())
}

#[tauri::command]
pub fn audio_stop_tap() -> Value {
    empty_mobile_audio_snapshot()
}

#[tauri::command]
pub fn audio_flush_tap() {}

#[tauri::command]
pub fn audio_probe_asio_driver(_device_id: Option<String>) -> Result<Value, String> {
    Err("ASIO is only supported on Windows.".to_string())
}

#[tauri::command]
pub fn audio_open_asio_control_panel(_device_id: Option<String>) -> Result<(), String> {
    Err("ASIO is only supported on Windows.".to_string())
}

#[tauri::command]
pub fn audio_play_remote_source(
    _track_id: String,
    _proxy_key: String,
    _ext: Option<String>,
    _start_sec: Option<f64>,
) -> Result<Value, String> {
    Err("Remote tracks stream through the LoopbackProxy URL on mobile.".to_string())
}

#[tauri::command]
pub fn stats_record_sample(
    sample: ListeningSampleInput,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let counts = sample.counts_as_play;
    state
        .stats
        .record_sample(sample)
        .map_err(|e| e.to_string())?;
    if counts {
        let _ = app.emit("stats://updated", json!({}));
    }
    Ok(())
}

#[tauri::command]
pub fn stats_flush(state: State<'_, AppState>) -> Result<(), String> {
    state.stats.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn stats_get_summary(
    period: ReplayPeriod,
    state: State<'_, AppState>,
) -> Result<ReplaySummary, String> {
    state.stats.summary(period).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn stats_export_backup(state: State<'_, AppState>) -> Result<String, String> {
    state.stats.export_backup_json().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn stats_export_combined_backup(state: State<'_, AppState>) -> Result<String, String> {
    state
        .stats
        .export_combined_backup_json()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn stats_import_backup(
    raw_json: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<BackupSummary, String> {
    let summary = state
        .stats
        .import_backup_json(&raw_json)
        .map_err(|e| e.to_string())?;
    let _ = app.emit("stats://updated", json!({}));
    Ok(summary)
}

#[tauri::command]
pub fn stats_merge_peer_backup(
    raw_json: String,
    device_id: Option<String>,
    device_name: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<PeerSyncResult, String> {
    let summary = state
        .stats
        .merge_peer_backup_json(device_id.as_deref(), device_name.as_deref(), &raw_json)
        .map_err(|e| e.to_string())?;
    let _ = app.emit("stats://updated", json!({}));
    let _ = app.emit("mobile-sync://updated", &summary);
    Ok(summary)
}

#[tauri::command]
pub fn stats_list_synced_peers(state: State<'_, AppState>) -> Vec<PeerDeviceSummary> {
    state.stats.list_synced_peers()
}

#[tauri::command]
pub fn stats_remove_synced_peer(
    device_id: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let removed = state
        .stats
        .remove_synced_peer(&device_id)
        .map_err(|e| e.to_string())?;
    let _ = app.emit("stats://updated", json!({}));
    Ok(removed)
}

#[tauri::command]
pub fn mobile_sync_status(state: State<'_, AppState>) -> MobileSyncStatus {
    state.mobile_sync.status()
}

#[tauri::command]
pub async fn mobile_sync_start_server(
    state: State<'_, AppState>,
) -> Result<MobileSyncStatus, String> {
    let preferred_port = state.prefs.lock().mobile_sync_port;
    state
        .mobile_sync
        .start(preferred_port)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mobile_sync_stop_server(state: State<'_, AppState>) -> MobileSyncStatus {
    state.mobile_sync.stop()
}

#[tauri::command]
pub fn mobile_sync_rotate_pin(state: State<'_, AppState>) -> MobileSyncStatus {
    state.mobile_sync.rotate_pin()
}

#[tauri::command]
pub fn replay_save_file(file_name: String, base64_bytes: String) -> Result<String, String> {
    let safe_name = file_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let target_dir = app_data_dir()
        .map(|p| p.join("exports"))
        .unwrap_or_else(|_| PathBuf::from("."));
    let path = target_dir.join(if safe_name.is_empty() {
        "bitchord-export.bin".to_string()
    } else {
        safe_name
    });
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_bytes.trim())
        .map_err(|e| format!("Invalid export data: {e}"))?;
    save_file_bytes(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn get_watermark_status() -> Result<core_auth::watermark::EmbeddedWatermarkStatus, String> {
    let status = core_auth::watermark::verify_embedded_watermark();
    if status.integrity_valid {
        Ok(status)
    } else {
        Err("Embedded watermark integrity check failed".to_string())
    }
}

#[tauri::command]
pub fn cast_support_status(state: State<'_, AppState>) -> CastSupportStatus {
    state.cast.support_status()
}

#[tauri::command]
pub fn cast_get_state(state: State<'_, AppState>) -> CastSessionState {
    state.cast.session_state()
}

#[tauri::command]
pub async fn cast_discover(
    timeout_ms: Option<u64>,
    state: State<'_, AppState>,
) -> Result<Vec<CastDevice>, String> {
    Ok(state.cast.discover(timeout_ms).await)
}

fn mime_for_audio_path(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("flac") => "audio/flac",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        Some("webm") | Some("opus") => "audio/webm",
        _ => "audio/mp4",
    }
}

#[tauri::command]
pub async fn cast_load_media(
    mut request: CastLoadRequest,
    state: State<'_, AppState>,
) -> Result<CastSessionState, String> {
    if request.local_file_path.is_none() && request.stream_url.is_none() {
        let local_or_dl = if request.track_id.starts_with("local:") {
            state.library.get_local_track_path(&request.track_id)
        } else {
            state.library.get_download_path(&request.track_id)
        };
        if let Some(path) = local_or_dl {
            request.mime_type = mime_for_audio_path(&path).to_string();
            request.local_file_path = Some(path.to_string_lossy().into_owned());
        }
    }
    state
        .cast
        .load_media(request)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cast_play(state: State<'_, AppState>) -> Result<(), String> {
    state.cast.play().await;
    Ok(())
}

#[tauri::command]
pub async fn cast_pause(state: State<'_, AppState>) -> Result<(), String> {
    state.cast.pause().await;
    Ok(())
}

#[tauri::command]
pub async fn cast_seek(seconds: f64, state: State<'_, AppState>) -> Result<(), String> {
    state.cast.seek(seconds).await;
    Ok(())
}

#[tauri::command]
pub async fn cast_set_volume(volume: f32, state: State<'_, AppState>) -> Result<(), String> {
    state.cast.set_volume(volume).await;
    Ok(())
}

#[tauri::command]
pub async fn cast_disconnect(state: State<'_, AppState>) -> Result<(), String> {
    state.cast.disconnect().await;
    Ok(())
}

#[tauri::command]
pub fn cast_open_windows_cast() -> Result<(), String> {
    Err("Windows Cast is only available on BitChord Desktop.".to_string())
}

#[tauri::command]
pub fn cast_open_windows_cast_settings() -> Result<(), String> {
    Err("Windows Cast settings are only available on BitChord Desktop.".to_string())
}

#[tauri::command]
pub fn open_devtools_window(_app: AppHandle) {}

#[tauri::command]
pub fn exit_app(app: AppHandle) {
    app.exit(0);
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredSourceStreamPayload {
    pub proxy_url: String,
    pub proxy_key: String,
    pub stream: ResolvedSourceStream,
}

fn stable_proxy_key(prefix: &str, raw: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in raw.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{prefix}-{hash:016x}")
}

#[tauri::command]
pub fn sources_get_state(state: State<'_, AppState>) -> SourcesSnapshot {
    state.sources.snapshot()
}

#[tauri::command]
pub fn sources_set_addons(
    addons: Vec<StoredAddonConfig>,
    state: State<'_, AppState>,
) -> Result<SourcesSnapshot, String> {
    state.sources.set_addons(addons).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn sources_set_jiosaavn(
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<SourcesSnapshot, String> {
    state
        .sources
        .set_jiosaavn_enabled(enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn sources_set_tolerance(
    seconds: u8,
    state: State<'_, AppState>,
) -> Result<SourcesSnapshot, String> {
    state
        .sources
        .set_tolerance_sec(seconds)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sources_identify_addon(
    url: String,
    existing_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<AddonProbeResult, String> {
    state
        .sources
        .identify_addon(url, existing_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sources_probe_addon(
    addon_id: String,
    state: State<'_, AppState>,
) -> Result<AddonHealthStatus, String> {
    state
        .sources
        .probe_addon_by_id(&addon_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sources_search_source(
    source_id: String,
    query: String,
    title: Option<String>,
    artist: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<SourceCandidateTrack>, String> {
    state
        .sources
        .search_source(&source_id, &query, title.as_deref(), artist.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sources_resolve_candidate(
    candidate: SourceCandidateTrack,
    state: State<'_, AppState>,
) -> Result<RegisteredSourceStreamPayload, String> {
    let stream = state
        .sources
        .resolve_candidate_stream(&candidate)
        .await
        .map_err(|e| e.to_string())?;
    let proxy_key = stable_proxy_key(
        "src",
        &format!("{}:{}:{}", stream.source_id, stream.track_id, stream.url),
    );
    let proxy_url = state.proxy.register_http_target(
        proxy_key.clone(),
        stream.url.clone(),
        stream.headers.clone(),
        stream.mime_type.clone(),
    );
    Ok(RegisteredSourceStreamPayload {
        proxy_url,
        proxy_key,
        stream,
    })
}

#[tauri::command]
pub async fn webdav_test(
    url: String,
    username: String,
    password: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .sources
        .test_webdav(&url, &username, password.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn webdav_save(
    url: String,
    username: String,
    password: Option<String>,
    state: State<'_, AppState>,
) -> Result<SourcesSnapshot, String> {
    state
        .sources
        .save_webdav(url, username, password)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn webdav_disconnect(state: State<'_, AppState>) -> Result<SourcesSnapshot, String> {
    state.sources.disconnect_webdav().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn webdav_list_tracks(state: State<'_, AppState>) -> Result<Vec<RemoteTrackItem>, String> {
    let (mut items, auth) = state
        .sources
        .list_webdav_tracks()
        .await
        .map_err(|e| e.to_string())?;
    let mut headers = std::collections::HashMap::new();
    if let Some(auth_header) = auth {
        headers.insert("Authorization".to_string(), auth_header);
    }
    for item in &mut items {
        let key = stable_proxy_key("dav", &item.id);
        let mime_hint = core_sources::model::extension_lower(&item.file_name).map(|ext| {
            match ext.as_str() {
                "flac" => "audio/flac",
                "wav" => "audio/wav",
                "mp3" => "audio/mpeg",
                "ogg" => "audio/ogg",
                "opus" | "webm" => "audio/webm",
                _ => "audio/mp4",
            }
            .to_string()
        });
        item.proxy_key = key.clone();
        item.stream_proxy_url = state.proxy.register_http_target(
            key,
            item.rel_path.clone(),
            headers.clone(),
            mime_hint,
        );
        if let Some(ref art_url) = item.artwork_proxy_url {
            let art_key = stable_proxy_key("davart", art_url);
            item.artwork_proxy_url = Some(state.proxy.register_http_target(
                art_key,
                art_url.clone(),
                headers.clone(),
                None,
            ));
        }
    }
    Ok(items)
}

#[tauri::command]
pub async fn smb_test(
    host: String,
    share: String,
    base_path: String,
    username: String,
    password: Option<String>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state
        .sources
        .test_smb(&host, &share, &base_path, &username, password.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn smb_save(
    host: String,
    share: String,
    base_path: String,
    username: String,
    password: Option<String>,
    state: State<'_, AppState>,
) -> Result<SourcesSnapshot, String> {
    state
        .sources
        .save_smb(host, share, base_path, username, password)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn smb_disconnect(state: State<'_, AppState>) -> Result<SourcesSnapshot, String> {
    state.sources.disconnect_smb().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn smb_list_tracks(state: State<'_, AppState>) -> Result<Vec<RemoteTrackItem>, String> {
    let (mut items, _) = state
        .sources
        .list_smb_tracks()
        .await
        .map_err(|e| e.to_string())?;
    for item in &mut items {
        let key = stable_proxy_key("smb", &item.id);
        item.proxy_key = key.clone();
        item.stream_proxy_url = state.proxy.register_smb_target(key, item.rel_path.clone());
        if let Some(ref art_path) = item.artwork_proxy_url {
            let art_key = stable_proxy_key("smbart", art_path);
            item.artwork_proxy_url =
                Some(state.proxy.register_smb_target(art_key, art_path.clone()));
        }
    }
    Ok(items)
}

#[tauri::command]
pub fn updater_get_prefs(state: State<'_, AppState>) -> UpdaterPrefsPayload {
    UpdaterPrefsPayload::from(&*state.prefs.lock())
}

#[tauri::command]
pub fn updater_set_prefs(
    auto_check_updates: Option<bool>,
    auto_download_updates: Option<bool>,
    update_feed_url: Option<String>,
    skipped_version: Option<String>,
    state: State<'_, AppState>,
) -> Result<UpdaterPrefsPayload, String> {
    let snapshot = {
        let mut prefs = state.prefs.lock();
        if let Some(v) = auto_check_updates {
            prefs.auto_check_updates = v;
        }
        if let Some(v) = auto_download_updates {
            prefs.auto_download_updates = v;
        }
        if let Some(feed) = update_feed_url {
            let trimmed = feed.trim();
            prefs.update_feed_url = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
        if let Some(ver) = skipped_version {
            let trimmed = ver.trim();
            prefs.skipped_version = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
        prefs.clone()
    };
    snapshot
        .save_to(&state.prefs_path)
        .map_err(|e| format!("Failed to save updater preferences: {e}"))?;
    Ok(UpdaterPrefsPayload::from(&snapshot))
}

#[tauri::command]
pub async fn check_for_updates(state: State<'_, AppState>) -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let feed_url = state.prefs.lock().update_feed_url.clone();
    Ok(updater::fetch_releases_and_evaluate_for_target(
        &state.http,
        &current,
        feed_url.as_deref(),
        UpdateTargetPlatform::AndroidMobile,
    )
    .await)
}
