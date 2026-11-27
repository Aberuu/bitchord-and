mod commands;

use core_auth::{set_app_data_dir_override, DesktopPrefs, SecretVault, SpotifyService, YouTubeAuthService};
use core_downloads::LibraryStore;
use core_integrations::{
    CastService, DiscordService, MobileSyncService, QuickLoginService, ScrobbleService,
};
use core_lyrics::LyricsProxy;
use core_sources::SourcesService;
use core_stats::ListeningStatsStore;
use core_youtube::LoopbackProxy;
use parking_lot::Mutex;
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{Emitter, Manager};
use tracing_subscriber::EnvFilter;

pub struct AppState {
    pub vault: Arc<SecretVault>,
    pub yt_auth: Arc<YouTubeAuthService>,
    pub spotify: Arc<SpotifyService>,
    pub lyrics: Arc<LyricsProxy>,
    pub proxy: Arc<LoopbackProxy>,
    pub sources: Arc<SourcesService>,
    pub discord: Arc<DiscordService>,
    pub scrobble: Arc<ScrobbleService>,
    pub library: Arc<LibraryStore>,
    pub stats: Arc<ListeningStatsStore>,
    pub cast: Arc<CastService>,
    pub mobile_sync: Arc<MobileSyncService>,
    pub quick_login: Arc<QuickLoginService>,
    pub prefs: Mutex<DesktopPrefs>,
    pub prefs_path: PathBuf,
    pub http: reqwest::Client,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::from_default_env().add_directive("info".parse().unwrap()))
        .try_init();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_process::init());

    #[cfg(any(target_os = "android", target_os = "ios"))]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());

    builder
        .setup(|app| {
            // Android and iOS require Tauri's sandboxed app_local_data_dir before opening SQLite/vaults.
            if let Ok(data_dir) = app.path().app_local_data_dir() {
                let _ = std::fs::create_dir_all(&data_dir);
                set_app_data_dir_override(data_dir);
            }

            let http = reqwest::Client::builder()
                .user_agent("Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36")
                .build()
                .expect("build reqwest client");

            let vault = Arc::new(SecretVault::open_default().expect("open secret vault"));
            let yt_auth = Arc::new(YouTubeAuthService::new(Arc::clone(&vault), http.clone()));
            let spotify = Arc::new(SpotifyService::new(Arc::clone(&vault), http.clone()));
            let lyrics = Arc::new(LyricsProxy::new(http.clone()));
            let sources = Arc::new(SourcesService::new(Arc::clone(&vault), http.clone()));
            let scrobble = Arc::new(ScrobbleService::new(Arc::clone(&vault), http.clone()));
            let library = Arc::new(LibraryStore::open_default(http.clone()).expect("open library database"));
            let stats = Arc::new(ListeningStatsStore::open_default().expect("open listening stats store"));

            let proxy = tauri::async_runtime::block_on(LoopbackProxy::start(http.clone()))
                .expect("start loopback HTTP proxy");
            let smb_sources = Arc::clone(&sources);
            proxy.set_smb_reader(Arc::new(move |rel_path, start, end| {
                let svc = Arc::clone(&smb_sources);
                Box::pin(async move {
                    let cfg = svc
                        .smb_config()
                        .ok_or_else(|| anyhow::anyhow!("SMB is not configured"))?;
                    core_sources::smb::read_smb_range(&cfg, &rel_path, start, end).await
                })
            }));

            let app_handle_discord = app.handle().clone();
            let discord = Arc::new(DiscordService::new(
                Arc::clone(&vault),
                http.clone(),
                Arc::new(move |state| {
                    let _ = app_handle_discord.emit(
                        "bridge://event",
                        json!({ "event": "discord.state", "data": state }),
                    );
                }),
            ));

            let app_handle_cast_state = app.handle().clone();
            let app_handle_cast_end = app.handle().clone();
            let cast = Arc::new(CastService::new(
                http.clone(),
                Arc::new(move |cast_state| {
                    let _ = app_handle_cast_state.emit("cast://state", cast_state);
                }),
                Arc::new(move |track_id| {
                    let _ = app_handle_cast_end.emit(
                        "cast://track-ended",
                        json!({ "trackId": track_id }),
                    );
                }),
            ));

            let app_handle_mobile = app.handle().clone();
            let mobile_sync = Arc::new(MobileSyncService::new(
                Arc::clone(&stats),
                Arc::new(move |peer| {
                    let _ = app_handle_mobile.emit("stats://updated", json!({}));
                    let _ = app_handle_mobile.emit("mobile-sync://updated", &peer);
                }),
            ));

            let quick_login = Arc::new(QuickLoginService::new(Arc::new(|_payload, _keep| {
                Box::pin(async { Err(anyhow::anyhow!("Quick login server is desktop-only")) })
            })));

            let (mut prefs, prefs_path) = DesktopPrefs::load_default();
            if prefs.device_id.as_deref().unwrap_or("").trim().is_empty() {
                prefs.device_id = Some(uuid::Uuid::new_v4().to_string());
                let _ = prefs.save_to(&prefs_path);
            }

            app.manage(AppState {
                vault,
                yt_auth,
                spotify,
                lyrics,
                proxy: Arc::new(proxy),
                sources,
                discord,
                scrobble,
                library,
                stats,
                cast,
                mobile_sync,
                quick_login,
                prefs: Mutex::new(prefs),
                prefs_path,
                http,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_desktop_bootstrap,
            commands::set_minimize_to_tray,
            commands::bridge_call,
            commands::open_yt_sign_in,
            commands::sign_out_yt,
            commands::auth_get_session_meta,
            commands::auth_set_skip_sign_in_prompt,
            commands::auth_promote_temporary_session,
            commands::auth_generate_one_key,
            commands::auth_unlock_with_one_key,
            commands::pairing_redeem_qr,
            commands::pairing_get_paired_desktop,
            commands::pairing_check_desktop_health,
            commands::pairing_disconnect_desktop,
            commands::smtc_update_metadata,
            commands::smtc_update_playback,
            commands::scrobble_get_state,
            commands::scrobble_update_config,
            commands::scrobble_disconnect_lastfm,
            commands::scrobble_lastfm_start,
            commands::scrobble_lastfm_finish,
            commands::scrobble_now_playing,
            commands::scrobble_submit,
            commands::downloads_list,
            commands::downloads_start,
            commands::downloads_delete,
            commands::downloads_media_url,
            commands::local_list_folders,
            commands::local_add_folder,
            commands::local_remove_folder,
            commands::local_scan,
            commands::local_list_tracks,
            commands::local_media_url,
            commands::audio_list_devices,
            commands::audio_snapshot,
            commands::audio_update_settings,
            commands::audio_play_file,
            commands::audio_queue_gapless_next,
            commands::audio_pause,
            commands::audio_resume,
            commands::audio_stop,
            commands::audio_seek,
            commands::audio_set_volume,
            commands::audio_start_tap,
            commands::audio_stop_tap,
            commands::audio_flush_tap,
            commands::audio_probe_asio_driver,
            commands::audio_open_asio_control_panel,
            commands::cast_support_status,
            commands::cast_get_state,
            commands::cast_discover,
            commands::cast_load_media,
            commands::cast_play,
            commands::cast_pause,
            commands::cast_seek,
            commands::cast_set_volume,
            commands::cast_disconnect,
            commands::cast_open_windows_cast,
            commands::cast_open_windows_cast_settings,
            commands::stats_record_sample,
            commands::stats_flush,
            commands::stats_get_summary,
            commands::stats_export_backup,
            commands::stats_export_combined_backup,
            commands::stats_import_backup,
            commands::stats_merge_peer_backup,
            commands::stats_list_synced_peers,
            commands::stats_remove_synced_peer,
            commands::mobile_sync_status,
            commands::mobile_sync_start_server,
            commands::mobile_sync_stop_server,
            commands::mobile_sync_rotate_pin,
            commands::replay_save_file,
            commands::get_watermark_status,
            commands::open_devtools_window,
            commands::sources_get_state,
            commands::sources_set_addons,
            commands::sources_set_jiosaavn,
            commands::sources_set_tolerance,
            commands::sources_identify_addon,
            commands::sources_probe_addon,
            commands::sources_search_source,
            commands::sources_resolve_candidate,
            commands::webdav_test,
            commands::webdav_save,
            commands::webdav_disconnect,
            commands::webdav_list_tracks,
            commands::smb_test,
            commands::smb_save,
            commands::smb_disconnect,
            commands::smb_list_tracks,
            commands::audio_play_remote_source,
            commands::updater_get_prefs,
            commands::updater_set_prefs,
            commands::check_for_updates,
            commands::exit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BitChord Mobile");
}
