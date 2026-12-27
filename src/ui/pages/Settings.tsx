import { useEffect, useState } from 'react';
import { useApp } from '../context';
import { Button, Callout, Card, Field, Modal, NumberInput, Select, Tabs, TextInput, attempt, useConfirm } from '../components';
import { updateSettings, saveCategory, deleteCategory, saveSubcategory, deleteSubcategory, reorderSubcategories, newSubcategoryOrder } from '../../services/settings';
import { THEME_PRESETS, ELEMENT_MEANING, DEFAULT_EFFORT_SCALE, DEFAULT_WEEK_START, ELEMENTS, ELEMENT_TITLE } from '../../services/defaults';
import { contrast } from '../theme';
import { uid } from '../../db/repo';
import { DB_MODE_KEY, isDemo } from '../../db/db';
import type { ApplicationSettings, Category, EffortLevel, Element, Subcategory, ThemeSettings } from '../../domain/types';

type Tab = 'general' | 'appearance' | 'categories' | 'points' | 'schedule' | 'data';
const TABS: Tab[] = ['general', 'appearance', 'categories', 'points', 'schedule', 'data'];

export function SettingsPage() {
  const { data, sub, go } = useApp();
  const tab: Tab = TABS.includes(sub as Tab) ? (sub as Tab) : 'general';
  return (
    <div>
      <div className="page-head"><div><h1><span className="sym">⚙</span>Settings</h1><p>Everything here is stored with your data and syncs to your other devices.</p></div></div>
      <Tabs<Tab> value={tab} onChange={(t) => go('settings', t)} tabs={[
        { value: 'general', label: 'Names' }, { value: 'appearance', label: 'Appearance' }, { value: 'categories', label: 'Categories' },
        { value: 'points', label: 'Points' }, { value: 'schedule', label: 'Schedule' }, { value: 'data', label: 'Data' },
      ]} />
      {tab === 'general' && <General s={data.settings} />}
      {tab === 'appearance' && <Appearance s={data.settings} />}
      {tab === 'categories' && <Categories />}
      {tab === 'points' && <Points s={data.settings} />}
      {tab === 'schedule' && <Schedule s={data.settings} />}
      {tab === 'data' && <DataSettings s={data.settings} />}
    </div>
  );
}

function General({ s }: { s: ApplicationSettings }) {
  const [name, setName] = useState(s.appName);
  const [mods, setMods] = useState(s.moduleNames);
  const [currency, setCurrency] = useState(s.currency);
  const [locale, setLocale] = useState(s.locale);
  return (
    <Card title="Names & region">
      <div className="form-grid">
        <Field label="Application name"><TextInput value={name} onChange={setName} /></Field>
        <Field label="Currency" hint="ISO code, e.g. USD, CAD, GBP, EUR"><TextInput value={currency} onChange={(v) => setCurrency(v.toUpperCase().slice(0, 3))} /></Field>
        <Field label="Number & date format (locale)" hint="e.g. en-US, en-GB, en-CA"><TextInput value={locale} onChange={setLocale} /></Field>
        {/* The Destiny Map is part of the Oracle since Revision 1.2; its stored name is kept but no longer shown. */}
        {(['treasury', 'oracle', 'grimoire', 'bazaar'] as (keyof typeof mods)[]).map((k) => (
          <Field key={k} label={`Module: ${k === 'grimoire' ? 'Quests' : `${k[0].toUpperCase()}${k.slice(1)}`}`}><TextInput value={mods[k]} onChange={(v) => setMods({ ...mods, [k]: v })} /></Field>
        ))}
      </div>
      <Button variant="primary" onClick={() => attempt(async () => {
        try { new Intl.NumberFormat(locale, { style: 'currency', currency }).format(1); } catch { throw new Error('Unknown currency or locale.'); }
        await updateSettings({ appName: name, moduleNames: mods, currency, locale });
        document.title = name;
      }, 'Saved')}>Save</Button>
    </Card>
  );
}

function Appearance({ s }: { s: ApplicationSettings }) {
  const [t, setT] = useState<ThemeSettings>(s.theme);
  useEffect(() => setT(s.theme), [s.theme]);
  const set = (x: Partial<ThemeSettings>) => setT({ ...t, ...x, preset: 'custom' });
  const ratio = contrast(t.accent, t.surface);
  return (
    <div className="stack">
      <Card title="Presets">
        <div className="preset-grid">
          {Object.entries(THEME_PRESETS).map(([k, p]) => (
            <button key={k} className={`preset ${t.preset === k ? 'active' : ''}`} style={{ background: p.background, color: p.accent, borderColor: p.accent }} onClick={() => setT(structuredClone(p))}>
              <span style={{ background: p.surface }} className="swatch" />{k[0].toUpperCase() + k.slice(1)}<small>{p.mode}</small>
            </button>
          ))}
        </div>
      </Card>
      <Card title="Colours" subtitle="Text colours adjust automatically to stay readable.">
        <div className="form-grid">
          <Field label="Mode"><Select value={t.mode} onChange={(v) => {
            const base = v === 'light' ? THEME_PRESETS.parchment : THEME_PRESETS.midnight;
            setT({ ...t, mode: v, background: base.background, surface: base.surface, preset: 'custom' });
          }} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]} /></Field>
          <ColorField label="Background" value={t.background} onChange={(v) => set({ background: v })} />
          <ColorField label="Cards / surfaces" value={t.surface} onChange={(v) => set({ surface: v })} />
          <ColorField label="Accent (gold)" value={t.accent} onChange={(v) => set({ accent: v })} />
          {(Object.keys(t.elementColors) as (keyof ThemeSettings['elementColors'])[]).map((el) => (
            <ColorField key={el} label={`${el[0].toUpperCase()}${el.slice(1)} element`} value={t.elementColors[el]} onChange={(v) => set({ elementColors: { ...t.elementColors, [el]: v } })} />
          ))}
        </div>
        {ratio < 3 && <Callout tone="warn">The accent has low contrast against cards ({ratio.toFixed(1)}:1). Accent text will be lightened/darkened automatically.</Callout>}
        <div className="row"><Button variant="primary" onClick={() => attempt(() => updateSettings({ theme: t }), 'Theme saved')}>Apply theme</Button><Button onClick={() => setT(s.theme)}>Revert</Button></div>
      </Card>
    </div>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={label}>
      <div className="row"><input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} style={{ width: 48, height: 40, border: 'none', background: 'none' }} />
        <TextInput value={value} onChange={(v) => /^#[0-9a-f]{6}$/i.test(v) && onChange(v)} aria-label={`${label} hex`} style={{ width: 110 }} /></div>
    </Field>
  );
}

function Categories() {
  return (
    <div className="stack">
      <SubcategoryManager />
      <CustomCategories />
    </div>
  );
}

/** Bazaar element → subcategory management (Revision 1.1). */
function SubcategoryManager() {
  const { data } = useApp();
  const { ask, element } = useConfirm();
  const [editing, setEditing] = useState<Subcategory | null>(null);
  const [removing, setRemoving] = useState<Subcategory | null>(null);
  const used = (id: string) => data.rewards.filter((r) => r.subcategoryId === id).length;
  const move = async (el: Element, id: string, dir: -1 | 1) => {
    const ids = data.subcategories.filter((x) => x.element === el).sort((a, b) => a.order - b.order).map((x) => x.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await attempt(() => reorderSubcategories(ids));
  };
  return (
    <Card title="Bazaar subcategories" subtitle="Each reward has an element and, optionally, a subcategory. Removing a subcategory never removes rewards.">
      {ELEMENTS.map((el) => {
        const subs = data.subcategories.filter((x) => x.element === el).sort((a, b) => a.order - b.order);
        return (
          <section key={el} className={`sub-section el-${el}`}>
            <div className="row-between"><h4>{ELEMENT_TITLE[el]}</h4>
              <Button small onClick={async () => setEditing({ id: uid(), element: el, name: '', order: await newSubcategoryOrder(el) })}>Add</Button></div>
            <div className="list">{subs.map((x, i) => (
              <div key={x.id} className="list-item wrap">
                <div className="grow"><strong>{x.name}</strong><div className="muted tiny">{used(x.id)} reward{used(x.id) === 1 ? '' : 's'}</div></div>
                <button className="icon-btn" aria-label={`Move ${x.name} up`} disabled={i === 0} onClick={() => move(el, x.id, -1)}>↑</button>
                <button className="icon-btn" aria-label={`Move ${x.name} down`} disabled={i === subs.length - 1} onClick={() => move(el, x.id, 1)}>↓</button>
                <Button small onClick={() => setEditing(x)}>Edit</Button>
                <Button small variant="danger" onClick={async () => {
                  if (used(x.id)) setRemoving(x);
                  else if (await ask(`Remove ${x.name}?`, 'No rewards use it.', 'Remove', true)) attempt(() => deleteSubcategory(x.id), 'Removed');
                }}>Remove</Button>
              </div>
            ))}</div>
            {!subs.length && <p className="muted small">No subcategories.</p>}
          </section>
        );
      })}
      {editing && <SubcategoryEditor sub={editing} onClose={() => setEditing(null)} />}
      {removing && <RemoveSubcategory sub={removing} onClose={() => setRemoving(null)} />}
      {element}
    </Card>
  );
}

function SubcategoryEditor({ sub, onClose }: { sub: Subcategory; onClose: () => void }) {
  const { data } = useApp();
  const [x, setX] = useState(sub);
  const exists = data.subcategories.some((y) => y.id === sub.id);
  const moving = exists && x.element !== sub.element;
  return (
    <Modal open onClose={onClose} title={exists ? `Edit ${sub.name}` : 'New subcategory'} footer={<>
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" onClick={async () => { if (await attempt(() => saveSubcategory(x), 'Saved')) onClose(); }}>Save</Button>
    </>}>
      <div className="form-grid">
        <Field label="Name"><TextInput value={x.name} onChange={(v) => setX({ ...x, name: v })} /></Field>
        <Field label="Element"><Select value={x.element} onChange={(v) => setX({ ...x, element: v as Element })} options={ELEMENTS.map((e) => ({ value: e, label: ELEMENT_TITLE[e] }))} /></Field>
      </div>
      {moving && <Callout tone="info">Rewards in this subcategory move to the {ELEMENT_TITLE[x.element]} element with it.</Callout>}
    </Modal>
  );
}

function RemoveSubcategory({ sub, onClose }: { sub: Subcategory; onClose: () => void }) {
  const { data } = useApp();
  const others = data.subcategories.filter((x) => x.element === sub.element && x.id !== sub.id);
  const [target, setTarget] = useState('');
  const n = data.rewards.filter((r) => r.subcategoryId === sub.id).length;
  return (
    <Modal open onClose={onClose} title={`Remove ${sub.name}`} footer={<>
      <div className="spacer" /><Button onClick={onClose}>Cancel</Button>
      <Button variant="danger" onClick={async () => { if (await attempt(() => deleteSubcategory(sub.id, target || undefined), 'Subcategory removed')) onClose(); }}>Remove subcategory</Button>
    </>}>
      <p className="small">{n} reward{n === 1 ? '' : 's'} use{n === 1 ? 's' : ''} this subcategory. The rewards are kept.</p>
      <Field label="Move them to"><Select value={target} onChange={setTarget} options={[{ value: '', label: 'Unassigned' }, ...others.map((x) => ({ value: x.id, label: x.name }))]} /></Field>
    </Modal>
  );
}

function CustomCategories() {
  const { data } = useApp();
  const [edit, setEdit] = useState<Category | null>(null);
  const { ask, element } = useConfirm();
  const cats = [...data.categories].sort((a, b) => a.order - b.order);
  return (
    <Card title="Elements & custom categories" subtitle="Used for projects and rewards. The four elements can be renamed but not removed."
      actions={<Button small variant="primary" onClick={() => setEdit({ id: uid(), name: '', color: '#c9a24a', symbol: '✶', builtIn: false, order: cats.length + 1 })}>Add category</Button>}>
      <div className="list">{cats.map((c) => (
        <div key={c.id} className={`list-item ${c.element ? `el-${c.element}` : ''}`}>
          <span style={{ fontSize: '1.4rem', color: c.element ? `var(--el-${c.element}-text)` : c.color }}>{c.symbol}</span>
          <div className="grow"><strong>{c.name}</strong>{c.element && <div className="muted small">{ELEMENT_MEANING[c.element]}</div>}</div>
          <Button small onClick={() => setEdit(c)}>Edit</Button>
          {!c.builtIn && <Button small variant="danger" onClick={async () => { if (await ask('Delete category?', c.name, 'Delete', true)) attempt(() => deleteCategory(c.id), 'Deleted'); }}>Delete</Button>}
        </div>
      ))}</div>
      {edit && (
        <div className="card-inset" style={{ marginTop: 12 }}>
          <div className="form-grid">
            <Field label="Name"><TextInput value={edit.name} onChange={(v) => setEdit({ ...edit, name: v })} /></Field>
            <Field label="Symbol"><TextInput value={edit.symbol} onChange={(v) => setEdit({ ...edit, symbol: v.slice(0, 2) })} /></Field>
            {!edit.element && <ColorField label="Colour" value={edit.color || '#c9a24a'} onChange={(v) => setEdit({ ...edit, color: v })} />}
          </div>
          <div className="row"><Button variant="primary" onClick={async () => { if (await attempt(() => saveCategory(edit), 'Category saved')) setEdit(null); }}>Save</Button><Button onClick={() => setEdit(null)}>Cancel</Button></div>
        </div>
      )}
      {element}
    </Card>
  );
}

function CycleBonus({ s }: { s: ApplicationSettings }) {
  const [bonus, setBonus] = useState<number | undefined>(s.defaultCycleBonus ?? 100);
  return (
    <Card title="Default cycle bonus" subtitle="Points awarded when all ten achievements of a cycle are earned. Each new cycle copies this value; changing it never alters existing cycles.">
      <Field label="Bonus points"><NumberInput value={bonus} min={0} onChange={setBonus} ariaLabel="Default cycle bonus" /></Field>
      <Button variant="primary" onClick={() => attempt(() => updateSettings({ defaultCycleBonus: bonus ?? 0 }), 'Saved')}>Save</Button>
    </Card>
  );
}

function Points({ s }: { s: ApplicationSettings }) {
  const [rate, setRate] = useState<number | undefined>(s.pointsPerDollarMilli / 1000);
  const [scale, setScale] = useState<EffortLevel[]>(s.effortScale);
  const { ask, element } = useConfirm();
  return (
    <div className="stack">
      <Card title="Reward conversion rate" subtitle="Point cost = estimated price × rate, rounded up to a whole point.">
        <Field label="Points per $1"><input className="input" type="number" min={0.001} step={0.1} value={rate ?? ''} onChange={(e) => setRate(e.target.value === '' ? undefined : Number(e.target.value))} aria-label="Points per dollar" /></Field>
        <p className="muted small">Example: a $45.50 reward costs {rate ? Math.ceil(4550 * Math.round(rate * 1000) / 100000) : '—'} points.</p>
        <Button variant="primary" onClick={async () => {
          const milli = Math.round((rate ?? 0) * 1000);
          if (await ask('Change conversion rate?', 'New point costs apply to rewards not yet budgeted. Budgeted rewards keep their reserved points unless you revise them.', 'Change rate')) attempt(() => updateSettings({ pointsPerDollarMilli: milli }), 'Rate saved');
        }}>Save rate</Button>
      </Card>
      <CycleBonus s={s} />
      <Card title="Effort scale" subtitle="Used for suggested project points. Changing it never alters points already awarded.">
        {scale.map((e, i) => (
          <div key={e.key} className="row" style={{ marginBottom: 8 }}>
            <div style={{ flex: 1 }}><TextInput value={e.label} onChange={(v) => setScale(scale.map((x, j) => (j === i ? { ...x, label: v } : x)))} aria-label="Effort label" /></div>
            <div style={{ width: 110 }}><NumberInput value={e.points} min={0} onChange={(v) => setScale(scale.map((x, j) => (j === i ? { ...x, points: v ?? 0 } : x)))} ariaLabel="Points" /></div>
            <button className="icon-btn" aria-label="Remove level" onClick={() => setScale(scale.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        <div className="row">
          <Button small onClick={() => setScale([...scale, { key: uid(), label: 'New level', points: 50 }])}>Add level</Button>
          <Button small onClick={() => setScale(structuredClone(DEFAULT_EFFORT_SCALE))}>Restore defaults</Button>
          <div className="spacer" />
          <Button variant="primary" onClick={() => attempt(() => updateSettings({ effortScale: scale }), 'Effort scale saved')}>Save scale</Button>
        </div>
      </Card>
      {element}
    </div>
  );
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function Schedule({ s }: { s: ApplicationSettings }) {
  const { go } = useApp();
  const [start, setStart] = useState(String(s.weekStartsOn ?? DEFAULT_WEEK_START));
  return (
    <div className="stack">
      <Card title="Weekly view" subtitle="Which day each week starts on in the Destiny Map's Weekly View.">
        <Field label="Week starts on"><Select value={start} onChange={setStart} options={WEEKDAYS.map((d, i) => ({ value: String(i), label: d }))} /></Field>
        <Button variant="primary" onClick={() => attempt(() => updateSettings({ weekStartsOn: Number(start) }), 'Saved')}>Save</Button>
      </Card>
      <Card title="Income schedules" subtitle="Your biweekly salary, bonuses and other income are managed in the Oracle.">
        <Button onClick={() => go('oracle', 'income')}>Edit income schedules</Button>
      </Card>
    </div>
  );
}

function DataSettings({ s }: { s: ApplicationSettings }) {
  const { go } = useApp();
  const [keep, setKeep] = useState<number | undefined>(s.recoveryRetention);
  return (
    <div className="stack">
      <Card title="Automatic recovery snapshots" subtitle="Kept in this browser's storage. They help undo mistakes but do NOT protect against losing the device or clearing browser data.">
        <Field label="Number of snapshots to keep"><NumberInput value={keep} min={1} max={50} onChange={setKeep} /></Field>
        <Button variant="primary" onClick={() => attempt(() => updateSettings({ recoveryRetention: keep ?? 10 }), 'Saved')}>Save</Button>
      </Card>
      <Card title="Backups, exports & devices">
        <div className="row">
          <Button onClick={() => go('backup')}>Backup & restore</Button>
          <Button onClick={() => go('reports')}>Excel & PDF exports</Button>
          <Button onClick={() => go('sync')}>Devices & sync</Button>
          <Button onClick={() => go('setup')}>Re-run setup wizard</Button>
        </div>
      </Card>
      <Card title="Demonstration data" subtitle="Demo data lives in a separate local database and is never synced or mixed with your own.">
        {isDemo()
          ? <Button onClick={() => { localStorage.setItem(DB_MODE_KEY, 'real'); location.reload(); }}>Return to my data</Button>
          : <Button onClick={() => { localStorage.setItem(DB_MODE_KEY, 'demo'); location.hash = '#/setup'; location.reload(); }}>Explore demo data</Button>}
      </Card>
    </div>
  );
}
