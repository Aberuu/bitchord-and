import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Monitor, Music2, QrCode, RefreshCw, Unlink, Users, Wifi, WifiOff } from 'lucide-react';
import { PrefetchLink } from '@/components/PrefetchLink';
import {
  desktopApi,
  isMobileAppBuild,
  isTauriMobile,
  isTauriRuntime,
  type DesktopHealthSnapshot,
  type PairedDesktopConfig,
} from '@/desktop/tauriBridge';
import { settingsUi } from '@/pages/settingsStyles';
import { useUi } from '@/state/ui';

interface PairedDesktopCardProps {
  compact?: boolean;
  initialDesktop?: PairedDesktopConfig | null;
  initialHealth?: DesktopHealthSnapshot | null;
}

export function PairedDesktopCard({
  compact = false,
  initialDesktop,
  initialHealth,
}: PairedDesktopCardProps = {}) {
  const qc = useQueryClient();
  const setQuickSignInOpen = useUi((s) => s.setQuickSignInOpen);
  const runtime = isTauriRuntime();
  const visible = isTauriMobile() || isMobileAppBuild || initialDesktop !== undefined;

  const pairedQuery = useQuery({
    queryKey: ['mobile', 'paired-desktop'],
    queryFn: () => desktopApi.pairingGetPairedDesktop(),
    enabled: runtime && initialDesktop === undefined,
    initialData: initialDesktop,
    staleTime: 15_000,
  });

  const paired = initialDesktop !== undefined ? initialDesktop : (pairedQuery.data ?? null);

  const healthQuery = useQuery({
    queryKey: ['mobile', 'paired-desktop-health', paired?.lanUrl],
    queryFn: () => desktopApi.pairingCheckDesktopHealth(),
    enabled: runtime && Boolean(paired) && initialHealth === undefined,
    initialData: initialHealth ?? undefined,
    staleTime: 10_000,
    retry: false,
  });

  const disconnectMutation = useMutation({
    mutationFn: () => desktopApi.pairingDisconnectDesktop(),
    onSuccess: () => {
      qc.setQueryData(['mobile', 'paired-desktop'], null);
      void qc.invalidateQueries({ queryKey: ['mobile', 'paired-desktop'] });
    },
  });

  if (!visible) return null;

  const health = initialHealth !== undefined ? initialHealth : healthQuery.data;

  return (
    <section aria-label="Paired Desktop" className="mb-5">
      <h2 className={settingsUi.sectionHeader}>BitChord Desktop</h2>
      <div className={settingsUi.group}>
        {!paired ? (
          <div className="flex flex-col gap-3 px-4 py-4">
            <div className="flex items-start gap-3">
              <span className="grid size-10 flex-none place-items-center rounded-[12px] bg-quaternary text-primary">
                <Monitor size={20} aria-hidden="true" />
              </span>
              <div className={settingsUi.rowText}>
                <span className="type-title-3-emphasized text-primary">Not paired with a desktop yet</span>
                <span className={settingsUi.rowDetail}>
                  Scan a QR code from BitChord Desktop to transfer your YouTube Music session and pair local Wi-Fi sync.
                </span>
              </div>
            </div>
            <div>
              <button
                type="button"
                onClick={() => setQuickSignInOpen(true)}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-pill bg-key-bg px-4 text-[13px] font-semibold text-white transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-key"
              >
                <QrCode size={16} aria-hidden="true" />
                <span>Scan Desktop QR</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3 px-4 py-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-3">
                <span className="grid size-10 flex-none place-items-center rounded-[12px] bg-quaternary text-primary">
                  <Monitor size={20} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="truncate type-title-3-emphasized text-primary">{paired.desktopName}</p>
                  <p className="truncate font-mono text-[12px] text-secondary">{paired.lanUrl}</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Check Desktop connection"
                onClick={() => void healthQuery.refetch()}
                disabled={healthQuery.isFetching}
                className="grid min-h-[44px] min-w-[44px] flex-none place-items-center rounded-full bg-quaternary text-primary transition-colors hover:bg-tracklist-hover disabled:opacity-50"
              >
                <RefreshCw
                  size={16}
                  className={healthQuery.isFetching ? 'animate-spin' : undefined}
                  aria-hidden="true"
                />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-[12px] bg-page/75 px-3 py-2.5 text-[12px]">
              {healthQuery.isLoading ? (
                <span className="text-secondary">Checking Desktop on Wi-Fi...</span>
              ) : health?.online ? (
                <>
                  <Wifi size={14} className="text-green" aria-hidden="true" />
                  <span className="font-semibold text-green">Online on Wi-Fi</span>
                  {health.nowPlaying && (
                    <span className="flex min-w-0 items-center gap-1.5 text-secondary">
                      <Music2 size={13} className="flex-none" aria-hidden="true" />
                      <span className="truncate">
                        {health.nowPlaying.title} ({health.nowPlaying.artist})
                      </span>
                    </span>
                  )}
                </>
              ) : (
                <>
                  <WifiOff size={14} className="text-secondary" aria-hidden="true" />
                  <span className="text-secondary">
                    {health?.error || 'Desktop offline or on a different Wi-Fi network'}
                  </span>
                </>
              )}
            </div>

            {!compact && (
              <div className="flex flex-wrap gap-2">
                <PrefetchLink
                  to="/settings/listen-together"
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-pill bg-quaternary px-4 text-[13px] font-semibold text-primary transition-colors hover:bg-tracklist-hover"
                >
                  <Users size={15} aria-hidden="true" />
                  <span>Listen Together LAN</span>
                </PrefetchLink>
                <button
                  type="button"
                  onClick={() => setQuickSignInOpen(true)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-pill bg-quaternary px-4 text-[13px] font-semibold text-primary transition-colors hover:bg-tracklist-hover"
                >
                  <QrCode size={15} aria-hidden="true" />
                  <span>Scan New QR</span>
                </button>
                <button
                  type="button"
                  disabled={disconnectMutation.isPending}
                  onClick={() => disconnectMutation.mutate()}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-pill border border-(--labelDivider) px-4 text-[13px] font-medium text-secondary transition-colors hover:bg-quaternary hover:text-red disabled:opacity-50"
                >
                  <Unlink size={15} aria-hidden="true" />
                  <span>{disconnectMutation.isPending ? 'Unpairing...' : 'Unpair'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
