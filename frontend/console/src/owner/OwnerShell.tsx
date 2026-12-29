// Reusable owner shell (S4-FE-03, S6-FE-14): sidebar with restaurant identity and workspace
// navigation, a top bar and an optional AI side panel. RES-03 renders its dashboard pages inside
// this shell. Pages the owner may not open yet stay visible but locked (aria-disabled).
import { type ReactNode, useEffect, useState } from 'react';
import { ModalDrawer } from '../owner-dashboard/drawer';
import { Button } from '../ui';
import { ICONS, Icon, type IconName } from './icons';
import { OWNER_PAGE_LABELS } from './routes';
import type { OwnerPage } from './setup';

export type { OwnerPage } from './setup';

// Restaurant Setup sits last (design feedback, 10 Nov): the dashboard pages come first.
const NAV: { id: OwnerPage; icon: IconName }[] = [
  { id: 'overview', icon: 'home' },
  { id: 'report', icon: 'report' },
  { id: 'performance', icon: 'chart' },
  { id: 'menu', icon: 'menu' },
  { id: 'actions', icon: 'action' },
  { id: 'setup', icon: 'store' },
];

const LOCKED_HINT_ID = 'owner-nav-locked-hint';

export interface OwnerShellProps {
  /** The venue every page in this shell is scoped to. */
  venueId: string;
  restaurantName: string;
  current: OwnerPage;
  onNavigate: (page: OwnerPage) => void;
  /** Pages the owner may open; the rest are shown locked. Defaults to all pages. */
  available?: ReadonlySet<OwnerPage>;
  /** Pages listed in the sidebar at all. Defaults to all pages. */
  visible?: ReadonlySet<OwnerPage>;
  lockedHint?: string;
  topbar: ReactNode;
  aside?: ReactNode;
  mobileAiDrawer?: boolean;
  children: ReactNode;
}

export function OwnerShell({
  venueId,
  restaurantName,
  current,
  onNavigate,
  available,
  visible,
  lockedHint = 'These pages open after you publish your menu.',
  topbar,
  aside,
  mobileAiDrawer,
  children,
}: OwnerShellProps) {
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches,
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  useEffect(() => {
    if (!mobileAiDrawer) return;
    const query = window.matchMedia('(max-width: 900px)');
    const syncWidth = () => {
      setNarrow(query.matches);
      if (!query.matches) setDrawerOpen(false);
    };
    syncWidth();
    query.addEventListener('change', syncWidth);
    return () => query.removeEventListener('change', syncWidth);
  }, [mobileAiDrawer]);
  const drawer = mobileAiDrawer && narrow;
  const isOpen = (page: OwnerPage) => !available || available.has(page);
  const items = NAV.filter((item) => !visible || visible.has(item.id));
  const anyLocked = items.some((item) => !isOpen(item.id));
  return (
    <div className="owner-shell" data-venue-id={venueId}>
      <a className="owner-skip" href="#owner-content">
        Skip to content
      </a>
      <aside className="owner-sidebar" aria-label="Restaurant navigation">
        <div className="owner-brand">
          <div className="owner-brand__row">
            <img src={ICONS.logo} alt="" width={28} height={28} />
            <span className="owner-brand__name">PeekaPlate</span>
          </div>
          <span className="owner-brand__sub">Owner Dashboard</span>
        </div>
        <div className="owner-identity">
          <span className="owner-identity__name">{restaurantName}</span>
          <span className="owner-identity__kind">Restaurant</span>
        </div>
        <span className="owner-nav-label" id="owner-nav-label">
          Workspace
        </span>
        <nav className="owner-nav" aria-labelledby="owner-nav-label">
          <ul>
            {items.map((item) => {
              const open = isOpen(item.id);
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="owner-nav__item"
                    onFocus={({ currentTarget }) => {
                      // Native Tab navigation may leave a partially visible phone tab clipped.
                      const strip = currentTarget.closest('ul');
                      if (
                        currentTarget.matches(':focus-visible') &&
                        strip &&
                        strip.scrollWidth > strip.clientWidth
                      )
                        currentTarget.scrollIntoView({ block: 'nearest', inline: 'center' });
                    }}
                    title={OWNER_PAGE_LABELS[item.id]}
                    aria-current={current === item.id ? 'page' : undefined}
                    aria-disabled={open ? undefined : true}
                    aria-describedby={open ? undefined : LOCKED_HINT_ID}
                    onClick={() => {
                      if (open) onNavigate(item.id);
                    }}
                  >
                    <span className="owner-nav__label">
                      <Icon name={item.icon} size={19} />
                      <span className="owner-nav__text">{OWNER_PAGE_LABELS[item.id]}</span>
                    </span>
                    {!open && <Icon name="lock" size={16} />}
                  </button>
                </li>
              );
            })}
          </ul>
          {anyLocked && (
            <p className="owner-nav-hint" id={LOCKED_HINT_ID}>
              {lockedHint}
            </p>
          )}
        </nav>
      </aside>
      <div className="owner-main">
        <header className="owner-topbar">
          {topbar}
          {drawer && (
            <Button
              className="owner-ask-ai"
              variant="outline"
              aria-haspopup="dialog"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
            >
              Ask AI
            </Button>
          )}
        </header>
        <main id="owner-content" className="owner-content" tabIndex={-1}>
          {children}
        </main>
      </div>
      {drawer
        ? drawerOpen && (
            <ModalDrawer label="Ask PeekaPlate AI" onClose={() => setDrawerOpen(false)}>
              <div className="owner-ai-drawer__close">
                <Button variant="outline" onClick={() => setDrawerOpen(false)}>
                  Close
                </Button>
              </div>
              {aside}
            </ModalDrawer>
          )
        : aside}
    </div>
  );
}
