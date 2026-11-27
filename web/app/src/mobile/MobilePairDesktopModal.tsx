import {
  cancel as cancelBarcodeScan,
  checkPermissions as checkCameraPermissions,
  Format,
  openAppSettings,
  requestPermissions as requestCameraPermissions,
  scan as scanBarcode,
} from '@tauri-apps/plugin-barcode-scanner';
import {
  Camera,
  CheckCircle2,
  Clock,
  Image as ImageIcon,
  KeyRound,
  MonitorSmartphone,
  QrCode,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Wifi,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  desktopApi,
  isMobileAppBuild,
  isTauriMobile,
  isTauriRuntime,
  type DesktopSessionMeta,
  type PairedDesktopConfig,
} from '@/desktop/tauriBridge';
import { ytAuthQueryKey, useYtAuth } from '@/extension/useYtAuth';
import { queryClient } from '@/lib/queryClient';
import { savePartySettings } from '@/party/listenTogether';
import { useUi } from '@/state/ui';
import { decodeQrFromImageFile } from './decodeQrImage';

type PairTab = 'scan' | 'manual';

const PREVIEW_HASH = '#preview-mobile-pair';

export function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  if (err && typeof err === 'object') {
    const record = err as Record<string, unknown>;
    for (const key of ['message', 'errorMessage', 'error', 'reason']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) {
        return value.trim();
      }
      if (value && typeof value === 'object') {
        const nested = extractErrorMessage(value, '');
        if (nested) return nested;
      }
    }
    try {
      const serialized = JSON.stringify(err);
      if (serialized && serialized !== '{}' && serialized !== '[]') {
        return serialized;
      }
    } catch {
      // Ignore circular or unserializable error objects.
    }
  }
  return fallback;
}

function isCancelledMessage(message: string): boolean {
  return message.trim().toLowerCase().includes('cancel');
}

export interface MobilePairDesktopModalProps {
  forceOpen?: boolean;
  initialSessionMeta?: DesktopSessionMeta | null;
}

export function MobilePairDesktopModal({
  forceOpen = false,
  initialSessionMeta = null,
}: MobilePairDesktopModalProps = {}) {
  const open = useUi((s) => s.quickSignInOpen);
  const setOpen = useUi((s) => s.setQuickSignInOpen);
  const remindedThisRun = useUi((s) => s.quickSignInRemindedThisRun);

  const yt = useYtAuth();
  const [previewMode, setPreviewMode] = useState(
    () => typeof window !== 'undefined' && window.location.hash === PREVIEW_HASH,
  );
  const autoPromptCheckedRef = useRef(false);

  const runtime = isTauriRuntime();
  const activeMobile = forceOpen || previewMode || isTauriMobile() || (runtime && isMobileAppBuild);

  useEffect(() => {
    const syncPreviewHash = () => {
      const active = window.location.hash === PREVIEW_HASH;
      setPreviewMode(active);
      if (active) setOpen(true);
    };
    syncPreviewHash();
    window.addEventListener('hashchange', syncPreviewHash);
    return () => window.removeEventListener('hashchange', syncPreviewHash);
  }, [setOpen]);

  useEffect(() => {
    if (!runtime || previewMode) return;
    let active = true;
    const unlistenFns: Array<() => void> = [];

    void desktopApi
      .onSessionMetaChanged(() => {
        if (!active) return;
        void queryClient.invalidateQueries({ queryKey: ['desktop', 'session-meta'] });
        void queryClient.invalidateQueries({ queryKey: ytAuthQueryKey });
      })
      .then((fn) => {
        if (active) unlistenFns.push(fn);
        else fn();
      });

    void desktopApi
      .onDesktopPaired(() => {
        if (!active) return;
        void queryClient.invalidateQueries({ queryKey: ['mobile', 'paired-desktop'] });
      })
      .then((fn) => {
        if (active) unlistenFns.push(fn);
        else fn();
      });

    return () => {
      active = false;
      for (const fn of unlistenFns) fn();
    };
  }, [runtime, previewMode]);

  useEffect(() => {
    if (!activeMobile || previewMode || !runtime) return;
    if (autoPromptCheckedRef.current || remindedThisRun) return;
    if (yt.state === 'checking') return;

    let cancelled = false;
    void (async () => {
      const meta =
        initialSessionMeta ??
        (await desktopApi.authGetSessionMeta().catch(() => null));
      if (cancelled || !meta) return;
      const isSignedOut =
        (yt.state === 'ready' && !yt.auth.signedIn) ||
        (yt.state === 'unavailable' && meta.persistence === 'signed_out');
      autoPromptCheckedRef.current = true;
      if (isSignedOut && !meta.skipSignInPrompt) {
        setOpen(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeMobile, previewMode, runtime, remindedThisRun, initialSessionMeta, yt, setOpen]);

  if (!activeMobile) return null;
  if (!open && !previewMode && !forceOpen) return null;

  return (
    <MobilePairDesktopModalContent
      previewMode={previewMode}
      runtime={runtime}
      onExitPreview={() => setPreviewMode(false)}
    />
  );
}

interface ContentProps {
  previewMode: boolean;
  runtime: boolean;
  onExitPreview: () => void;
}

function MobilePairDesktopModalContent({
  previewMode,
  runtime,
  onExitPreview,
}: ContentProps) {
  const setOpen = useUi((s) => s.setQuickSignInOpen);
  const remindLater = useUi((s) => s.remindQuickSignInLater);

  const [tab, setTab] = useState<PairTab>('scan');
  const [keepSignedIn, setKeepSignedIn] = useState(true);
  const [startingScan, setStartingScan] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [decodingPhoto, setDecodingPhoto] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [cameraError, setCameraError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [manualInput, setManualInput] = useState('');
  const [pinInput, setPinInput] = useState('');
  const [deviceName, setDeviceName] = useState(() => {
    try {
      return localStorage.getItem('bitchord:mobile:deviceName') || '';
    } catch {
      return '';
    }
  });
  const [successInfo, setSuccessInfo] = useState<{
    accountName: string;
    desktop: PairedDesktopConfig | null;
  } | null>(null);

  const closeRef = useRef<HTMLButtonElement>(null);
  const scanLockRef = useRef(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const trimmedManual = manualInput.trim();
  const needsPin = trimmedManual.startsWith('BC1P-');

  const dismissRemindLater = useCallback(() => {
    if (previewMode) {
      if (window.location.hash === PREVIEW_HASH) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      onExitPreview();
    }
    remindLater();
  }, [previewMode, onExitPreview, remindLater]);

  const stopCameraScanner = useCallback(async () => {
    delete document.documentElement.dataset.scannerActive;
    scanLockRef.current = false;
    setStartingScan(false);
    setScanning(false);
    try {
      await cancelBarcodeScan();
    } catch {
      // Scanner plugin is inactive in browser tests or when no scan is running.
    }
  }, []);

  useEffect(() => {
    return () => {
      delete document.documentElement.dataset.scannerActive;
      if (scanLockRef.current) {
        scanLockRef.current = false;
        void cancelBarcodeScan().catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        if (scanning) {
          void stopCameraScanner();
        } else {
          dismissRemindLater();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [scanning, stopCameraScanner, dismissRemindLater]);

  const redeemPayload = async (payload: string, pin: string | null) => {
    const cleanName = deviceName.trim();
    if (cleanName) {
      try {
        localStorage.setItem('bitchord:mobile:deviceName', cleanName);
      } catch {
        // Ignore storage write failure in restricted WebView environments.
      }
    }

    if (previewMode) {
      setError('Preview mode: run inside the BitChord Android app to redeem a real Desktop QR.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await desktopApi.pairingRedeemQr(
        payload,
        pin,
        cleanName || null,
        keepSignedIn,
      );
      if (res.pairedDesktop?.lanUrl) {
        savePartySettings({ customServer: res.pairedDesktop.lanUrl });
      }
      queryClient.setQueryData(ytAuthQueryKey, res.auth);
      void queryClient.invalidateQueries({ queryKey: ytAuthQueryKey });
      void queryClient.invalidateQueries({ queryKey: ['desktop', 'session-meta'] });
      void queryClient.invalidateQueries({ queryKey: ['mobile', 'paired-desktop'] });
      setSuccessInfo({
        accountName: res.auth.active?.name || 'YouTube Music',
        desktop: res.pairedDesktop,
      });
    } catch (err) {
      setError(
        extractErrorMessage(
          err,
          'Could not complete pairing. Check that both devices share the same Wi-Fi.',
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartScan = async () => {
    if (scanLockRef.current || submitting || decodingPhoto) return;
    setError(null);
    setPermissionDenied(false);
    setCameraError(false);
    if (previewMode || !runtime) {
      setTab('manual');
      setError('Camera QR scanning requires the installed BitChord Android or iOS app. Paste a pairing link or 1-Key token below.');
      return;
    }

    scanLockRef.current = true;
    setStartingScan(true);
    let scannerOpened = false;
    try {
      let perm = await checkCameraPermissions();
      const requestedDialog = perm !== 'granted';
      if (requestedDialog) {
        perm = await requestCameraPermissions();
      }
      if (perm !== 'granted') {
        setPermissionDenied(true);
        setCameraError(true);
        setError('Camera permission is required to scan the Desktop QR code.');
        return;
      }

      // Let MainActivity finish resuming from the Android permission dialog before binding CameraX.
      if (requestedDialog) {
        await new Promise((r) => window.setTimeout(r, 120));
      }

      scannerOpened = true;
      document.documentElement.dataset.scannerActive = 'true';
      setScanning(true);
      const scanned = await scanBarcode({
        windowed: true,
        cameraDirection: 'back',
        formats: [Format.QRCode],
      });
      delete document.documentElement.dataset.scannerActive;
      setScanning(false);
      scannerOpened = false;
      scanLockRef.current = false;

      if (scanned?.content) {
        await redeemPayload(scanned.content, null);
      }
    } catch (err) {
      delete document.documentElement.dataset.scannerActive;
      setScanning(false);
      const msg = extractErrorMessage(err, 'Unable to open camera QR scanner.');
      if (!isCancelledMessage(msg)) {
        if (scannerOpened) {
          void cancelBarcodeScan().catch(() => {});
        }
        setCameraError(true);
        setError(msg);
      }
    } finally {
      scanLockRef.current = false;
      setStartingScan(false);
    }
  };

  const handlePhotoSelected = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.currentTarget.files?.[0];
    ev.currentTarget.value = '';
    if (!file) return;

    setError(null);
    setPermissionDenied(false);
    setCameraError(false);
    setDecodingPhoto(true);
    try {
      const qrText = await decodeQrFromImageFile(file);
      await redeemPayload(qrText, null);
    } catch (err) {
      setError(extractErrorMessage(err, 'Could not read a QR code from this image.'));
    } finally {
      setDecodingPhoto(false);
    }
  };

  const handleManualSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!trimmedManual) {
      setError('Paste a bitchord://pair link or BC1K- / BC1P- session token first.');
      return;
    }
    if (needsPin && pinInput.trim().length < 4) {
      setError('Enter the 4+ character PIN for this BC1P- key.');
      return;
    }
    await redeemPayload(trimmedManual, needsPin ? pinInput.trim() : null);
  };

  const handleContinueWithoutSigningIn = async () => {
    setError(null);
    try {
      if (!previewMode && runtime) {
        const nextMeta = await desktopApi.authSetSkipSignInPrompt(true);
        queryClient.setQueryData(['desktop', 'session-meta'], nextMeta);
      }
      if (previewMode) {
        if (window.location.hash === PREVIEW_HASH) {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
        onExitPreview();
      }
      setOpen(false);
    } catch (err) {
      setError(extractErrorMessage(err, 'Failed to save sign-in preference.'));
    }
  };

  if (scanning) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Desktop QR camera scanner"
        className="fixed inset-0 z-[calc(var(--z-modal)+10)] flex flex-col justify-between bg-transparent p-5 pt-[calc(24px+var(--safe-top))] pb-[calc(24px+var(--safe-bottom))]"
      >
        <div className="mx-auto max-w-[340px] rounded-[16px] bg-black/75 px-4 py-3 text-center text-white backdrop-blur-xs">
          <p className="type-title-3-emphasized text-white">Scan BitChord Desktop QR</p>
          <p className="mt-0.5 type-callout text-white/80">
            Point your camera at the QR code shown in Desktop Settings.
          </p>
        </div>

        <div className="relative mx-auto size-[250px]" aria-hidden="true">
          <span className="absolute top-0 left-0 size-9 rounded-tl-[16px] border-t-4 border-l-4 border-white" />
          <span className="absolute top-0 right-0 size-9 rounded-tr-[16px] border-t-4 border-r-4 border-white" />
          <span className="absolute bottom-0 left-0 size-9 rounded-bl-[16px] border-b-4 border-l-4 border-white" />
          <span className="absolute right-0 bottom-0 size-9 rounded-br-[16px] border-r-4 border-b-4 border-white" />
        </div>

        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => void stopCameraScanner()}
            className="inline-flex min-h-[48px] min-w-[168px] items-center justify-center gap-2 rounded-pill bg-black/80 px-6 text-[15px] font-semibold text-white ring-1 ring-white/25 backdrop-blur-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <X size={18} aria-hidden="true" />
            <span>Cancel Scan</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-[calc(var(--z-modal)+2)] flex items-end justify-center bg-black/55 p-3 pb-[calc(12px+var(--safe-bottom))] backdrop-blur-xs animate-fade sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mobile-pair-title"
      aria-describedby="mobile-pair-subtitle"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget && !submitting) dismissRemindLater();
      }}
    >
      <div
        className="flex max-h-[min(92dvh,780px)] w-[min(460px,100%)] flex-col overflow-hidden rounded-[22px] border border-(--labelDivider) bg-(--systemStandardThickMaterialSover) text-primary shadow-[0_24px_64px_rgba(0,0,0,0.48)] animate-zoom"
        style={{ backdropFilter: 'saturate(200%) blur(26px)' }}
        onClick={(ev) => ev.stopPropagation()}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-(--labelDivider) px-5 pt-4 pb-3.5">
          <div className="min-w-0">
            <h2 id="mobile-pair-title" className="type-[700_18px/22px] text-primary">
              Sign in with BitChord Desktop
            </h2>
            <p id="mobile-pair-subtitle" className="mt-1 type-footnote text-secondary">
              Scan the QR code in Desktop Settings to link your account and local Wi-Fi sync.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            disabled={submitting}
            onClick={dismissRemindLater}
            aria-label="Close Desktop pairing"
            className="grid min-h-[44px] min-w-[44px] flex-none place-items-center rounded-full text-secondary transition-colors hover:bg-quinary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
          >
            <X size={18} strokeWidth={2.2} aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
          {successInfo ? (
            <div
              role="status"
              className="flex flex-col items-center space-y-3 rounded-[18px] border border-green/35 bg-green/10 px-5 py-6 text-center"
            >
              <CheckCircle2 size={40} className="text-green" aria-hidden="true" />
              <div className="space-y-1">
                <p className="type-title-2-emphasized text-primary">
                  Signed in as {successInfo.accountName}
                </p>
                <p className="type-callout text-secondary">
                  {successInfo.desktop
                    ? `Paired with ${successInfo.desktop.desktopName} on local Wi-Fi.`
                    : 'Your YouTube Music session is now active on this phone.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex min-h-[48px] w-full items-center justify-center rounded-pill bg-key-bg px-5 text-[15px] font-semibold text-white transition-opacity hover:opacity-90"
              >
                Start Listening
              </button>
            </div>
          ) : submitting ? (
            <div className="flex min-h-[220px] flex-col items-center justify-center rounded-[16px] border border-(--labelDivider) bg-quinary/70 p-5 text-center">
              <RefreshCw size={24} className="animate-spin text-key" aria-hidden="true" />
              <p className="mt-3 type-title-3-emphasized text-primary">
                Connecting to BitChord Desktop...
              </p>
              <p className="mt-1 type-callout text-secondary">
                Decrypting your session locally and verifying YouTube Music access.
              </p>
            </div>
          ) : (
            <>
              <div
                role="tablist"
                aria-label="Desktop pairing methods"
                className="grid grid-cols-2 gap-1 rounded-[12px] border border-(--labelDivider) bg-quinary p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'scan'}
                  onClick={() => {
                    setTab('scan');
                    setError(null);
                  }}
                  className={`flex min-h-[44px] items-center justify-center gap-2 rounded-[9px] px-3 text-[13px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key ${
                    tab === 'scan'
                      ? 'bg-page text-primary shadow-xs'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  <QrCode size={16} aria-hidden="true" />
                  <span>Scan QR</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'manual'}
                  onClick={() => {
                    setTab('manual');
                    setError(null);
                  }}
                  className={`flex min-h-[44px] items-center justify-center gap-2 rounded-[9px] px-3 text-[13px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key ${
                    tab === 'manual'
                      ? 'bg-page text-primary shadow-xs'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  <KeyRound size={16} aria-hidden="true" />
                  <span>Enter Code / Link</span>
                </button>
              </div>

              <label className="block space-y-1">
                <span className="block type-callout-emphasized text-primary">
                  Phone Name (optional)
                </span>
                <input
                  type="text"
                  value={deviceName}
                  onChange={(ev) => setDeviceName(ev.currentTarget.value)}
                  placeholder="My Android Phone"
                  autoComplete="off"
                  className="min-h-[44px] w-full rounded-[12px] border border-(--labelDivider) bg-page px-3 py-2 text-[14px] text-primary placeholder:text-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
                />
              </label>

              <div>
                <div
                  role="radiogroup"
                  aria-label="Mobile session persistence"
                  className="grid grid-cols-2 gap-1 rounded-[14px] border border-(--labelDivider) bg-quaternary p-1"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={keepSignedIn}
                    onClick={() => setKeepSignedIn(true)}
                    className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-[10px] px-3 py-2 text-[13px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key ${
                      keepSignedIn
                        ? 'bg-page text-primary shadow-xs'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    <ShieldCheck size={15} aria-hidden="true" />
                    <span>Keep me signed in</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={!keepSignedIn}
                    onClick={() => setKeepSignedIn(false)}
                    className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-[10px] px-3 py-2 text-[13px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key ${
                      !keepSignedIn
                        ? 'bg-page text-primary shadow-xs'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    <Clock size={15} aria-hidden="true" />
                    <span>This session only</span>
                  </button>
                </div>
                <p className="mt-1.5 px-1 type-caption-1 text-secondary">
                  {keepSignedIn
                    ? 'Stored encrypted on your phone across app restarts.'
                    : 'Held in memory only until BitChord Mobile closes.'}
                </p>
              </div>

              {tab === 'scan' ? (
                <div
                  role="tabpanel"
                  aria-label="Camera QR scanner"
                  className="space-y-3 rounded-[16px] border border-(--labelDivider) bg-quinary/65 p-4 text-center"
                >
                  <div className="mx-auto grid size-12 place-items-center rounded-full bg-quaternary text-primary">
                    <MonitorSmartphone size={22} aria-hidden="true" />
                  </div>
                  <div className="space-y-1">
                    <p className="type-body-emphasized text-primary">
                      Pair on the same Wi-Fi network
                    </p>
                    <p className="type-callout text-secondary">
                      Open BitChord Desktop, choose Settings &gt; Pair Mobile Device, then scan the QR code.
                    </p>
                  </div>
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      disabled={startingScan || decodingPhoto}
                      aria-busy={startingScan}
                      onClick={() => void handleStartScan()}
                      className="inline-flex min-h-[50px] w-full items-center justify-center gap-2 rounded-pill bg-key-bg px-5 text-[15px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
                    >
                      <Camera size={18} aria-hidden="true" />
                      <span>{startingScan ? 'Opening Camera...' : 'Scan Desktop QR'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={startingScan || decodingPhoto}
                      aria-busy={decodingPhoto}
                      onClick={() => photoInputRef.current?.click()}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-pill border border-(--labelDivider) bg-page px-4 text-[13px] font-semibold text-primary transition-colors hover:bg-quaternary disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
                    >
                      <ImageIcon size={16} aria-hidden="true" />
                      <span>{decodingPhoto ? 'Reading QR Image...' : 'Scan Photo / Screenshot'}</span>
                    </button>
                  </div>
                  <div className="flex items-center justify-center gap-1.5 type-caption-1 text-secondary">
                    <Wifi size={13} aria-hidden="true" />
                    <span>Encrypted locally with the QR key</span>
                  </div>
                </div>
              ) : (
                <form
                  role="tabpanel"
                  aria-label="Manual pairing link or 1-Key token"
                  onSubmit={(ev) => void handleManualSubmit(ev)}
                  className="space-y-3 rounded-[16px] border border-(--labelDivider) bg-quinary/65 p-4"
                >
                  <div>
                    <label htmlFor="mobile-pair-input" className="block type-callout-emphasized text-primary">
                      Paste pairing link or 1-Key Session
                    </label>
                    <p className="mt-0.5 type-caption-1 text-secondary">
                      Accepts <code className="font-mono">bitchord://pair?...</code>, <code className="font-mono">BC1K-</code>, or <code className="font-mono">BC1P-</code>.
                    </p>
                    <textarea
                      id="mobile-pair-input"
                      rows={3}
                      value={manualInput}
                      onChange={(ev) => {
                        setManualInput(ev.currentTarget.value);
                        setError(null);
                      }}
                      placeholder="bitchord://pair?... or BC1K-..."
                      spellCheck={false}
                      autoComplete="off"
                      className="mt-2 w-full rounded-[12px] border border-(--labelDivider) bg-page px-3 py-2.5 font-mono text-[12px] text-primary placeholder:text-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
                    />
                  </div>

                  {needsPin && (
                    <div>
                      <label htmlFor="mobile-pair-pin-input" className="block type-callout-emphasized text-primary">
                        Key PIN
                      </label>
                      <input
                        id="mobile-pair-pin-input"
                        type="password"
                        value={pinInput}
                        onChange={(ev) => {
                          setPinInput(ev.currentTarget.value);
                          setError(null);
                        }}
                        placeholder="Enter 4+ character PIN"
                        autoComplete="off"
                        className="mt-1.5 min-h-[44px] w-full rounded-[12px] border border-(--labelDivider) bg-page px-3 py-2 text-[14px] text-primary placeholder:text-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-pill bg-key-bg px-4 text-[14px] font-semibold text-white transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
                  >
                    <KeyRound size={16} aria-hidden="true" />
                    <span>Connect &amp; Sign In</span>
                  </button>
                </form>
              )}

              <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                aria-label="Choose QR code image"
                className="sr-only"
                onChange={(ev) => void handlePhotoSelected(ev)}
              />

              {error && (
                <div role="alert" className="space-y-2 rounded-[12px] border border-red/30 bg-red/10 p-3">
                  <p className="type-footnote text-red">{error}</p>
                  {(permissionDenied || cameraError) && (
                    <div className="flex flex-wrap gap-2">
                      {permissionDenied && (
                        <button
                          type="button"
                          onClick={() => void openAppSettings()}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-pill border border-(--labelDivider) bg-page px-3.5 text-[12px] font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
                        >
                          <Settings2 size={14} aria-hidden="true" />
                          <span>Open App Settings</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={decodingPhoto}
                        onClick={() => photoInputRef.current?.click()}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-pill border border-(--labelDivider) bg-page px-3.5 text-[12px] font-semibold text-primary disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
                      >
                        <ImageIcon size={14} aria-hidden="true" />
                        <span>Scan Photo / Screenshot</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setTab('manual');
                          setPermissionDenied(false);
                          setCameraError(false);
                        }}
                        className="inline-flex min-h-[44px] items-center rounded-pill bg-quaternary px-3.5 text-[12px] font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
                      >
                        Enter Manually
                      </button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {!successInfo && (
          <div className="grid shrink-0 grid-cols-1 border-t border-(--labelDivider) sm:grid-cols-2">
            <button
              type="button"
              disabled={submitting}
              onClick={dismissRemindLater}
              className="flex min-h-[46px] w-full items-center justify-center px-4 text-[14px] font-medium text-primary transition-colors hover:bg-primary/8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-key"
            >
              Remind me later
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleContinueWithoutSigningIn()}
              className="flex min-h-[46px] w-full items-center justify-center border-t border-(--labelDivider) px-4 text-[14px] font-normal text-secondary transition-colors hover:bg-primary/8 hover:text-primary sm:border-t-0 sm:border-l focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-key"
            >
              Continue without signing in
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
