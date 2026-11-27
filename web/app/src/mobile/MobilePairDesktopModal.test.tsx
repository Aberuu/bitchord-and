// @vitest-environment happy-dom
import { QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RedeemPairingResult } from '@/desktop/tauriBridge';
import { queryClient } from '@/lib/queryClient';
import { partySettings } from '@/party/listenTogether';
import { useUi } from '@/state/ui';
import { extractErrorMessage, MobilePairDesktopModal } from './MobilePairDesktopModal';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const decodeQrFromImageFileMock = vi.fn<(file: File) => Promise<string>>();
vi.mock('./decodeQrImage', () => ({
  decodeQrFromImageFile: (file: File) => decodeQrFromImageFileMock(file),
}));

const checkPermissionsMock = vi.fn(async () => 'prompt');
const requestPermissionsMock = vi.fn(async () => 'granted');
const scanMock = vi.fn(async (_opts?: unknown) => ({
  content:
    'bitchord://pair?v=1&h=192.168.1.42&p=47821&id=offer-1&k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&c=7K49MP',
  format: 'QR_CODE',
  bounds: {},
}));
const cancelMock = vi.fn(async () => {});
const openAppSettingsMock = vi.fn(async () => {});

vi.mock('@tauri-apps/plugin-barcode-scanner', () => ({
  Format: { QRCode: 'QR_CODE' },
  checkPermissions: () => checkPermissionsMock(),
  requestPermissions: () => requestPermissionsMock(),
  scan: (opts: unknown) => scanMock(opts),
  cancel: () => cancelMock(),
  openAppSettings: () => openAppSettingsMock(),
}));

const pairingRedeemQrMock = vi.fn<
  (qrPayload: string, pin: string | null, deviceName: string | null, keepSignedIn: boolean) => Promise<RedeemPairingResult>
>();
const skipSignInPromptMock = vi.fn(async (skip: boolean) => ({
  persistence: 'signed_out' as const,
  source: null,
  skipSignInPrompt: skip,
}));

vi.mock('@/desktop/tauriBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/desktop/tauriBridge')>();
  return {
    ...actual,
    isMobileAppBuild: true,
    isTauriRuntime: () => true,
    isTauriDesktop: () => true,
    isTauriMobile: () => true,
    isDesktopShell: () => false,
    desktopApi: {
      ...actual.desktopApi,
      authGetSessionMeta: vi.fn(async () => ({
        persistence: 'signed_out' as const,
        source: null,
        skipSignInPrompt: false,
      })),
      authSetSkipSignInPrompt: (skip: boolean) => skipSignInPromptMock(skip),
      onSessionMetaChanged: vi.fn(async () => () => {}),
      onDesktopPaired: vi.fn(async () => () => {}),
      pairingRedeemQr: (
        qrPayload: string,
        pin: string | null,
        deviceName: string | null,
        keepSignedIn: boolean,
      ) => pairingRedeemQrMock(qrPayload, pin, deviceName, keepSignedIn),
    },
  };
});

async function flushUi(ms = 25) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeRedeemSuccess(): RedeemPairingResult {
  return {
    persistence: 'persistent',
    auth: {
      browserSignedIn: true,
      connected: true,
      signedIn: true,
      accounts: [],
      active: {
        id: 'ch-mobile-1',
        name: 'Abel',
        handle: '@abel',
        avatarUrl: null,
        brand: false,
        authUser: '0',
      },
      problem: null,
    },
    pairedDesktop: {
      desktopId: 'desk-1',
      desktopName: 'Studio PC',
      lanUrl: 'http://192.168.1.42:47821',
      syncPin: '9912',
      pairedAtMs: Date.now(),
      capabilities: ['listen-together', 'stats-sync'],
    },
  };
}

describe('MobilePairDesktopModal', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    queryClient.clear();
    useUi.setState({ quickSignInOpen: true, quickSignInRemindedThisRun: false });

    checkPermissionsMock.mockReset().mockResolvedValue('prompt');
    requestPermissionsMock.mockReset().mockResolvedValue('granted');
    scanMock.mockReset().mockResolvedValue({
      content:
        'bitchord://pair?v=1&h=192.168.1.42&p=47821&id=offer-1&k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&c=7K49MP',
      format: 'QR_CODE',
      bounds: {},
    });
    cancelMock.mockReset().mockResolvedValue(undefined);
    openAppSettingsMock.mockReset().mockResolvedValue(undefined);
    decodeQrFromImageFileMock.mockReset().mockResolvedValue(
      'bitchord://pair?v=1&h=192.168.1.42&p=47821&id=offer-photo&k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&c=7K49MP',
    );
    pairingRedeemQrMock.mockReset().mockResolvedValue(makeRedeemSuccess());
    skipSignInPromptMock.mockReset();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  async function renderModal() {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MobilePairDesktopModal
            forceOpen
            initialSessionMeta={{
              persistence: 'signed_out',
              source: null,
              skipSignInPrompt: false,
            }}
          />
        </QueryClientProvider>,
      );
    });
    await flushUi();
  }

  it('requests camera permission, scans QR, redeems desktop session, and saves Listen Together LAN server', async () => {
    await renderModal();

    const nameInput = host.querySelector<HTMLInputElement>('input[placeholder="My Android Phone"]');
    expect(nameInput).toBeTruthy();
    await act(async () => {
      setControlValue(nameInput!, 'Pixel 9');
    });

    const scanBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Scan Desktop QR'),
    );
    expect(scanBtn).toBeTruthy();

    await act(async () => {
      scanBtn!.click();
    });
    await flushUi(180);

    expect(checkPermissionsMock).toHaveBeenCalledTimes(1);
    expect(requestPermissionsMock).toHaveBeenCalledTimes(1);
    expect(scanMock).toHaveBeenCalledTimes(1);
    expect(pairingRedeemQrMock).toHaveBeenCalledWith(
      'bitchord://pair?v=1&h=192.168.1.42&p=47821&id=offer-1&k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&c=7K49MP',
      null,
      'Pixel 9',
      true,
    );
    expect(partySettings().customServer).toBe('http://192.168.1.42:47821');
    expect(host.textContent).toContain('Signed in as Abel');
    expect(host.textContent).toContain('Paired with Studio PC on local Wi-Fi.');
  });

  it('shows camera permission recovery actions when permission is denied', async () => {
    checkPermissionsMock.mockResolvedValue('denied');
    requestPermissionsMock.mockResolvedValue('denied');
    await renderModal();

    const scanBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Scan Desktop QR'),
    );
    await act(async () => {
      scanBtn!.click();
    });
    await flushUi(180);

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Camera permission is required');

    const settingsBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Open App Settings'),
    );
    expect(settingsBtn).toBeTruthy();
    await act(async () => {
      settingsBtn!.click();
    });
    expect(openAppSettingsMock).toHaveBeenCalledTimes(1);

    const manualFallbackBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Enter Manually'),
    );
    await act(async () => {
      manualFallbackBtn!.click();
    });
    expect(host.querySelector('#mobile-pair-input')).toBeTruthy();
  });

  it('validates manual BC1P- PIN entry and surfaces backend redemption errors cleanly', async () => {
    await renderModal();

    const manualTab = Array.from(host.querySelectorAll('[role="tab"]')).find((el) =>
      el.textContent?.includes('Enter Code / Link'),
    ) as HTMLButtonElement | undefined;
    expect(manualTab).toBeTruthy();
    await act(async () => {
      manualTab!.click();
    });

    const input = host.querySelector<HTMLTextAreaElement>('#mobile-pair-input');
    expect(input).toBeTruthy();
    await act(async () => {
      setControlValue(input!, 'BC1P-encrypted-blob');
    });

    const pinInput = host.querySelector<HTMLInputElement>('#mobile-pair-pin-input');
    expect(pinInput).toBeTruthy();
    await act(async () => {
      setControlValue(pinInput!, '12');
    });

    const submitBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Connect & Sign In'),
    );
    await act(async () => {
      submitBtn!.click();
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Enter the 4+ character PIN');
    expect(pairingRedeemQrMock).not.toHaveBeenCalled();

    pairingRedeemQrMock.mockRejectedValueOnce(new Error('Pairing link expired'));
    await act(async () => {
      setControlValue(pinInput!, '4321');
    });
    await act(async () => {
      submitBtn!.click();
    });
    await flushUi();

    expect(pairingRedeemQrMock).toHaveBeenCalledWith('BC1P-encrypted-blob', '4321', null, true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Pairing link expired');
  });

  it('dismisses on Remind me later and Escape key', async () => {
    await renderModal();

    const remindBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Remind me later'),
    );
    await act(async () => {
      remindBtn!.click();
    });
    expect(useUi.getState().quickSignInOpen).toBe(false);
    expect(useUi.getState().quickSignInRemindedThisRun).toBe(true);

    useUi.setState({ quickSignInOpen: true, quickSignInRemindedThisRun: false });
    await flushUi();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(useUi.getState().quickSignInOpen).toBe(false);
  });

  it('extracts readable messages from Tauri object rejections instead of [object Object] and handles cancel silently', async () => {
    expect(extractErrorMessage({ message: 'Camera unavailable' }, 'Fallback')).toBe('Camera unavailable');
    expect(extractErrorMessage({ error: { reason: 'Native failure' } }, 'Fallback')).toBe('Native failure');
    expect(extractErrorMessage({}, 'Fallback')).toBe('Fallback');

    checkPermissionsMock.mockResolvedValue('granted');
    scanMock.mockRejectedValueOnce({
      message: 'Something went wrong configuring the BarcodeScanner',
      code: 'SCANNER_ERROR',
    });
    await renderModal();

    const scanBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Scan Desktop QR'),
    );
    await act(async () => {
      scanBtn!.click();
    });
    await flushUi();

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Something went wrong configuring the BarcodeScanner');
    expect(alert?.textContent).not.toContain('[object Object]');
    expect(host.textContent).toContain('Scan Photo / Screenshot');
    expect(host.textContent).toContain('Enter Manually');

    scanMock.mockRejectedValueOnce({ message: 'cancelled' });
    await act(async () => {
      scanBtn!.click();
    });
    await flushUi();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('prevents concurrent scan calls on double-tap and supports offline photo QR fallback', async () => {
    checkPermissionsMock.mockResolvedValue('granted');
    let resolveScan!: (val: { content: string; format: string; bounds: Record<string, unknown> }) => void;
    scanMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveScan = resolve;
        }),
    );

    await renderModal();
    const scanBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Scan Desktop QR'),
    )!;

    await act(async () => {
      scanBtn.click();
      scanBtn.click();
    });
    await flushUi();
    expect(scanMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveScan({ content: '', format: 'QR_CODE', bounds: {} });
    });
    await flushUi();

    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"][aria-label="Choose QR code image"]');
    expect(fileInput).toBeTruthy();
    const photoFile = new File(['qr'], 'desktop-qr.png', { type: 'image/png' });
    Object.defineProperty(fileInput!, 'files', { value: [photoFile], configurable: true });
    await act(async () => {
      fileInput!.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushUi();

    expect(decodeQrFromImageFileMock).toHaveBeenCalledWith(photoFile);
    expect(pairingRedeemQrMock).toHaveBeenCalledWith(
      'bitchord://pair?v=1&h=192.168.1.42&p=47821&id=offer-photo&k=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&c=7K49MP',
      null,
      null,
      true,
    );
    expect(host.textContent).toContain('Signed in as Abel');
  });
});
