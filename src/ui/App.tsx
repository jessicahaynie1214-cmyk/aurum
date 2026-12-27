import { useCallback, useEffect, useMemo, useState } from 'react';
import { Ctx, type Route } from './context';
import { useData, usePhone, usePlan, useSyncState, useToday } from './hooks';
import { applyTheme } from './theme';
import { Button, Modal, Toasts, toast } from './components';
import { onLocalChange } from '../db/repo';
import { evaluateAchievements } from '../services/achievements';
import { CycleCelebration } from './modules/Achievements';
import { formatMoney } from '../domain/money';
import { isDemo, DB_MODE_KEY } from '../db/db';
import { onUpdateReady, applyUpdate } from './pwa';
import { Treasury } from './modules/Treasury';
import { Oracle } from './modules/Oracle';
import { Quests, QuickPoints, QuickProject } from './modules/Grimoire';
import { MoonIcon, PurseIcon, SwordIcon, TreeIcon } from './icons';
import { Bazaar, RewardEditor } from './modules/Bazaar';
import { ReviewPage } from './pages/Review';
import { SettingsPage } from './pages/Settings';
import { SyncPage } from './pages/Sync';
import { BackupPage } from './pages/Backup';
import { ReportsPage } from './pages/Reports';
import { SetupPage } from './pages/Setup';
import { formatDistance } from './util';

/** Primary navigation (Revision 1.2): four modules, in this order. The Destiny Map is part of the Oracle. */
const MODULES: { route: Route; key: keyof import('../domain/types').ApplicationSettings['moduleNames']; Icon: (p: { size?: number }) => React.ReactElement; short: string }[] = [
  { route: 'treasury', key: 'treasury', Icon: TreeIcon, short: 'Treasury' },
  { route: 'oracle', key: 'oracle', Icon: MoonIcon, short: 'Oracle' },
  { route: 'quests', key: 'grimoire', Icon: SwordIcon, short: 'Quests' },
  { route: 'bazaar', key: 'bazaar', Icon: PurseIcon, short: 'Bazaar' },
];

/** Old addresses keep working: #/destiny/… opens the Oracle's goal views, #/grimoire/… opens Quests. */
const ALIASES: Record<string, Route> = { destiny: 'oracle', grimoire: 'quests' };
const DESTINY_DEFAULT_TAB = 'weekly';

export function parseHash(hash = window.location.hash): { route: Route; sub: string | null } {
  const [r0, s0] = hash.replace(/^#\/?/, '').split('/');
  const valid: Route[] = ['treasury', 'oracle', 'quests', 'bazaar', 'review', 'settings', 'sync', 'backup', 'reports', 'setup'];
  const sub = s0 ? decodeURIComponent(s0) : null;
  if (r0 in ALIASES) return { route: ALIASES[r0], sub: r0 === 'destiny' ? sub ?? DESTINY_DEFAULT_TAB : sub };
  return { route: (valid.includes(r0 as Route) ? r0 : 'treasury') as Route, sub };
}

export function App() {
  const data = useData();
  const today = useToday();
  const plan = usePlan(data, today);
  const [{ route, sub }, setLoc] = useState(parseHash);
  const [menu, setMenu] = useState(false);
  const [quick, setQuick] = useState<null | 'menu' | 'points' | 'project' | 'reward'>(null);
  const [update, setUpdate] = useState(false);
  const phone = usePhone();
  const sync = useSyncState();

  useEffect(() => {
    const h = () => { setLoc(parseHash()); window.scrollTo({ top: 0 }); };
    const canon = () => {
      const r = window.location.hash.replace(/^#\/?/, '').split('/')[0];
      if (r in ALIASES) { const p = parseHash(); history.replaceState(null, '', `#/${p.route}${p.sub ? '/' + encodeURIComponent(p.sub) : ''}`); }
    };
    canon();
    window.addEventListener('hashchange', canon);
    window.addEventListener('hashchange', h);
    return () => { window.removeEventListener('hashchange', h); window.removeEventListener('hashchange', canon); };
  }, []);
  useEffect(() => onUpdateReady(setUpdate), []);
  // Achievements are evaluated after the user's own changes, when the app
  // starts or returns to the foreground, and after a sync. The same run first
  // closes a cycle whose month has ended (Revision 1.2). Duplicate awards are
  // impossible: every award and bonus has a unique ledger key.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        evaluateAchievements().then((o) => {
          for (const c of o.closed) toast(`${c.month ?? 'The'} cycle has ended. Earned achievements are kept.`);
          for (const i of o.earned) toast(`Achievement earned: ${i.snapshot.name}${i.snapshot.reward > 0 && !i.alreadyPaid ? ` (+${i.snapshot.reward} points)` : ''}`);
        }).catch(() => { /* retried after the next change */ });
      }, 250);
    };
    const off = onLocalChange(run);
    const vis = () => { if (document.visibilityState === 'visible') run(); };
    document.addEventListener('visibilitychange', vis);
    run();
    return () => { off(); clearTimeout(t); document.removeEventListener('visibilitychange', vis); };
  }, []);
  useEffect(() => {
    if (!sync?.lastSyncAt) return;
    const t = setTimeout(() => { evaluateAchievements().catch(() => {}); }, 500);
    return () => clearTimeout(t);
  }, [sync?.lastSyncAt]);
  useEffect(() => { if (data) applyTheme(data.settings.theme); }, [data?.settings.theme]);
  useEffect(() => { if (data) document.title = data.settings.appName || 'Aurum'; }, [data?.settings.appName]);

  const go = useCallback((r: Route, s?: string) => {
    window.location.hash = `#/${r}${s ? '/' + encodeURIComponent(s) : ''}`;
    setMenu(false);
  }, []);
  const money = useCallback((c: number | null | undefined) => formatMoney(c ?? null, data?.settings.currency, data?.settings.locale), [data?.settings.currency, data?.settings.locale]);
  const ctx = useMemo(() => (data && plan ? { data, plan, today, route, sub, go, money } : null), [data, plan, today, route, sub, go, money]);

  if (!ctx) return <div className="empty" style={{ paddingTop: 80 }}><p>Opening your grimoire…</p></div>;

  const s = ctx.data.settings;
  const showSetup = !s.setupComplete && route !== 'setup' && route !== 'sync' && route !== 'backup' && route !== 'settings';
  const page = showSetup ? <SetupPage /> : renderRoute(route);
  const review = s.activeReviewId ? ctx.data.reviews.find((r) => r.id === s.activeReviewId) : undefined;

  return (
    <Ctx.Provider value={ctx}>
      <div className="app">
        <div>
          <header className="topbar">
            <a className="brand" href="#/treasury" aria-label={`${s.appName} home`}>
              <img className="brand-mark" src="icons/icon.svg" alt="" />
              <span>{s.appName}</span>
            </a>
            <div className="spacer" />
            {review && <Button small variant="ghost" onClick={() => go('review')}>☉ Review in progress</Button>}
            <SyncPill state={sync} onClick={() => go('sync')} />
            <button className="icon-btn" aria-label="Menu" onClick={() => setMenu(true)}>☰</button>
          </header>
          {isDemo() && (
            <div className="banner banner-demo" role="note">
              <strong>Demonstration data.</strong> Nothing here is real, and it is stored separately from your own data.
              <Button small onClick={() => { localStorage.setItem(DB_MODE_KEY, 'real'); location.reload(); }}>Switch to my data</Button>
            </div>
          )}
          {update && (
            <div className="banner banner-warn" role="status">
              A new version of {s.appName} is ready. Your data is kept.
              <Button small variant="primary" onClick={() => applyUpdate()}>Update now</Button>
            </div>
          )}
          {sync && sync.openConflicts > 0 && (
            <div className="banner banner-warn" role="alert">
              {sync.openConflicts} conflicting edit{sync.openConflicts > 1 ? 's' : ''} from another device need your decision.
              <Button small onClick={() => go('sync')}>Resolve</Button>
            </div>
          )}
        </div>
        <div className="layout">
          <nav className="bottomnav" aria-label="Modules">
            {MODULES.map((m) => (
              <a key={m.route} href={`#/${m.route}`} className={`navbtn ${route === m.route && !showSetup ? 'active' : ''}`} aria-current={route === m.route ? 'page' : undefined}>
                <span className="glyph" aria-hidden><m.Icon size={phone ? 24 : 22} /></span>
                <span>{phone ? m.short : m.route === 'quests' ? s.moduleNames.grimoire || 'Quests' : s.moduleNames[m.key]}</span>
              </a>
            ))}
          </nav>
          <main className="content" id="main">{page}</main>
        </div>
        {phone && !showSetup && (
          <button className="fab" aria-label="Quick actions" onClick={() => setQuick('menu')}>✦</button>
        )}
        <Modal open={quick === 'menu'} onClose={() => setQuick(null)} title="Quick actions">
          <div className="quick-grid">
            <Button onClick={() => setQuick('points')}><span className="g">✦</span>Add points</Button>
            <Button onClick={() => setQuick('project')}><span className="g"><SwordIcon size={18} /></span>Update project</Button>
            <Button onClick={() => setQuick('reward')}><span className="g"><PurseIcon size={18} /></span>Add reward</Button>
          </div>
        </Modal>
        <Modal open={quick === 'points'} onClose={() => setQuick(null)} title="Record routine points">
          <QuickPoints onDone={() => setQuick(null)} />
        </Modal>
        <Modal open={quick === 'project'} onClose={() => setQuick(null)} title="Update a project">
          <QuickProject onDone={() => setQuick(null)} />
        </Modal>
        {quick === 'reward' && <RewardEditor reward={null} onClose={() => setQuick(null)} />}
        <Modal open={menu} onClose={() => setMenu(false)} title="Menu">
          <div className="menu-list">
            <Button onClick={() => go('review')}>☉ Financial review</Button>
            <Button onClick={() => go('reports')}>⎙ Reports & exports</Button>
            <Button onClick={() => go('backup')}>⛨ Backup & recovery</Button>
            <Button onClick={() => go('sync')}>⇅ Devices & sync</Button>
            <Button onClick={() => go('settings')}>⚙ Settings</Button>
            <Button onClick={() => go('setup')}>✎ Setup wizard</Button>
          </div>
          <p className="muted small" style={{ marginTop: 14 }}>
            Your data is stored on this device{sync && sync.phase !== 'disabled' ? ' and synchronised to your private Supabase project' : ''}. No analytics, advertising or tracking.
          </p>
        </Modal>
        <CycleCelebration />
        <Toasts />
      </div>
    </Ctx.Provider>
  );
}

function renderRoute(route: Route) {
  switch (route) {
    case 'treasury': return <Treasury />;
    case 'oracle': return <Oracle />;
    case 'quests': return <Quests />;
    case 'bazaar': return <Bazaar />;
    case 'review': return <ReviewPage />;
    case 'settings': return <SettingsPage />;
    case 'sync': return <SyncPage />;
    case 'backup': return <BackupPage />;
    case 'reports': return <ReportsPage />;
    case 'setup': return <SetupPage />;
  }
}

function SyncPill({ state, onClick }: { state: ReturnType<typeof useSyncState>; onClick: () => void }) {
  if (!state || state.phase === 'disabled') return null;
  const dot = state.phase === 'syncing' ? 'busy' : state.phase === 'error' || state.openConflicts ? 'bad' : state.phase === 'offline' || state.pending ? 'warn' : 'ok';
  const text = state.phase === 'syncing' ? 'Syncing…'
    : state.phase === 'offline' ? `Offline${state.pending ? ` · ${state.pending} pending` : ''}`
      : state.phase === 'error' ? 'Sync error'
        : state.pending ? `${state.pending} pending`
          : state.lastSyncAt ? `Synced ${formatDistance(state.lastSyncAt)}` : 'Synced';
  return (
    <button className="sync-pill" onClick={onClick} aria-label={`Sync status: ${text}`}>
      <span className={`sync-dot ${dot}`} aria-hidden /> <span className="hide-phone">{text}</span>
    </button>
  );
}
