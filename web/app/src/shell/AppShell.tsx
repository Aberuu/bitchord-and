import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Outlet } from 'react-router';
import { PrefetchLink } from '@/components/PrefetchLink';
import { config } from '@/config';
import { isDesktopShell, isMobileAppBuild, isTauriDesktop, isTauriMobile } from '@/desktop/tauriBridge';
import { UpdateBannerAndGate } from '@/desktop/UpdateBannerAndGate';
import { useDesktopIntegrations } from '@/desktop/useDesktopIntegrations';
import { useExtension } from '@/extension/useExtension';
import { isMobileBrowser } from '@/lib/platform';
import { MobilePairDesktopModal } from '@/mobile/MobilePairDesktopModal';
import { resumeSession } from '@/party/listenTogether';
import { startPartySync } from '@/party/partySync';
import { useDiscordPresence } from '@/playback/discordPresence';
import { startHistoryReporting } from '@/playback/historyReporting';
import { startLivePresence } from '@/playback/livePresence';
import { usePlayer } from '@/state/player';
import { useSources } from '@/state/sources';
import { useUi } from '@/state/ui';
import { AudioOutputModal } from './AudioOutputModal';
import { AudioPipelineDialog } from './AudioPipelineDialog';
import { BackButton } from './BackButton';
import { Banner, bannerButtonClass } from './Banner';
import { CastModal } from './CastModal';
import { MobileBottomChrome } from './MobileBottomChrome';
import { MobileTopBar } from './MobileTopBar';
import { PlayerBar } from './PlayerBar';
import { ShortcutsModal } from './ShortcutsModal';
import { Sidebar } from './Sidebar';
import { SidebarToggleButton } from './SidebarToggleButton';
import { DesktopPairMobileModal } from '@/desktop/DesktopPairMobileModal';
import { QuickSignInModal } from '@/desktop/QuickSignInModal';
import { SidePanel } from './SidePanel';
import { TitleBar } from './TitleBar';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';

const mobile = isMobileBrowser();
const desktop = isTauriDesktop();
const mobileApp = isMobileAppBuild || isTauriMobile();
const desktopShell = isDesktopShell();
const FullScreenPlayer = lazy(() => import('./FullScreenPlayer').then((m) => ({ default: m.FullScreenPlayer })));

export const LAST_ROUTE_KEY = 'bitchord:last-route';
const PREVIEW_PLAYER_HASH = '#preview-now-playing';
const PREVIEW_ARTWORK_SVG =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 600 600'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0%25' stop-color='%232e2524'/%3E%3Cstop offset='55%25' stop-color='%2343292d'/%3E%3Cstop offset='100%25' stop-color='%23181719'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='600' height='600' fill='url(%23g)'/%3E%3Ccircle cx='300' cy='260' r='132' fill='%23fb5971' fill-opacity='0.22'/%3E%3Ccircle cx='300' cy='260' r='74' fill='%23fa3f57' fill-opacity='0.34'/%3E%3C/svg%3E";

export function AppShell() {
  useKeyboardShortcuts();
  useDiscordPresence();
  useDesktopIntegrations();
  useEffect(() => {
    if (desktop) {
      void useSources.getState().loadFromBackend().catch(() => {});
    }
  }, []);
  useEffect(() => {
    const syncPlayerPreview = () => {
      if (window.location.hash !== PREVIEW_PLAYER_HASH) return;
      const state = usePlayer.getState();
      if (!state.nowPlaying) {
        usePlayer.setState({
          nowPlaying: {
            videoId: 'preview-tapi',
            title: 'Tapi',
            artist: 'Perunggu',
            artworkUrl: PREVIEW_ARTWORK_SVG,
            durationSec: 268,
            streamInfo: null,
            stream: null,
          },
          queue: [
            {
              entryId: 'preview-tapi-entry',
              tier: 'context',
              track: {
                videoId: 'preview-tapi',
                title: 'Tapi',
                artists: [{ name: 'Perunggu', id: null }],
                album: { name: 'Memorandum', id: null },
                durationSec: 268,
                explicit: false,
                thumbnail: PREVIEW_ARTWORK_SVG,
                index: 1,
                plays: null,
              },
              source: { type: 'search', title: 'Search' },
            },
          ],
          index: 0,
          status: 'paused',
        });
      }
      useUi.getState().setFullScreen(true);
    };
    syncPlayerPreview();
    window.addEventListener('hashchange', syncPlayerPreview);
    return () => window.removeEventListener('hashchange', syncPlayerPreview);
  }, []);
  useEffect(() => {
    resumeSession();
    return startPartySync();
  }, []);
  useEffect(() => startHistoryReporting(), []);
  // Only report live presence when running against an explicitly configured self-hosted server.
  useEffect(() => {
    if (desktop) return;
    return startLivePresence();
  }, []);

  const extension = useExtension();
  const bannerDismissed = useUi((s) => s.installBannerDismissed);
  const dismissBanner = useUi((s) => s.dismissInstallBanner);
  const fullScreen = useUi((s) => s.fullScreen);
  const sidebarCompact = useUi((s) => s.sidebarCompact);
  const [fullScreenMounted, setFullScreenMounted] = useState(fullScreen);
  useEffect(() => {
    if (fullScreen) setFullScreenMounted(true);
  }, [fullScreen]);
  const handleFullScreenExited = useCallback(() => {
    if (!useUi.getState().fullScreen) {
      setFullScreenMounted(false);
      if (typeof window !== 'undefined' && window.location.hash === PREVIEW_PLAYER_HASH) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      if (usePlayer.getState().nowPlaying?.videoId === 'preview-tapi') {
        usePlayer.setState({ nowPlaying: null, queue: [], index: -1, status: 'idle' });
      }
    }
  }, []);

  let banner = null;
  if (!desktop && !mobileApp && mobile) {
    banner = (
      <Banner
        title="BitChord is better in the app."
        detail="Phone browsers cannot run the BitChord extension. The Android app has everything."
        action={
          <a className={bannerButtonClass} href={config.androidAppUrl} target="_blank" rel="noreferrer">
            Get the App
          </a>
        }
      />
    );
  } else if (!desktop && extension.state === 'missing' && !bannerDismissed) {
    banner = (
      <Banner
        title="Play YouTube Music with the BitChord extension."
        detail="Playback, YouTube Music sign-in, Spotify and Discord need the extension. Addons and lyrics work without it."
        action={
          <PrefetchLink className={bannerButtonClass} to="/extension">
            Get the Extension
          </PrefetchLink>
        }
        onDismiss={dismissBanner}
      />
    );
  }

  return (
    <div className="relative isolate flex h-full flex-col">
      <div
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
        data-sidebar-compact={sidebarCompact || undefined}
      >
        {/* Continuous backdrop spans y=0..100% behind TitleBar and main to avoid a subpixel DPI seam over transparent Mica. */}
        <div
          aria-hidden="true"
          data-page-backdrop="true"
          className="pointer-events-none absolute inset-y-0 right-0 left-(--web-navigation-width) -z-1 bg-(--scrollablePageBG) sm:transition-[left] sm:duration-(--duration-panel) sm:ease-panel max-sm:left-0"
        />
        {desktopShell && <div className="h-9 flex-none" aria-hidden="true" />}
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <MobileTopBar />
          <main
            id="scrollable-page"
            className="absolute inset-0 overflow-x-hidden overflow-y-auto pl-(--web-navigation-width) [scrollbar-gutter:stable] data-tint:bg-(--page-tint) data-tint:transition-[background-color] data-tint:duration-300 data-tint:ease-in sm:transition-[padding-left] sm:duration-(--duration-panel) sm:ease-panel max-sm:pt-[calc(var(--mobile-top-bar-height)+var(--safe-top))] max-sm:pl-0"
          >
            <div className="min-h-full pb-[calc(var(--player-pill-height)+var(--player-bottom-offset)+40px)] max-sm:pb-[calc(164px+var(--safe-bottom))]">
              <Outlet />
            </div>
          </main>
          <PlayerBar />
          <MobileBottomChrome />
          <SidePanel />
        </div>
        <Sidebar />
        {!desktop && (
          <div className="pointer-events-none absolute top-0 left-0 z-[calc(var(--z-web-chrome)+1)] hidden h-11 items-center sm:flex">
            <div className="flex w-(--web-navigation-compact-width) items-center justify-center">
              <SidebarToggleButton className="pointer-events-auto grid size-9 place-items-center rounded-nav text-secondary transition-colors hover:bg-quinary hover:text-primary" />
            </div>
            <BackButton
              hideWhenDisabled
              iconSize={18}
              className="pointer-events-auto ml-1 grid size-9 place-items-center rounded-nav text-secondary transition-colors hover:bg-quinary hover:text-primary"
            />
          </div>
        )}
        <TitleBar />
      </div>
      {banner}
      {fullScreenMounted && (
        <Suspense fallback={null}>
          <FullScreenPlayer exiting={!fullScreen} onExited={handleFullScreenExited} />
        </Suspense>
      )}
      <AudioOutputModal />
      <AudioPipelineDialog />
      <CastModal />
      <ShortcutsModal />
      {mobileApp ? <MobilePairDesktopModal /> : <QuickSignInModal />}
      {desktopShell && <DesktopPairMobileModal />}
      {(desktopShell || mobileApp) && <UpdateBannerAndGate />}
    </div>
  );
}
