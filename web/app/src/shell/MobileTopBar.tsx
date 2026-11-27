import { ArrowUpCircle, Menu, Settings } from 'lucide-react';
import { PrefetchLink, PrefetchNavLink } from '@/components/PrefetchLink';
import { LogoMark } from '@/components/icons/LogoMark';
import { useUi } from '@/state/ui';
import { BackButton } from './BackButton';

/** Below 484px the sidebar folds into this compact header + bottom glass pill navigation. */
export function MobileTopBar() {
  const setDrawerOpen = useUi((s) => s.setDrawerOpen);
  const hasPendingUpdate = useUi((s) => s.hasPendingUpdate);
  const updateModalOpen = useUi((s) => s.updateModalOpen);
  const setUpdateModalOpen = useUi((s) => s.setUpdateModalOpen);

  return (
    <header className="hidden max-sm:absolute max-sm:inset-x-0 max-sm:top-0 max-sm:z-[calc(var(--z-web-chrome)-2)] max-sm:flex max-sm:h-[calc(var(--mobile-top-bar-height)+var(--safe-top))] max-sm:items-center max-sm:justify-between max-sm:gap-2 max-sm:px-2 max-sm:pt-(--safe-top) max-sm:glass-material">
      <div className="flex min-w-[44px] items-center">
        <button
          type="button"
          className="grid size-11 place-items-center rounded-full text-primary hover:bg-quinary"
          aria-label="Open menu"
          onClick={() => setDrawerOpen(true)}
        >
          <Menu size={22} strokeWidth={2} aria-hidden="true" />
        </button>
        <BackButton
          hideWhenDisabled
          iconSize={22}
          className="grid size-11 place-items-center rounded-full text-primary transition-colors hover:bg-quinary active:scale-95"
        />
      </div>
      <PrefetchLink
        to="/home"
        className="inline-flex min-w-0 items-center justify-center gap-1.5 type-[700_16px/20px]"
        aria-label="BitChord, Home"
      >
        <LogoMark size={20} className="text-primary" />
        <span className="truncate">BitChord</span>
      </PrefetchLink>
      <div className="flex min-w-[44px] items-center justify-end gap-2">
        {hasPendingUpdate && !updateModalOpen && (
          <button
            type="button"
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-pill bg-key/15 px-3 text-[12px] font-semibold text-key transition-colors hover:bg-key/25 focus-visible:outline-2 focus-visible:outline-key"
            aria-label="Open Software Update"
            title="Update available"
            onClick={() => setUpdateModalOpen(true)}
          >
            <ArrowUpCircle size={15} aria-hidden="true" />
            <span>Update</span>
          </button>
        )}
        <PrefetchNavLink
          to="/settings"
          className="grid size-11 place-items-center rounded-full text-secondary hover:bg-quinary hover:text-primary aria-[current=page]:text-key"
          aria-label="Settings"
        >
          <Settings size={20} strokeWidth={2} aria-hidden="true" />
        </PrefetchNavLink>
      </div>
    </header>
  );
}
