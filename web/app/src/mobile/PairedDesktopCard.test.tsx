// @vitest-environment happy-dom
import { QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopHealthSnapshot, PairedDesktopConfig } from '@/desktop/tauriBridge';
import { queryClient } from '@/lib/queryClient';
import { useUi } from '@/state/ui';
import { PairedDesktopCard } from './PairedDesktopCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const getPairedDesktopMock = vi.fn<() => Promise<PairedDesktopConfig | null>>();
const checkDesktopHealthMock = vi.fn<() => Promise<DesktopHealthSnapshot>>();
const disconnectDesktopMock = vi.fn<() => Promise<void>>();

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
      pairingGetPairedDesktop: () => getPairedDesktopMock(),
      pairingCheckDesktopHealth: () => checkDesktopHealthMock(),
      pairingDisconnectDesktop: () => disconnectDesktopMock(),
    },
  };
});

async function flushUi() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 25));
  });
}

const SAMPLE_DESKTOP: PairedDesktopConfig = {
  desktopId: 'desk-1',
  desktopName: 'Living Room PC',
  lanUrl: 'http://192.168.1.42:47821',
  syncPin: '4812',
  pairedAtMs: 1_730_000_000_000,
  capabilities: ['listen-together', 'stats-sync'],
};

describe('PairedDesktopCard', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    queryClient.clear();
    useUi.setState({ quickSignInOpen: false });

    getPairedDesktopMock.mockReset().mockResolvedValue(SAMPLE_DESKTOP);
    checkDesktopHealthMock.mockReset().mockResolvedValue({
      online: true,
      lanUrl: SAMPLE_DESKTOP.lanUrl,
      nowPlaying: {
        title: 'Nights',
        artist: 'Frank Ocean',
        album: 'Blonde',
        status: 'playing',
        updatedAtMs: 1_730_000_005_000,
      },
      serverMs: 1_730_000_005_000,
      error: null,
    });
    disconnectDesktopMock.mockReset().mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  async function renderCard(compact = false) {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <PairedDesktopCard compact={compact} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
    });
    await flushUi();
    await flushUi();
  }

  it('renders unpaired empty state and opens QR modal when clicked', async () => {
    getPairedDesktopMock.mockResolvedValueOnce(null);
    await renderCard();

    expect(host.textContent).toContain('Not paired with a desktop yet');
    const scanBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Scan Desktop QR'),
    );
    expect(scanBtn).toBeTruthy();

    await act(async () => {
      scanBtn!.click();
    });
    expect(useUi.getState().quickSignInOpen).toBe(true);
  });

  it('displays paired desktop health and Now Playing metadata when online', async () => {
    await renderCard();

    expect(host.textContent).toContain('Living Room PC');
    expect(host.textContent).toContain('http://192.168.1.42:47821');
    expect(host.textContent).toContain('Online on Wi-Fi');
    expect(host.textContent).toContain('Nights (Frank Ocean)');
    expect(host.textContent).toContain('Listen Together LAN');
  });

  it('shows offline error message, supports manual retry, and unpairs cleanly', async () => {
    checkDesktopHealthMock.mockResolvedValueOnce({
      online: false,
      lanUrl: SAMPLE_DESKTOP.lanUrl,
      nowPlaying: null,
      serverMs: null,
      error: 'Connection refused on port 47821',
    });
    await renderCard();

    expect(host.textContent).toContain('Connection refused on port 47821');

    const refreshBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Check Desktop connection"]');
    expect(refreshBtn).toBeTruthy();
    await act(async () => {
      refreshBtn!.click();
    });
    await flushUi();
    expect(checkDesktopHealthMock).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('Online on Wi-Fi');

    const unpairBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Unpair'),
    );
    expect(unpairBtn).toBeTruthy();
    await act(async () => {
      unpairBtn!.click();
    });
    await flushUi();
    expect(disconnectDesktopMock).toHaveBeenCalledTimes(1);
  });
});
