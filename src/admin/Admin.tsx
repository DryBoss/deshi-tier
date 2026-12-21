// Admin dashboard — a separate bundle; the only place supabase-js is loaded.
import { createClient, type Session } from '@supabase/supabase-js';
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  ArrowDown, ArrowUp, BarChart3, Check, ClipboardList, ExternalLink, ImagePlus, Inbox, LayoutDashboard,
  Lightbulb, LoaderCircle, Lock, LogOut, Package, Plus, RotateCcw, Search, ShieldCheck, Trash2, Trophy,
  Upload, Users, X, ImageOff, Eye, Pencil, ListChecks, CircleAlert, CircleCheck, ChevronRight, ChevronLeft, Activity, Flag,
} from 'lucide-preact';
import { imgUrl } from '../data';
import { compressImage } from '../imageCompress';
import { Mono } from '../TierBoard';

const URL_ = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const sb = URL_ && KEY ? createClient(URL_, KEY) : null;
const SITE = import.meta.env.BASE_URL; // the public site lives one level up from /admin/

type DbPack = { id: string; n: string; sort: number; status: 'live' | 'pending'; src: 'official' | 'community'; by: string | null; created_at: string };
/** pack id → report count; null = migration 0006 not run yet */
type Reports = Record<string, number> | null;
type PackTab = 'official' | 'community' | 'reported';
type DbItem = { id: string; pack_id: string; n: string; img: string | null; sort: number };
type Sugg = { id: number; n: string; pack_id: string | null; note: string | null; status: string; created_at: string };
type Stats = {
  official: number; community: number; pending: number; groups: number; items: number;
  rankings: number; suggestions: number; top: { id: string; n: string; src: string; voters: number }[];
  /** from migration 0005: live lists without items, the address the DB sees for you, cleanup job state */
  empty?: number; ip?: string | null; cron?: boolean | null; group_cap?: number;
};
type View = 'overview' | 'review' | 'suggestions' | 'packs';
const VIEWS: View[] = ['overview', 'review', 'suggestions', 'packs'];

// ───────── helpers ─────────
const rnd = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => (b % 36).toString(36)).join('');
/** New item id. Ids are unique and at most 40 chars ([a-zA-Z0-9_-]), so long pack ids are shortened. */
const itemId = (pack: string, k = 0) => `${pack.slice(0, 24)}_${rnd(8)}${k.toString(36)}`;
const num = (v: number) => v.toLocaleString('en-US');
const plural = (v: number, w: string) => `${num(v)} ${w}${v === 1 ? '' : 's'}`;
/** Images we uploaded to storage (not full URLs or static /img paths), which we may delete. */
const isOwnFile = (img: string | null): img is string => !!img && !/^(https?:|\/|data:)/.test(img);
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 60) return `${Math.max(1, m)}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'pack';
const cleanLine = (l: string) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim();
/** Clean, trim to 60 chars and de-duplicate (case-insensitive, first spelling wins). */
function uniqueNames(lines: string[], skip: Set<string> = new Set()) {
  const seen = new Set(skip);
  const out: string[] = [];
  for (const raw of lines) {
    const n = cleanLine(raw).slice(0, 60);
    if (n && !seen.has(n.toLowerCase())) {
      seen.add(n.toLowerCase());
      out.push(n);
    }
  }
  return out;
}
async function must<T>(p: PromiseLike<{ data: T; error: any }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw error;
  return data;
}

/** Every pack except private groups, paged (PostgREST returns at most 1,000 rows per request). */
async function fetchPacks() {
  const all: DbPack[] = [];
  for (let from = 0; ; from += 1000) {
    const rows = (await must(
      sb!.from('packs').select('id,n,sort,status,src,by,created_at').neq('status', 'private').order('sort').order('id').range(from, from + 999),
    )) as DbPack[];
    all.push(...rows);
    if (rows.length < 1000) break;
  }
  return all;
}

/** Report counts for every reported list (one tiny row each); null if migration 0006 hasn't been run. */
async function fetchReports(): Promise<Reports> {
  const out: Record<string, number> = {};
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb!.from('pack_reports').select('pack_id,n').gt('n', 0).range(from, from + 999);
    if (error) {
      if (/pack_reports/.test(error.message)) return null;
      throw error;
    }
    for (const r of data as { pack_id: string; n: number }[]) out[r.pack_id] = r.n;
    if (data.length < 1000) break;
  }
  return out;
}

/** Delete packs (items and votes cascade) and then their uploaded images, so storage doesn't fill with orphans. */
async function deletePacks(ids: string[]) {
  const imgs = (await must(sb!.from('items').select('img').in('pack_id', ids).not('img', 'is', null))) as { img: string | null }[];
  await must(sb!.from('packs').delete().in('id', ids));
  const own = imgs.map((r) => r.img).filter(isOwnFile);
  if (own.length) {
    const { error } = await sb!.storage.from('item-images').remove(own);
    if (error) console.warn('Could not remove images', error);
  }
}
const errText = (e: unknown) => String((e as any)?.message || e);

// tiny toast system
type Toast = { id: number; text: string; kind: 'ok' | 'err' };
let pushToast: (t: Omit<Toast, 'id'>) => void = () => {};
const toast = {
  ok: (text: string) => pushToast({ text, kind: 'ok' }),
  err: (e: unknown) => pushToast({ text: errText(e), kind: 'err' }),
};
function Toasts() {
  const [list, setList] = useState<Toast[]>([]);
  pushToast = (t) => {
    const id = Date.now() + Math.random();
    setList((l) => [...l, { ...t, id }]);
    setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), t.kind === 'err' ? 6000 : 2500);
  };
  return (
    <div class="pointer-events-none fixed right-4 bottom-4 z-[200] flex flex-col items-end gap-2">
      {list.map((t) => (
        <div
          key={t.id}
          class={
            'toast pointer-events-auto flex max-w-sm animate-up items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-white shadow-xl ' +
            (t.kind === 'ok' ? 'bg-ink' : 'bg-red-700')
          }
        >
          {t.kind === 'ok' ? <CircleCheck class="size-4 shrink-0 text-sun" /> : <CircleAlert class="size-4 shrink-0" />} {t.text}
        </div>
      ))}
    </div>
  );
}

const Spin = ({ text = 'Loading…' }: { text?: string }) => (
  <div class="loading">
    <LoaderCircle class="size-5 animate-spin" /> {text}
  </div>
);

function Badge({ children, tone = 'muted' }: { children: ComponentChildren; tone?: 'muted' | 'green' | 'sun' | 'ink' | 'red' }) {
  const c = {
    muted: 'bg-paper-2 text-muted',
    green: 'bg-bdg/10 text-bdg',
    sun: 'bg-sun/30 text-ink',
    ink: 'bg-ink text-white',
    red: 'bg-bdr text-white',
  }[tone];
  return <span class={'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ' + c}>{children}</span>;
}

function Empty({ icon: I, title, text }: { icon: typeof Inbox; title: string; text?: string }) {
  return (
    <div class="card flex flex-col items-center gap-2 py-12 text-center">
      <span class="grid size-12 place-items-center rounded-2xl bg-paper-2 text-muted">
        <I class="size-6" />
      </span>
      <p class="font-display text-lg font-bold">{title}</p>
      {text && <p class="muted max-w-xs">{text}</p>}
    </div>
  );
}

// ───────── root ─────────
export function Admin() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [admin, setAdmin] = useState<boolean | null>(null);

  useEffect(() => {
    if (!sb) return;
    sb.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = sb.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  useEffect(() => {
    if (!sb || !session) return setAdmin(null);
    sb.rpc('is_admin').then(({ data }) => setAdmin(!!data));
  }, [session?.user.id]);

  if (!sb)
    return (
      <Center>
        <div class="card max-w-sm text-center">
          <CircleAlert class="mx-auto mb-2 size-8 text-bdr" />
          <p class="font-semibold">Supabase isn't configured</p>
          <p class="muted mt-1">Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your .env file, then restart.</p>
        </div>
      </Center>
    );
  if (session === undefined) return <Spin />;
  if (!session) return <Login />;
  if (admin === null) return <Spin text="Checking access…" />;
  if (!admin)
    return (
      <Center>
        <div class="card max-w-md text-center">
          <Lock class="mx-auto mb-2 size-8 text-muted" />
          <p class="font-semibold">This account isn't an admin</p>
          <p class="muted mt-1">Signed in as {session.user.email}. Run this in the Supabase SQL Editor, then reload:</p>
          <code class="mt-3 block rounded-lg bg-paper-2 p-2 text-xs break-all">insert into public.admins (user_id) values ('{session.user.id}');</code>
          <button class="btn mt-4" onClick={() => sb!.auth.signOut()}>
            <LogOut /> Log out
          </button>
        </div>
      </Center>
    );
  return (
    <>
      <Dashboard email={session.user.email || ''} />
      <Toasts />
    </>
  );
}

const Center = ({ children }: { children: ComponentChildren }) => <div class="grid min-h-screen place-items-center p-4">{children}</div>;

function Logo({ light }: { light?: boolean }) {
  return (
    <div class="flex items-center gap-3">
      <span class={'grid size-10 place-items-center rounded-xl ' + (light ? 'bg-white/10' : 'bg-bdg')}>
        <span class="size-5 rounded-full bg-bdr" />
      </span>
      <span>
        <span class={'block font-display text-lg leading-none font-extrabold ' + (light ? 'text-white' : '')}>Deshi Tier</span>
        <span class={'block text-xs ' + (light ? 'text-sun/90' : 'text-muted')}>Admin</span>
      </span>
    </div>
  );
}

function Login() {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const go = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setMsg('');
    const { error } = await sb!.auth.signInWithPassword({ email, password: pw });
    setBusy(false);
    if (error) setMsg(error.message);
  };
  return (
    <Center>
      <div class="w-full max-w-sm">
        <div class="mb-6 flex justify-center">
          <Logo />
        </div>
        <form class="login card form !p-6 shadow-lg" onSubmit={go}>
          <div>
            <h1 class="text-2xl font-extrabold">Welcome back</h1>
            <p class="muted">Sign in to manage tier lists.</p>
          </div>
          <label>
            Email
            <input type="email" required autoComplete="username" value={email} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
          </label>
          <label>
            Password
            <input type="password" required autoComplete="current-password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} />
          </label>
          {msg && <p class="err">{msg}</p>}
          <button class="btn lg primary full" disabled={busy}>
            {busy ? <LoaderCircle class="animate-spin" /> : <ShieldCheck />} Sign in
          </button>
        </form>
        <p class="mt-4 text-center">
          <a class="muted inline-flex items-center gap-1 no-underline hover:text-ink" href={SITE}>
            <ExternalLink class="size-3.5" /> Back to the site
          </a>
        </p>
      </div>
    </Center>
  );
}

// ───────── shell ─────────
function useHashView(): [View, (v: View) => void] {
  const read = () => (VIEWS.includes(location.hash.slice(1) as View) ? (location.hash.slice(1) as View) : 'overview');
  const [v, setV] = useState<View>(read);
  useEffect(() => {
    const f = () => setV(read());
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return [v, (n) => (location.hash = n)];
}

function Dashboard({ email }: { email: string }) {
  const [view, setView] = useHashView();
  const [stats, setStats] = useState<Stats | null>(null);
  const [statsErr, setStatsErr] = useState('');
  const [packs, setPacks] = useState<DbPack[] | null>(null);
  const [openPack, setOpenPack] = useState<string | null>(null);
  const [newPack, setNewPack] = useState(false);
  const [reports, setReports] = useState<Reports | undefined>(undefined);
  const [packTab, setPackTab] = useState<PackTab>('official');

  const loadStats = () =>
    sb!.rpc('admin_stats').then(({ data, error }) => {
      if (error) setStatsErr(/admin_stats/.test(error.message) ? 'Run supabase/migrations/0004_admin_stats.sql to see stats.' : error.message);
      else setStats(data as Stats);
    });
  const loadPacks = () => fetchPacks().then(setPacks).catch(toast.err);
  const loadReports = () => fetchReports().then(setReports).catch(toast.err);
  const refresh = () => {
    loadStats();
    loadPacks();
    loadReports();
  };
  useEffect(refresh, []);

  const pendingPacks = (packs || []).filter((p) => p.status === 'pending');
  // reported lists that still exist and are live
  const reported = (packs || []).filter((p) => p.status === 'live' && reports?.[p.id]).length;
  const NAV: { v: View; label: string; icon: typeof Inbox; count?: number }[] = [
    { v: 'overview', label: 'Overview', icon: LayoutDashboard },
    { v: 'review', label: 'Review queue', icon: ListChecks, count: pendingPacks.length },
    { v: 'suggestions', label: 'Suggestions', icon: Lightbulb, count: stats?.suggestions },
    { v: 'packs', label: 'Tier lists', icon: Package, count: reported },
  ];
  const goPack = (id: string | null, create = false) => {
    setOpenPack(id);
    setNewPack(create);
    setView('packs');
  };
  const goReported = () => {
    setPackTab('reported');
    goPack(null);
  };

  return (
    <div class="min-h-screen lg:pl-64">
      {/* sidebar (desktop) */}
      <aside class="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col bg-ink p-4 text-white lg:flex">
        <div class="px-2 py-2">
          <Logo light />
        </div>
        <nav class="mt-6 flex flex-col gap-1">
          {NAV.map(({ v, label, icon: I, count }) => (
            <button
              key={v}
              class={
                'nav-item flex items-center gap-3 rounded-xl border-0 px-3 py-2.5 text-left text-sm font-semibold transition ' +
                (view === v ? 'bg-white text-ink' : 'bg-transparent text-white/75 hover:bg-white/10 hover:text-white')
              }
              onClick={() => setView(v)}
            >
              <I class="size-[18px]" />
              <span class="flex-1">{label}</span>
              {!!count && <span class="rounded-full bg-bdr px-2 py-0.5 text-[11px] font-bold text-white">{count}</span>}
            </button>
          ))}
        </nav>
        <div class="mt-auto flex flex-col gap-1 border-t border-white/10 pt-4">
          <a class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-white/75 no-underline hover:bg-white/10 hover:text-white" href={SITE} target="_blank">
            <ExternalLink class="size-[18px]" /> View site
          </a>
          <button
            class="flex items-center gap-3 rounded-xl border-0 bg-transparent px-3 py-2.5 text-left text-sm font-semibold text-white/75 hover:bg-white/10 hover:text-white"
            onClick={() => sb!.auth.signOut()}
          >
            <LogOut class="size-[18px]" /> Log out
          </button>
          <p class="truncate px-3 pt-2 text-xs text-white/40">{email}</p>
        </div>
      </aside>

      {/* top bar (mobile) */}
      <header class="sticky top-0 z-30 bg-ink text-white lg:hidden">
        <div class="flex items-center justify-between px-4 py-3">
          <Logo light />
          <div class="flex gap-1">
            <a class="btn sm glass" href={SITE} target="_blank" aria-label="View site">
              <ExternalLink />
            </a>
            <button class="btn sm glass" onClick={() => sb!.auth.signOut()} aria-label="Log out">
              <LogOut />
            </button>
          </div>
        </div>
        <nav class="flex gap-1 overflow-x-auto px-3 pb-3">
          {NAV.map(({ v, label, icon: I, count }) => (
            <button
              key={v}
              class={'flex shrink-0 items-center gap-1.5 rounded-full border-0 px-3 py-1.5 text-sm font-semibold ' + (view === v ? 'bg-white text-ink' : 'bg-white/10 text-white/80')}
              onClick={() => setView(v)}
            >
              <I class="size-4" /> {label}
              {!!count && <span class="rounded-full bg-bdr px-1.5 text-[11px] text-white">{count}</span>}
            </button>
          ))}
        </nav>
      </header>

      <main class="mx-auto max-w-6xl p-4 sm:p-6 lg:p-8">
        {view === 'overview' && (
          <Overview stats={stats} statsErr={statsErr} pending={pendingPacks.length} reported={reports === null ? null : reported} go={setView} goPack={goPack} goReported={goReported} />
        )}
        {view === 'review' && <Review packs={packs} onChanged={refresh} />}
        {view === 'suggestions' && <Suggestions packs={packs || []} onChanged={loadStats} />}
        {view === 'packs' && (
          <Packs packs={packs} reports={reports} tab={packTab} setTab={setPackTab} reload={refresh} open={openPack} setOpen={setOpenPack} creating={newPack} setCreating={setNewPack} />
        )}
      </main>
    </div>
  );
}

function PageHead({ title, sub, children }: { title: string; sub?: string; children?: ComponentChildren }) {
  return (
    <div class="mb-6 flex flex-wrap items-end gap-3">
      <div class="flex-1">
        <h1 class="text-3xl font-extrabold">{title}</h1>
        {sub && <p class="muted mt-1">{sub}</p>}
      </div>
      {children}
    </div>
  );
}

// ───────── overview ─────────
function Overview(p: {
  stats: Stats | null;
  statsErr: string;
  pending: number;
  /** live lists with reports; null = migration 0006 not run */
  reported: number | null;
  go: (v: View) => void;
  goPack: (id: string | null, create?: boolean) => void;
  goReported: () => void;
}) {
  const { stats } = p;
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const cards = stats
    ? [
        { label: 'Live tier lists', value: stats.official + stats.community, sub: `${stats.official} official · ${stats.community} community`, icon: Package, tone: 'bg-bdg' },
        { label: 'Items', value: stats.items, sub: 'across live lists', icon: ClipboardList, tone: 'bg-[#7c3aed]' },
        { label: 'Rankings submitted', value: stats.rankings, sub: '“Compare” votes on live lists', icon: BarChart3, tone: 'bg-[#c2410c]' },
        {
          label: 'Active private groups',
          value: stats.groups,
          sub: stats.group_cap ? `of ${num(stats.group_cap)} max · deleted after 3 days` : 'auto-deleted after 3 days',
          icon: Lock,
          tone: 'bg-ink',
        },
      ]
    : [];
  return (
    <>
      <PageHead title={hello} sub="Here's what's happening on Deshi Tier.">
        <button class="btn primary" onClick={() => p.goPack(null, true)}>
          <Plus /> New tier list
        </button>
      </PageHead>

      {p.statsErr ? (
        <p class="err">{p.statsErr}</p>
      ) : !stats ? (
        <Spin />
      ) : (
        <>
          <div class="grid grid-cols-2 gap-3 xl:grid-cols-4">
            {cards.map(({ label, value, sub, icon: I, tone }) => (
              <div key={label} class="stat card flex flex-col gap-2 !p-3 sm:flex-row sm:items-start sm:gap-3 sm:!p-4">
                <span class={'grid size-11 shrink-0 place-items-center rounded-xl text-white ' + tone}>
                  <I class="size-5" />
                </span>
                <div>
                  <div class="text-sm font-semibold text-muted">{label}</div>
                  <div class="font-display text-3xl font-extrabold">{num(value)}</div>
                  <div class="hidden text-xs text-muted sm:block">{sub}</div>
                </div>
              </div>
            ))}
          </div>

          <div class="mt-6 grid gap-4 lg:grid-cols-5">
            <section class="card lg:col-span-2">
              <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
                <CircleAlert class="size-5 text-bdr" /> Needs your attention
              </h2>
              <div class="flex flex-col gap-2">
                {p.reported !== null && <Todo icon={Flag} label="Reported lists to check" count={p.reported} onClick={p.goReported} />}
                <Todo icon={ListChecks} label="Community lists to review" count={p.pending} onClick={() => p.go('review')} />
                <Todo icon={Lightbulb} label="Suggestions to check" count={stats.suggestions} onClick={() => p.go('suggestions')} />
                {!!stats.empty && <Todo icon={Package} label="Live lists with no items (visitors see an empty page)" count={stats.empty} onClick={() => p.go('packs')} />}
              </div>
              {!p.pending && !stats.suggestions && !stats.empty && !p.reported && (
                <p class="mt-3 flex items-center gap-2 text-sm font-semibold text-bdg">
                  <CircleCheck class="size-4" /> All caught up!
                </p>
              )}
            </section>
            <section class="card lg:col-span-3">
              <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
                <Trophy class="size-5 text-[#e0b520]" /> Most voted lists
              </h2>
              {!stats.top.length ? (
                <p class="muted py-6 text-center">No votes yet. They appear when people tap “Compare with Bangladesh”.</p>
              ) : (
                <ol class="flex flex-col gap-1">
                  {stats.top.map((t, i) => (
                    <li key={t.id}>
                      <button class="flex w-full items-center gap-3 rounded-xl border-0 bg-transparent p-2 text-left hover:bg-paper" onClick={() => p.goPack(t.id)}>
                        <span class="w-5 text-center font-display font-extrabold text-muted">{i + 1}</span>
                        <Mono name={t.n} class="size-9 text-xs" />
                        <span class="min-w-0 flex-1">
                          <span class="block truncate font-semibold">{t.n}</span>
                          <span class="mt-1 block h-1.5 overflow-hidden rounded-full bg-paper-2">
                            <span class="block h-full rounded-full bg-bdg" style={{ width: `${(t.voters / (stats.top[0].voters || 1)) * 100}%` }} />
                          </span>
                        </span>
                        <span class="text-sm font-bold">{num(t.voters)}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
          <Health stats={stats} reports={p.reported !== null} />
        </>
      )}
    </>
  );
}

const CRON_SQL = "select cron.schedule('purge-stale-groups', '0 * * * *', 'select public.purge_stale_groups()');";

/** Is the backend set up right? Rate limits need the client address; group cleanup needs pg_cron. */
function Health({ stats, reports }: { stats: Stats; reports: boolean }) {
  if (stats.cron === undefined)
    return (
      <section class="card mt-4 flex items-start gap-3 !border-[#e8b90f] !bg-sun/15">
        <CircleAlert class="mt-0.5 size-5 shrink-0 text-bdr" />
        <div>
          <p class="font-semibold">Run the latest database migration</p>
          <p class="muted mt-1">
            Run <code class="rounded bg-paper-2 px-1">supabase/migrations/0005_hardening.sql</code> in the Supabase SQL Editor. It turns on abuse protection and the new
            suggestion box, which this version of the site uses.
          </p>
        </div>
      </section>
    );
  const rows: { ok: boolean; label: string; text: string; code?: string }[] = [
    {
      ok: !!stats.ip,
      label: 'Abuse protection',
      text: stats.ip
        ? `On. Rate limits see your network as ${stats.ip}.`
        : "Off. The database can't see visitors' network addresses, so per-network limits don't apply (the site-wide caps still do).",
    },
    {
      ok: stats.cron === true,
      label: 'Hourly cleanup',
      text:
        stats.cron === true
          ? 'Scheduled. Expired group lists and old rate-limit rows are deleted every hour.'
          : "Not scheduled. Cleanup still happens now and then as people use the site, but the hourly job is more reliable. Enable pg_cron (Database → Extensions), then run:",
      code: stats.cron === true ? undefined : CRON_SQL,
    },
    {
      ok: reports,
      label: 'Reporting',
      text: reports
        ? 'On. Visitors can report lists; Tier lists → Reported shows them, most reported first.'
        : 'Off. Run supabase/migrations/0006_reports.sql in the SQL Editor so visitors can report lists and creators can delete their own.',
    },
  ];
  return (
    <section class="card mt-4">
      <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
        <Activity class="size-5 text-bdg" /> Health
      </h2>
      <ul class="flex flex-col gap-2">
        {rows.map((r) => (
          <li key={r.label} class="flex items-start gap-3 rounded-xl bg-paper/60 p-3 text-sm">
            {r.ok ? <CircleCheck class="mt-0.5 size-4 shrink-0 text-bdg" /> : <CircleAlert class="mt-0.5 size-4 shrink-0 text-[#c2410c]" />}
            <div class="min-w-0">
              <b>{r.label}:</b> {r.text}
              {r.code && <code class="mt-2 block rounded-lg bg-paper-2 p-2 text-xs break-all">{r.code}</code>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Todo({ icon: I, label, count, onClick }: { icon: typeof Inbox; label: string; count: number; onClick: () => void }) {
  return (
    <button class="flex items-center gap-3 rounded-xl border border-line bg-paper/60 p-3 text-left transition hover:bg-white" onClick={onClick}>
      <span class={'grid size-9 place-items-center rounded-lg ' + (count ? 'bg-bdr text-white' : 'bg-paper-2 text-muted')}>
        <I class="size-4" />
      </span>
      <span class="flex-1 text-sm font-semibold">{label}</span>
      <span class="font-display text-xl font-extrabold">{count}</span>
      <ChevronRight class="size-4 text-muted" />
    </button>
  );
}

// ───────── review queue ─────────
const REVIEW_PAGE = 20;

function Review({ packs, onChanged }: { packs: DbPack[] | null; onChanged: () => void }) {
  const pending = useMemo(() => (packs || []).filter((p) => p.status === 'pending').sort((a, b) => a.created_at.localeCompare(b.created_at)), [packs]);
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(pending.length / REVIEW_PAGE));
  const shown = pending.slice(page * REVIEW_PAGE, (page + 1) * REVIEW_PAGE);
  const [items, setItems] = useState<Record<string, DbItem[]>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const shownKey = shown.map((p) => p.id).join();

  useEffect(() => {
    if (page >= pages) setPage(pages - 1);
  }, [pages]);
  // items only for the lists on this page
  useEffect(() => {
    setPicked(new Set());
    if (!shown.length) return;
    must(sb!.from('items').select('*').in('pack_id', shown.map((p) => p.id)).order('sort'))
      .then((rows) => {
        const m: Record<string, DbItem[]> = {};
        for (const r of rows as DbItem[]) (m[r.pack_id] ||= []).push(r);
        setItems(m);
      })
      .catch(toast.err);
  }, [shownKey]);

  const run = async (ids: string[], what: 'publish' | 'reject') => {
    if (!ids.length) return;
    const one = ids.length === 1 ? `“${pending.find((p) => p.id === ids[0])?.n}”` : `${ids.length} lists`;
    if (what === 'reject' && !confirm(`Reject and delete ${one}?`)) return;
    setBusy(true);
    try {
      if (what === 'publish') await must(sb!.from('packs').update({ status: 'live' }).in('id', ids));
      else await deletePacks(ids);
      toast.ok(what === 'publish' ? `${one} ${ids.length === 1 ? 'is' : 'are'} now live` : `Rejected ${one}`);
      setPicked(new Set());
      onChanged();
    } catch (e) {
      toast.err(e);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  const allPicked = shown.length > 0 && shown.every((p) => picked.has(p.id));

  return (
    <>
      <PageHead title="Review queue" sub="Community lists waiting for approval. Fix typos before publishing if you like." />
      {!packs ? (
        <Spin />
      ) : !pending.length ? (
        <Empty icon={CircleCheck} title="Nothing to review" text="New community lists will show up here." />
      ) : (
        <>
          <div class="card sticky top-[112px] z-20 mb-3 flex flex-wrap items-center gap-2 !py-2.5 lg:top-2">
            <label class="flex items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                class="size-4 accent-bdg"
                checked={allPicked}
                onChange={() => setPicked(allPicked ? new Set() : new Set(shown.map((p) => p.id)))}
              />
              {picked.size ? `${picked.size} selected` : 'Select all on this page'}
            </label>
            <span class="flex-1" />
            {picked.size > 0 && (
              <>
                <button class="btn sm bd" disabled={busy} onClick={() => run([...picked], 'publish')}>
                  <Check /> Publish {picked.size}
                </button>
                <button class="btn sm danger" disabled={busy} onClick={() => run([...picked], 'reject')}>
                  <X /> Reject {picked.size}
                </button>
              </>
            )}
            {pages > 1 && (
              <span class="flex items-center gap-1 text-sm text-muted">
                <button class="x !size-8" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}>
                  <ChevronLeft class="size-4" />
                </button>
                {page + 1} / {pages}
                <button class="x !size-8" aria-label="Next page" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>
                  <ChevronRight class="size-4" />
                </button>
              </span>
            )}
          </div>
          <div class="flex flex-col gap-3">
            {shown.map((p) => (
              <div key={p.id} class={'review-card card ' + (picked.has(p.id) ? '!border-bdg ring-2 ring-bdg/20' : '')}>
                <div class="flex flex-wrap items-start gap-3">
                  <input type="checkbox" class="mt-1 size-4 accent-bdg" aria-label={`Select ${p.n}`} checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
                  <Mono name={p.n} class="size-12 text-base" />
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <h3 class="text-lg font-bold">{p.n}</h3>
                      <Badge tone="sun">Pending</Badge>
                    </div>
                    <p class="muted">
                      {p.by ? `by ${p.by} · ` : ''}submitted {ago(p.created_at)} · {plural((items[p.id] || []).length, 'item')}
                    </p>
                  </div>
                  <div class="flex flex-wrap gap-2">
                    <button class="btn sm" onClick={() => setEditing(editing === p.id ? null : p.id)}>
                      <Pencil /> {editing === p.id ? 'Close editor' : 'Edit'}
                    </button>
                    <button class="btn sm bd" disabled={busy} onClick={() => run([p.id], 'publish')}>
                      <Check /> Publish
                    </button>
                    <button class="btn sm danger" disabled={busy} onClick={() => run([p.id], 'reject')}>
                      <X /> Reject
                    </button>
                  </div>
                </div>
                {editing !== p.id ? (
                  <div class="mt-3 flex flex-wrap gap-1.5">
                    {(items[p.id] || []).map((i) => (
                      <span key={i.id} class="rounded-lg bg-paper px-2.5 py-1 text-sm">
                        {i.n}
                      </span>
                    ))}
                  </div>
                ) : (
                  <div class="mt-4 border-t border-line pt-4">
                    <PackEditor key={p.id} pack={p} embedded onChanged={onChanged} onDeleted={onChanged} />
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}

// ───────── suggestions ─────────
function Suggestions({ packs, onChanged }: { packs: DbPack[]; onChanged: () => void }) {
  const [status, setStatus] = useState<'pending' | 'approved' | 'rejected'>('pending');
  const [rows, setRows] = useState<Sugg[] | null>(null);
  const live = packs.filter((p) => p.status === 'live');
  useEffect(() => {
    setRows(null);
    must(sb!.from('community_suggestions').select('*').eq('status', status).order('created_at', { ascending: false }).limit(200))
      .then((r) => setRows(r as Sugg[]))
      .catch(toast.err);
  }, [status]);

  const [picked, setPicked] = useState<Set<number>>(new Set());
  useEffect(() => setPicked(new Set()), [status]);
  const setSt = async (s: Sugg, st: string, msg: string) => {
    try {
      await must(sb!.from('community_suggestions').update({ status: st }).eq('id', s.id));
      setRows((r) => (r || []).filter((x) => x.id !== s.id));
      toast.ok(msg);
      onChanged();
    } catch (e) {
      toast.err(e);
    }
  };
  /** Bulk: reject waiting suggestions, or delete rejected ones for good. */
  const bulk = async () => {
    const ids = [...picked];
    const del = status === 'rejected';
    if (!ids.length || !confirm(`${del ? 'Delete' : 'Reject'} ${plural(ids.length, 'suggestion')}?`)) return;
    try {
      const q = sb!.from('community_suggestions');
      await must(del ? q.delete().in('id', ids) : q.update({ status: 'rejected' }).in('id', ids));
      setRows((r) => (r || []).filter((x) => !picked.has(x.id)));
      setPicked(new Set());
      toast.ok(`${del ? 'Deleted' : 'Rejected'} ${plural(ids.length, 'suggestion')}`);
      onChanged();
    } catch (e) {
      toast.err(e);
    }
  };
  const allPicked = !!rows?.length && rows.every((r) => picked.has(r.id));
  const toggle = (id: number) =>
    setPicked((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  const addAsItem = async (s: Sugg, pack: string, n: string) => {
    try {
      await must(sb!.from('items').insert({ id: itemId(pack), pack_id: pack, n, sort: await nextSort(pack) }));
      await setSt(s, 'approved', `Added “${n}” to ${packs.find((p) => p.id === pack)?.n || pack}`);
    } catch (e) {
      toast.err(e);
    }
  };

  return (
    <>
      <PageHead title="Suggestions" sub="Items and list ideas sent by visitors." />
      <div class="seg mb-4 max-w-md">
        {(['pending', 'approved', 'rejected'] as const).map((s) => (
          <button key={s} class={s === status ? 'on' : ''} onClick={() => setStatus(s)}>
            {s[0].toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>
      {!rows ? (
        <Spin />
      ) : !rows.length ? (
        <Empty icon={Inbox} title={status === 'pending' ? 'No new suggestions' : `Nothing ${status}`} />
      ) : (
        <>
          {status !== 'approved' && (
            <div class="card mb-3 flex flex-wrap items-center gap-2 !py-2.5">
              <label class="flex items-center gap-2 text-sm font-semibold">
                <input type="checkbox" class="size-4 accent-bdg" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.id)))} />
                {picked.size ? `${picked.size} selected` : `Select all ${rows.length}`}
              </label>
              <span class="flex-1" />
              {picked.size > 0 && (
                <button class="btn sm danger" onClick={bulk}>
                  {status === 'rejected' ? <Trash2 /> : <X />} {status === 'rejected' ? 'Delete' : 'Reject'} {picked.size}
                </button>
              )}
            </div>
          )}
          <div class="grid gap-3 md:grid-cols-2">
            {rows.map((s) => (
              <SuggCard
                key={s.id}
                s={s}
                packs={live}
                picked={status !== 'approved' ? picked.has(s.id) : undefined}
                onPick={() => toggle(s.id)}
                onAdd={addAsItem}
                onStatus={(st, msg) => setSt(s, st, msg)}
              />
            ))}
          </div>
        </>
      )}
    </>
  );
}

function SuggCard(p: {
  s: Sugg;
  packs: DbPack[];
  picked?: boolean;
  onPick: () => void;
  onAdd: (s: Sugg, p: string, n: string) => void;
  onStatus: (st: string, msg: string) => void;
}) {
  const { s, packs, onAdd, onStatus } = p;
  const [pack, setPack] = useState(packs.find((x) => x.id === s.pack_id)?.id || packs[0]?.id || '');
  const [n, setN] = useState(s.n);
  return (
    <div class={'sugg card flex flex-col gap-3 ' + (p.picked ? '!border-bdg ring-2 ring-bdg/20' : '')}>
      <div class="flex items-start gap-3">
        {p.picked !== undefined && <input type="checkbox" class="mt-1 size-4 accent-bdg" aria-label={`Select ${s.n}`} checked={p.picked} onChange={p.onPick} />}
        <Mono name={n || s.n} class="size-10 text-sm" />
        <div class="min-w-0 flex-1">
          <input class="field !py-1.5 font-semibold" value={n} onInput={(e) => setN((e.target as HTMLInputElement).value)} />
          <p class="mt-1 text-xs text-muted">
            {s.pack_id ? `for ${packs.find((p) => p.id === s.pack_id)?.n || s.pack_id}` : 'Idea for a new list'} · {ago(s.created_at)}
          </p>
        </div>
      </div>
      {s.note && <p class="rounded-lg bg-paper px-3 py-2 text-sm italic">“{s.note}”</p>}
      {s.status === 'pending' ? (
        <div class="flex flex-wrap gap-2">
          {packs.length > 0 && (
            <div class="flex min-w-0 flex-1 gap-2">
              <select class="field min-w-0 flex-1 !py-1.5 text-sm" value={pack} onChange={(e) => setPack((e.target as HTMLSelectElement).value)}>
                {packs.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.n}
                  </option>
                ))}
              </select>
              <button class="btn sm bd shrink-0" disabled={!pack || !n.trim()} onClick={() => onAdd(s, pack, n.trim())}>
                <Plus /> Add
              </button>
            </div>
          )}
          <button class="btn sm" onClick={() => onStatus('approved', 'Marked as done')} title="Approve without adding">
            <Check /> Done
          </button>
          <button class="btn sm danger" onClick={() => onStatus('rejected', 'Rejected')}>
            <X /> Reject
          </button>
        </div>
      ) : (
        <button class="btn sm self-start" onClick={() => onStatus('pending', 'Moved back to pending')}>
          <RotateCcw /> Back to pending
        </button>
      )}
    </div>
  );
}

async function nextSort(pack: string) {
  const d = await must(sb!.from('items').select('sort').eq('pack_id', pack).order('sort', { ascending: false }).limit(1));
  return ((d as any[])[0]?.sort ?? -1) + 1;
}

// ───────── tier lists ─────────
function Packs(p: {
  packs: DbPack[] | null;
  reports: Reports | undefined;
  tab: PackTab;
  setTab: (t: PackTab) => void;
  reload: () => void;
  open: string | null;
  setOpen: (id: string | null) => void;
  creating: boolean;
  setCreating: (b: boolean) => void;
}) {
  const { tab: src, setTab: setSrc } = p;
  const [q, setQ] = useState('');
  const all = p.packs || [];
  const live = all.filter((x) => x.status === 'live');
  const rep = (id: string) => p.reports?.[id] || 0;
  // official lists in their set order; community lists newest first, as on the site; reported: most reports first
  const ofSrc = src === 'reported' ? live.filter((x) => rep(x.id) > 0) : live.filter((x) => x.src === src);
  if (src === 'community') ofSrc.sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (src === 'reported') ofSrc.sort((a, b) => rep(b.id) - rep(a.id) || a.n.localeCompare(b.n));
  const reportedCount = live.filter((x) => rep(x.id) > 0).length;
  const shown = ofSrc.filter((x) => !q || x.n.toLowerCase().includes(q.toLowerCase()) || x.id.includes(q.toLowerCase()));
  const cur = all.find((x) => x.id === p.open);

  useEffect(() => {
    if (cur && cur.status === 'live' && src !== 'reported' && cur.src !== src) setSrc(cur.src);
  }, [p.open]);
  useEffect(() => {
    if (!p.open && !p.creating && shown[0] && window.innerWidth >= 1024) p.setOpen(shown[0].id);
  }, [p.packs, src]);

  /** Move an official list up or down; the whole new order is saved in one call. */
  const reorder = async (i: number, dir: -1 | 1) => {
    const ids = shown.map((x) => x.id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try {
      await must(sb!.rpc('admin_order_packs', { p_ids: ids }));
      p.reload();
    } catch (e) {
      toast.err(e);
    }
  };

  return (
    <>
      <PageHead title="Tier lists" sub="Create lists, add items and images, and arrange the order they appear in.">
        <button class="btn primary" onClick={() => (p.setCreating(true), p.setOpen(null))}>
          <Plus /> New tier list
        </button>
      </PageHead>
      <div class="grid items-start gap-4 lg:grid-cols-[320px_1fr]">
        <section class={'card !p-3 ' + (p.open || p.creating ? 'hidden lg:block' : '')}>
          <div class="seg mb-2">
            <button class={src === 'official' ? 'on' : ''} onClick={() => setSrc('official')}>
              Official
            </button>
            <button class={src === 'community' ? 'on' : ''} onClick={() => setSrc('community')}>
              <Users /> Community
            </button>
            {p.reports !== null && (
              <button class={src === 'reported' ? 'on' : ''} onClick={() => setSrc('reported')} title="Lists visitors reported, most reports first">
                <Flag /> {reportedCount || ''}
              </button>
            )}
          </div>
          <div class="relative mb-2">
            <Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" />
            <input class="field !py-2 !pl-9 text-sm" placeholder="Search lists…" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
          </div>
          {!p.packs ? (
            <Spin />
          ) : !shown.length ? (
            <p class="muted py-8 text-center">{q ? 'No matches.' : src === 'official' ? 'No official lists yet — create one!' : src === 'reported' ? 'No reported lists.' : 'No published community lists yet.'}</p>
          ) : (
            <ul class="pack-list flex max-h-[65vh] flex-col gap-1 overflow-y-auto">
              {shown.map((x, i) => (
                <li key={x.id}>
                  <div
                    class={'group flex cursor-pointer items-center gap-2.5 rounded-xl p-2 transition ' + (x.id === p.open ? 'bg-ink text-white' : 'hover:bg-paper')}
                    onClick={() => (p.setOpen(x.id), p.setCreating(false))}
                  >
                    <Mono name={x.n} class="size-9 text-xs" />
                    <span class="min-w-0 flex-1">
                      <span class="block truncate text-sm font-semibold">{x.n}</span>
                      <span class={'block truncate text-xs ' + (x.id === p.open ? 'text-white/60' : 'text-muted')}>
                        {x.by ? `by ${x.by}` : x.id}
                      </span>
                    </span>
                    {rep(x.id) > 0 && (
                      <span class="report-count flex shrink-0 items-center gap-1 rounded-full bg-bdr px-2 py-0.5 text-[11px] font-bold text-white" title={plural(rep(x.id), 'report')}>
                        <Flag class="size-3" /> {num(rep(x.id))}
                      </span>
                    )}
                    {!q && src === 'official' && (
                      <span class="flex opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
                        <button class={'x !size-7 ' + (x.id === p.open ? '!text-white/70' : '')} title="Move up" onClick={(e) => (e.stopPropagation(), reorder(i, -1))}>
                          <ArrowUp class="size-3.5" />
                        </button>
                        <button class={'x !size-7 ' + (x.id === p.open ? '!text-white/70' : '')} title="Move down" onClick={(e) => (e.stopPropagation(), reorder(i, 1))}>
                          <ArrowDown class="size-3.5" />
                        </button>
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section class={p.open || p.creating ? '' : 'hidden lg:block'}>
          {(p.open || p.creating) && (
            <button class="btn sm mb-3 lg:hidden" onClick={() => (p.setOpen(null), p.setCreating(false))}>
              ← All lists
            </button>
          )}
          {p.creating ? (
            <NewPack
              existing={all.map((x) => x.id)}
              count={Math.max(-1, ...live.filter((x) => x.src === 'official').map((x) => x.sort)) + 1}
              onCreated={(id) => {
                p.setCreating(false);
                p.setOpen(id);
                p.reload();
              }}
              onCancel={() => p.setCreating(false)}
            />
          ) : cur ? (
            <div class="card !p-5">
              <PackEditor key={cur.id} pack={cur} reports={rep(cur.id)} onChanged={p.reload} onDeleted={() => (p.setOpen(null), p.reload())} />
            </div>
          ) : (
            <Empty icon={Package} title="Pick a tier list" text="Choose a list on the left to edit it, or create a new one." />
          )}
        </section>
      </div>
    </>
  );
}

function NewPack({ existing, count, onCreated, onCancel }: { existing: string[]; count: number; onCreated: (id: string) => void; onCancel: () => void }) {
  const [n, setN] = useState('');
  const [id, setId] = useState('');
  const [touched, setTouched] = useState(false);
  const [items, setItems] = useState('');
  const [busy, setBusy] = useState(false);
  let auto = slug(n);
  for (let k = 2; existing.includes(auto); k++) auto = `${slug(n).slice(0, 29)}-${k}`;
  const finalId = touched ? id : auto;
  const lines = items.split('\n').map(cleanLine).filter(Boolean);
  const taken = existing.includes(finalId);
  const valid = n.trim().length >= 2 && /^[a-z0-9_-]{1,32}$/.test(finalId) && !taken;

  const create = async (e: Event) => {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    try {
      await must(sb!.from('packs').insert({ id: finalId, n: n.trim(), sort: count }));
      const uniq = uniqueNames(lines);
      if (uniq.length) await must(sb!.from('items').insert(uniq.map((x, k) => ({ id: itemId(finalId, k), pack_id: finalId, n: x, sort: k }))));
      toast.ok(`Created “${n.trim()}”${uniq.length ? ` with ${uniq.length} items` : ''}`);
      onCreated(finalId);
    } catch (err) {
      toast.err(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="new-pack card form !p-5" onSubmit={create}>
      <div class="flex items-center gap-3">
        {n.trim() ? (
          <Mono name={n.trim()} class="size-12 text-base" />
        ) : (
          <span class="grid size-12 place-items-center rounded-xl bg-paper-2 text-muted">
            <Plus />
          </span>
        )}
        <div>
          <h2 class="text-xl font-bold">New tier list</h2>
          <p class="muted">It goes live as soon as you create it — add items now so visitors never see an empty list.</p>
        </div>
      </div>
      <label>
        Name
        <input autoFocus required maxLength={60} placeholder="e.g. Best Kacchi in Dhaka" value={n} onInput={(e) => setN((e.target as HTMLInputElement).value)} />
      </label>
      <label>
        Link id <small>— used in the URL: /#/p/{finalId || '…'}</small>
        <input value={finalId} maxLength={32} onInput={(e) => (setTouched(true), setId((e.target as HTMLInputElement).value.toLowerCase()))} />
        {taken && <small class="!text-bdr">That id is already used.</small>}
      </label>
      <label>
        Items <small>— one per line (optional, you can add more later)</small>
        <textarea rows={7} placeholder={'Sultan\'s Dine\nKacchi Bhai\nStar Kabab'} value={items} onInput={(e) => setItems((e.target as HTMLTextAreaElement).value)} />
        {lines.length > 0 && <small>{lines.length} items</small>}
      </label>
      <div class="flex gap-2">
        <button class="btn lg primary flex-1" disabled={!valid || busy}>
          {busy ? <LoaderCircle class="animate-spin" /> : <Check />} Create tier list
        </button>
        <button type="button" class="btn lg" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function PackEditor({ pack, embedded, reports = 0, onChanged, onDeleted }: { pack: DbPack; embedded?: boolean; reports?: number; onChanged: () => void; onDeleted: () => void }) {
  const [n, setN] = useState(pack.n);
  const [items, setItems] = useState<DbItem[] | null>(null);
  const [votes, setVotes] = useState<Record<string, number>>({});
  const [add, setAdd] = useState('');
  const [bulk, setBulk] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      setItems((await must(sb!.from('items').select('*').eq('pack_id', pack.id).order('sort').order('id'))) as DbItem[]);
      const c = (await must(sb!.rpc('get_pack_counts', { p_pack: pack.id }))) as any[];
      setVotes(Object.fromEntries((c || []).map((r) => [r.item_id, r.s + r.a + r.b + r.c + r.d])));
    } catch (e) {
      toast.err(e);
    }
  };
  useEffect(() => void load(), []);

  const saveName = async () => {
    if (!n.trim() || n.trim() === pack.n) return setN(pack.n);
    try {
      await must(sb!.from('packs').update({ n: n.trim() }).eq('id', pack.id));
      toast.ok('Name saved');
      onChanged();
    } catch (e) {
      toast.err(e);
    }
  };
  const del = async () => {
    const total = Object.values(votes).reduce((a, b) => a + b, 0);
    if (!confirm(`Delete “${pack.n}”, its ${plural(items?.length || 0, 'item')}${total ? ` and ${plural(total, 'vote')}` : ''}? This can't be undone.`)) return;
    try {
      await deletePacks([pack.id]);
      toast.ok('Tier list deleted');
      onDeleted();
    } catch (e) {
      toast.err(e);
    }
  };
  /** Checked and it's fine: set the report count back to zero. */
  const clearReports = async () => {
    try {
      await must(sb!.from('pack_reports').delete().eq('pack_id', pack.id));
      toast.ok('Reports cleared');
      onChanged();
    } catch (e) {
      toast.err(e);
    }
  };
  const addItems = async (names: string[]) => {
    const fresh = uniqueNames(names, new Set((items || []).map((i) => i.n.toLowerCase())));
    if (!fresh.length) {
      toast.err('Nothing new to add');
      return false;
    }
    setBusy(true);
    try {
      const start = await nextSort(pack.id);
      await must(sb!.from('items').insert(fresh.map((x, k) => ({ id: itemId(pack.id, k), pack_id: pack.id, n: x, sort: start + k }))));
      toast.ok(fresh.length === 1 ? `Added “${fresh[0]}”` : `Added ${fresh.length} items`);
      load();
      onChanged();
      return true;
    } catch (e) {
      toast.err(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const reorder = async (i: number, dir: -1 | 1) => {
    if (!items) return;
    const arr = items.slice();
    const j = i + dir;
    if (j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    setItems(arr);
    try {
      await must(sb!.rpc('admin_order_items', { p_pack: pack.id, p_ids: arr.map((it) => it.id) }));
      load();
    } catch (e) {
      toast.err(e);
    }
  };

  const rankings = Math.max(0, ...Object.values(votes));
  const withImg = (items || []).filter((i) => i.img).length;
  const bulkCount = bulkText.split('\n').filter((l) => cleanLine(l)).length;

  return (
    <div class="pack-editor">
      {!embedded && (
        <div class="mb-5 flex flex-wrap items-start gap-4">
          <Mono name={n || pack.n} class="size-16 rounded-2xl text-xl" />
          <div class="min-w-0 flex-1">
            <input
              class="pack-name w-full min-w-0 rounded-lg border border-transparent bg-transparent px-1 font-display text-2xl font-extrabold outline-none hover:border-line focus:border-bdg focus:bg-white"
              value={n}
              title="Click to rename"
              onInput={(e) => setN((e.target as HTMLInputElement).value)}
              onBlur={saveName}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
            <div class="mt-1 flex flex-wrap items-center gap-1.5 px-1">
              <Badge tone={pack.status === 'live' ? 'green' : 'sun'}>{pack.status === 'live' ? 'Live' : 'Pending'}</Badge>
              <Badge tone={pack.src === 'official' ? 'ink' : 'muted'}>{pack.src === 'official' ? 'Official' : 'Community'}</Badge>
              {reports > 0 && (
                <Badge tone="red">
                  <Flag class="size-3" /> {plural(reports, 'report')}
                </Badge>
              )}
              {pack.by && <span class="text-xs text-muted">by {pack.by}</span>}
              <span class="text-xs text-muted">· /#/p/{pack.id}</span>
            </div>
          </div>
          <div class="flex gap-2">
            {pack.status === 'live' && (
              <a class="btn sm" href={`${SITE}#/p/${encodeURIComponent(pack.id)}`} target="_blank">
                <Eye /> View
              </a>
            )}
            {reports > 0 && (
              <button class="btn sm" onClick={clearReports} title="You checked it and it's fine: set the report count back to zero">
                <Check /> Clear reports
              </button>
            )}
            <button class="btn sm danger" onClick={del}>
              <Trash2 /> Delete
            </button>
          </div>
        </div>
      )}

      <div class="mb-4 grid grid-cols-3 gap-2">
        {(
          [
            ['Items', items ? String(items.length) : '–'],
            ['With image', items ? `${withImg}/${items.length}` : '–'],
            ['Rankings', num(rankings)],
          ] as const
        ).map(([l, v]) => (
          <div key={l} class="rounded-xl bg-paper px-3 py-2">
            <div class="text-[11px] font-bold tracking-wide text-muted uppercase">{l}</div>
            <div class="font-display text-xl font-extrabold">{v}</div>
          </div>
        ))}
      </div>

      <div class="mb-3 flex flex-wrap items-center gap-2">
        <h3 class="flex-1 text-lg font-bold">Items</h3>
        <button class="btn sm" onClick={() => setBulk(!bulk)}>
          <ClipboardList /> {bulk ? 'Add one at a time' : 'Paste many'}
        </button>
      </div>
      {bulk ? (
        <div class="form mb-3">
          <textarea class="bulk field" rows={6} placeholder={'One item per line\nTiger Biscuit\nPotato Crackers'} value={bulkText} onInput={(e) => setBulkText((e.target as HTMLTextAreaElement).value)} />
          <button
            class="btn primary self-start"
            disabled={busy || !bulkCount}
            onClick={async () => {
              if (await addItems(bulkText.split('\n'))) {
                setBulkText('');
                setBulk(false);
              }
            }}
          >
            <Plus /> Add {bulkCount || ''} item{bulkCount === 1 ? '' : 's'}
          </button>
        </div>
      ) : (
        <form
          class="mb-3 flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (add.trim() && (await addItems([add]))) setAdd('');
          }}
        >
          <input class="add-item field" placeholder="Add an item and press Enter" value={add} maxLength={60} onInput={(e) => setAdd((e.target as HTMLInputElement).value)} />
          <button class="btn primary" disabled={busy || !add.trim()}>
            <Plus /> Add
          </button>
        </form>
      )}

      {!items ? (
        <Spin />
      ) : !items.length ? (
        <p class="muted rounded-xl bg-paper py-8 text-center">
          No items yet — add some above.{pack.status === 'live' && ' This list is live, so visitors currently see an empty page.'}
        </p>
      ) : (
        <ul class="item-list flex flex-col gap-1.5">
          {items.map((it, i) => (
            <ItemRow key={it.id} it={it} votes={votes[it.id] || 0} first={i === 0} last={i === items.length - 1} onUp={() => reorder(i, -1)} onDown={() => reorder(i, 1)} onChanged={load} />
          ))}
        </ul>
      )}
      <p class="muted mt-3 text-xs">Click a picture to upload or replace it — it's cropped and resized to a 160×160 WebP (usually 4–12 KB) in your browser before uploading. Click a name to rename it.</p>
    </div>
  );
}

function ItemRow(p: { it: DbItem; votes: number; first: boolean; last: boolean; onUp: () => void; onDown: () => void; onChanged: () => void }) {
  const { it, votes } = p;
  const [n, setN] = useState(it.n);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const save = async () => {
    if (!n.trim() || n.trim() === it.n) return setN(it.n);
    try {
      await must(sb!.from('items').update({ n: n.trim() }).eq('id', it.id));
      toast.ok('Saved');
      p.onChanged();
    } catch (e) {
      toast.err(e);
    }
  };
  const upload = async (ev: Event) => {
    const input = ev.target as HTMLInputElement;
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    setBusy(true);
    try {
      const c = await compressImage(f, 160, 0.8, 12);
      if (c.tooBig && !confirm(`The image is ${(c.size / 1024).toFixed(1)} KB even after compression (most are under 12 KB). Upload anyway?`)) return;
      const path = `${it.id}-${Date.now().toString(36)}.${c.type === 'image/webp' ? 'webp' : 'jpg'}`;
      await must(sb!.storage.from('item-images').upload(path, c.blob, { contentType: c.type, cacheControl: '31536000', upsert: false }));
      await must(sb!.from('items').update({ img: path }).eq('id', it.id));
      if (isOwnFile(it.img)) await sb!.storage.from('item-images').remove([it.img]);
      toast.ok(`Image uploaded (${(c.size / 1024).toFixed(1)} KB)`);
      p.onChanged();
    } catch (e) {
      toast.err(e);
    } finally {
      setBusy(false);
    }
  };
  const clearImg = async () => {
    try {
      await must(sb!.from('items').update({ img: null }).eq('id', it.id));
      if (isOwnFile(it.img)) await sb!.storage.from('item-images').remove([it.img]);
      toast.ok('Image removed');
      p.onChanged();
    } catch (e) {
      toast.err(e);
    }
  };
  const del = async () => {
    if (!confirm(`Delete “${it.n}”${votes ? ` and its ${plural(votes, 'vote')}` : ''}?`)) return;
    try {
      await must(sb!.from('items').delete().eq('id', it.id));
      if (isOwnFile(it.img)) await sb!.storage.from('item-images').remove([it.img]);
      toast.ok('Item deleted');
      p.onChanged();
    } catch (e) {
      toast.err(e);
    }
  };

  return (
    <li class="item-row group flex items-center gap-2 rounded-xl border border-line bg-white/70 p-1.5 pr-2 transition hover:bg-white">
      <button class="pic relative shrink-0 rounded-xl border-0 bg-transparent p-0" title={it.img ? 'Replace image' : 'Upload image'} onClick={() => file.current?.click()} disabled={busy}>
        {it.img ? <img class="size-12 rounded-xl object-cover" src={imgUrl(it.img)} alt="" /> : <Mono name={n || it.n} class="size-12 text-sm" />}
        <span class={'absolute inset-0 grid place-items-center rounded-xl bg-ink/55 text-white transition ' + (busy ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}>
          {busy ? <LoaderCircle class="size-5 animate-spin" /> : it.img ? <Upload class="size-5" /> : <ImagePlus class="size-5" />}
        </span>
      </button>
      <input ref={file} type="file" accept="image/*" hidden onChange={upload} />
      <input
        class="item-name min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1.5 font-semibold outline-none hover:border-line focus:border-bdg focus:bg-white"
        value={n}
        maxLength={60}
        onInput={(e) => setN((e.target as HTMLInputElement).value)}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <span class="hidden w-20 text-right text-xs text-muted sm:block">{votes ? plural(votes, 'vote') : 'no votes'}</span>
      <span class="flex">
        {it.img && (
          <button class="x !size-8" title="Remove image" onClick={clearImg}>
            <ImageOff class="size-4" />
          </button>
        )}
        <button class="x !size-8 disabled:opacity-30" title="Move up" disabled={p.first} onClick={p.onUp}>
          <ArrowUp class="size-4" />
        </button>
        <button class="x !size-8 disabled:opacity-30" title="Move down" disabled={p.last} onClick={p.onDown}>
          <ArrowDown class="size-4" />
        </button>
        <button class="x !size-8 hover:!text-bdr" title="Delete item" onClick={del}>
          <Trash2 class="size-4" />
        </button>
      </span>
    </li>
  );
}
