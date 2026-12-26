import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { APP_TITLE, BD, emptyBoard, GROUP, isCustom, shuffle, timeLeft, TIERS, ZONES, type Board, type Item, type Pack, type Zone } from './core';
import { deleteCommunityPack, groupAction, hasBackend, loadGroup, loadItems, loadPacks, primeItems } from './data';
import { forgetGroup, forgetPub, getGroupToken, getPubToken, loadState, pushRecent, reconcile, saveGroup, saveMine, saveState } from './store';
import { KEY_ZONE, TierBoard } from './TierBoard';
import { AddModal, CompareModal, ExportModal, ReportModal, SuggestModal } from './Modals';
import { Menu, pickRandom } from './Menu';
import { CommunityView } from './CommunityView';
import { Create } from './Create';
import { localPack } from './local';
import {
  ArrowLeft, ChartBar, Check, Dices, Flag, ImageDown, Inbox, Lightbulb, LoaderCircle, Pencil, Plus, RotateCcw,
  Clock, Globe, Lock, LockOpen, SearchX, Share2, ShieldCheck, Shuffle, Trash2, Undo2, Users, X,
} from 'lucide-preact';

// Hash routes work on any static host and are shareable:
//   #/               → menu
//   #/p/<id>         → my tier list for a pack
//   #/p/<id>/bd      → Bangladesh's ranking (vote percentages)
//   #/l/<code>       → a user-made list that lives entirely in the link (no database)
//   #/g/<id>[/bd]    → a private group list (secret id) and the group's ranking
//   #/create[/code]  → create (or edit/remix) a list
type Route = { view: 'menu' } | { view: 'pack'; pid: string; bd: boolean } | { view: 'group'; gid: string; bd: boolean } | { view: 'local'; code: string } | { view: 'create'; code?: string };
function parse(h: string): Route {
  let m = h.match(/^#\/p\/([^/]+)(\/bd)?/);
  if (m) return { view: 'pack', pid: decodeURIComponent(m[1]), bd: !!m[2] };
  if ((m = h.match(/^#\/g\/([a-z0-9]+)(\/bd)?/))) return { view: 'group', gid: m[1], bd: !!m[2] };
  if ((m = h.match(/^#\/l\/([\w-]+)/))) return { view: 'local', code: m[1] };
  if ((m = h.match(/^#\/create(?:\/([\w-]+))?/))) return { view: 'create', code: m[1] };
  return { view: 'menu' };
}
function useRoute() {
  const [h, setH] = useState(location.hash);
  useEffect(() => {
    const f = () => {
      setH(location.hash);
      scrollTo(0, 0);
    };
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return useMemo(() => parse(h), [h]);
}
const go = (pid: string) => (location.hash = `/p/${encodeURIComponent(pid)}`);

export function App() {
  const [packs, setPacks] = useState<Pack[] | null>(null);
  const [err, setErr] = useState('');
  const [suggest, setSuggest] = useState(false);
  const [report, setReport] = useState(false);
  const route = useRoute();

  useEffect(() => {
    loadPacks()
      .then(setPacks)
      .catch(() => setErr('Could not load the lists. Check your connection and refresh.'));
  }, []);

  const local = useMemo(() => {
    if (route.view !== 'local') return null;
    const lp = localPack(route.code);
    if (lp) primeItems(lp.pack.id, lp.items); // no network for link-only lists
    return lp;
  }, [route]);
  const localCode = route.view === 'local' && local ? route.code : null;
  useEffect(() => {
    if (localCode) saveMine(localCode); // keep lists shared with you reachable from the menu
  }, [localCode]);
  // private group: fetched by its secret id (one RPC), never part of the public pack list
  const [group, setGroup] = useState<{ id: string; pack: Pack | null } | null>(null);
  const gid = route.view === 'group' ? route.gid : null;
  const [gReload, setGReload] = useState(0);
  useEffect(() => {
    if (!gid) return;
    let dead = false;
    if (group?.id !== gid) setGroup(null);
    loadGroup(gid)
      .then((g) => {
        if (dead) return;
        setGroup({ id: gid, pack: g?.pack ?? null });
        if (g) saveGroup({ id: gid, n: g.pack.n, exp: g.pack.expires });
        else forgetGroup(gid); // expired or deleted
      })
      .catch(() => !dead && setGroup({ id: gid, pack: null }));
    return () => {
      dead = true;
    };
  }, [gid, gReload]);

  const pid = route.view === 'pack' ? route.pid : null;
  const pack =
    route.view === 'local' ? local?.pack : route.view === 'group' ? (group?.id === gid ? group?.pack ?? undefined : undefined) : pid ? packs?.find((p) => p.id === pid) : undefined;

  useEffect(() => {
    document.title = pack ? `${pack.n} — ${APP_TITLE}` : `${APP_TITLE} — Rank anything, the deshi way`;
    if (pack && !pack.local && !pack.group) pushRecent(pack.id);
    setReport(false);
  }, [pack?.id]);

  const random = () => {
    const p = packs && pickRandom(packs, pack?.id);
    if (p) go(p.id);
  };
  const canRandom = !!packs?.some((x) => x.id !== pack?.id);

  const notFound = (
    <main class="mx-auto max-w-3xl px-4 pt-8">
      <div class="card flex flex-col items-center gap-3 py-10 text-center">
        <SearchX class="size-10 text-muted" />
        <p class="font-display text-xl font-bold">This tier list doesn't exist</p>
        <p class="muted">The link may be broken, or the list was removed — private group lists expire after 3 days.</p>
        <a class="btn primary" href="#/">
          <ArrowLeft /> All lists
        </a>
      </div>
    </main>
  );

  let body;
  if (route.view === 'create') body = <Create key={route.code || 'new'} from={route.code} />;
  else if (route.view === 'local') body = local ? null : notFound;
  else if (route.view === 'group') body = group?.id !== gid ? <Spinner /> : group.pack ? null : notFound;
  else if (err) body = <main class="mx-auto max-w-3xl px-4 pt-6"><div class="err">{err}</div></main>;
  else if (!packs) body = <Spinner />;
  else if (route.view === 'menu') body = <Menu packs={packs} onRandom={random} />;
  else if (!pack) body = notFound;

  if (!body && pack) {
    const bd = (route.view === 'pack' || route.view === 'group') && route.bd;
    const base = pack.group ? `#/g/${pack.id}` : `#/p/${encodeURIComponent(pack.id)}`;
    const who = pack.group ? GROUP : BD;
    body = (
      <>
        <div class="sticky top-16 z-20 border-b border-line bg-paper/85 backdrop-blur-md">
          <div class="mx-auto flex max-w-3xl items-center gap-2 px-3 py-2 sm:px-4">
            <a class="btn sm !px-2" href="#/" aria-label="All lists">
              <ArrowLeft />
            </a>
            <div class="min-w-0 flex-1">
              <div class="truncate font-display text-lg leading-tight font-bold">{pack.n}</div>
              {pack.by && <div class="truncate text-xs text-muted">by {pack.by}</div>}
            </div>
            {hasBackend && !pack.local && !pack.group && (
              <button class="btn sm !px-2" onClick={() => setReport(true)} title="Report this list" aria-label="Report this list">
                <Flag />
              </button>
            )}
            <button class="btn sm bd" onClick={random} title="Random next list" disabled={!canRandom}>
              <Dices /> Next
            </button>
          </div>
        </div>
        {pack.group && <GroupBar pack={pack} onChanged={() => setGReload((x) => x + 1)} />}
        {!pack.group && !pack.local && pack.src === 'community' && getPubToken(pack.id) && (
          <OwnerBar pack={pack} onDeleted={() => setPacks((ps) => ps && ps.filter((x) => x.id !== pack.id))} />
        )}
        {!pack.local && (
          <div class="mx-auto max-w-3xl px-3 pt-3 sm:px-4">
            <div class="seg">
              <a class={!bd ? 'on' : ''} href={base}>
                <Pencil /> My List
              </a>
              <a class={bd ? 'on' : ''} href={base + '/bd'}>
                {pack.group ? <Users /> : <ChartBar />} {who.Poss} Ranking
              </a>
            </div>
          </div>
        )}
        {bd ? (
          <CommunityView key={pack.id + (pack.closed ? 'c' : '')} pack={pack} who={who} base={base} />
        ) : (
          <PackView key={pack.id} pack={pack} code={route.view === 'local' ? route.code : undefined} onNext={canRandom ? random : undefined} onSuggest={() => setSuggest(true)} />
        )}
      </>
    );
  }

  return (
    <>
      <header class="sticky top-0 z-30 h-16 bg-bdg text-white shadow-md">
        <div class="mx-auto flex h-full max-w-5xl items-center gap-3 px-4">
          <a class="flex items-center gap-3 no-underline" href="#/">
            <span class="grid size-10 place-items-center rounded-xl bg-white/10 ring-1 ring-white/15">
              <span class="size-5 rounded-full bg-bdr shadow-[0_0_0_3px_rgba(244,42,65,.25)]" />
            </span>
            <span>
              <span class="block font-display text-xl leading-none font-extrabold tracking-tight">Deshi Tier</span>
              <span class="block text-xs text-sun/90">Rank anything, the deshi way</span>
            </span>
          </a>
          <div class="ml-auto flex gap-2">
            <a class="btn sm glass" href="#/create" aria-label="Create a tier list">
              <Plus /> <span class="hidden sm:inline">Create</span>
            </a>
            <button class="btn sm glass" onClick={() => setSuggest(true)} title="Suggest an item or list" aria-label="Suggest an item or list">
              <Lightbulb /> <span class="hidden sm:inline">Suggest</span>
            </button>
          </div>
        </div>
      </header>
      {body}
      <footer class="mx-auto mt-10 max-w-3xl px-4 text-center text-xs text-muted">
        <p class="flex items-center justify-center gap-1.5">
          <ShieldCheck class="size-3.5" /> No login · your rankings are saved only on this device
        </p>
        <p class="mt-2">
          <a class="underline" href={`${import.meta.env.BASE_URL}credits.html`}>
            Image credits
          </a>
        </p>
      </footer>
      {suggest && <SuggestModal packs={packs || []} current={pid} onClose={() => setSuggest(false)} />}
      {report && pack && <ReportModal pack={pack} onClose={() => setReport(false)} />}
    </>
  );
}

/** Banner on private group lists; the creator also gets close/reopen/delete controls. */
function GroupBar({ pack, onChanged }: { pack: Pack; onChanged: () => void }) {
  const token = getGroupToken(pack.id);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 60000);
    return () => clearInterval(t);
  }, []);
  const act = async (a: 'close' | 'open' | 'delete') => {
    if (a === 'delete' && !confirm(`Delete “${pack.n}” for everyone? All of the group's votes will be lost.`)) return;
    setBusy(true);
    try {
      await groupAction(pack.id, token!, a);
      if (a === 'delete') {
        forgetGroup(pack.id);
        location.hash = '/';
      } else onChanged();
    } catch {
      alert('That did not work — please try again.');
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${location.origin}${location.pathname}#/g/${pack.id}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore */
    }
  };
  return (
    <div class="mx-auto max-w-3xl px-3 pt-3 sm:px-4">
      <div class="group-bar flex flex-wrap items-center gap-2 rounded-2xl bg-ink px-3 py-2.5 text-sm text-white">
        <span class="min-w-0 basis-full sm:basis-0 sm:flex-1">
          <b class="inline-flex items-center gap-1.5">
            <Lock class="size-4 shrink-0 text-sun" /> Private group list
          </b>
          <span class="text-white/70"> · only people with the link can see it{pack.closed ? ' · voting is closed' : ''}</span>
          {pack.expires && (
            <span class="mt-0.5 flex items-center gap-1 text-xs text-sun">
              <Clock class="size-3.5" /> Deleted in {timeLeft(pack.expires)} — export the image to keep it
            </span>
          )}
        </span>
        <button class="btn sm glass" onClick={copy}>
          {copied ? <Check /> : <Share2 />} {copied ? 'Copied' : 'Copy link'}
        </button>
        {token && (
          <>
            <button class="btn sm glass" disabled={busy} onClick={() => act(pack.closed ? 'open' : 'close')}>
              {pack.closed ? <LockOpen /> : <Lock />} {pack.closed ? 'Reopen voting' : 'Close voting'}
            </button>
            <button class="btn sm glass" disabled={busy} onClick={() => act('delete')}>
              <Trash2 /> Delete
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** On a community list this browser published: the creator can delete it for everyone. */
function OwnerBar({ pack, onDeleted }: { pack: Pack; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const del = async () => {
    if (!confirm(`Delete “${pack.n}” for everyone? It leaves the Community and all its votes are lost. Your own copy under “Your lists” stays.`)) return;
    setBusy(true);
    try {
      await deleteCommunityPack(pack.id, getPubToken(pack.id)!);
      forgetPub(pack.id);
      onDeleted();
      location.hash = '/';
    } catch {
      alert('That did not work — please try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="mx-auto max-w-3xl px-3 pt-3 sm:px-4">
      <div class="owner-bar flex flex-wrap items-center gap-2 rounded-2xl bg-bdg px-3 py-2.5 text-sm text-white">
        <span class="min-w-0 flex-1">
          <b class="inline-flex items-center gap-1.5">
            <Globe class="size-4 shrink-0 text-sun" /> You published this list
          </b>
          <span class="text-white/75"> · only this browser can delete it</span>
        </span>
        <button class="btn sm glass" disabled={busy} onClick={del}>
          <Trash2 /> Delete
        </button>
      </div>
    </div>
  );
}

export const Spinner = ({ text = 'Loading…' }: { text?: string }) => (
  <div class="loading">
    <LoaderCircle class="size-5 animate-spin" /> {text}
  </div>
);

type ModalKind = 'export' | 'compare' | 'add' | null;

function PackView({ pack, code, onNext, onSuggest }: { pack: Pack; code?: string; onNext?: () => void; onSuggest: () => void }) {
  const pid = pack.id;
  const [base, setBase] = useState<Item[]>([]);
  const [custom, setCustom] = useState<Item[]>([]);
  const [board, setBoard] = useState<Board>(emptyBoard());
  const [ready, setReady] = useState(false);
  const [err, setErr] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalKind>(null);
  const [badge, setBadge] = useState<string | undefined>();
  const [copied, setCopied] = useState(false);
  const [said, setSaid] = useState(''); // screen-reader announcement
  const refocus = useRef<string | null>(null);
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    loadItems(pid)
      .then((items) => {
        const s = loadState(pid);
        const c = s?.c || [];
        setBase(items);
        setCustom(c);
        setBoard(reconcile(s?.b, [...items, ...c]));
        setReady(true);
      })
      .catch(() => setErr('This list failed to load. Please try again.'));
  }, []);

  // auto-save
  useEffect(() => {
    if (ready) saveState(pid, { b: board, c: custom });
  }, [board, custom, ready]);

  const all = useMemo(() => [...base, ...custom], [base, custom]);
  const byId = useMemo(() => new Map(all.map((i) => [i.id, i])), [all]);
  const ranked = TIERS.reduce((a, t) => a + board[t.k].length, 0);

  /** Move an item; `kb` = done from the keyboard, so focus follows the item to its new place. */
  const move = (id: string, zone: Zone, index?: number, kb = false) => {
    setBoard((b) => {
      const nb = { ...b } as Board;
      let from: Zone | null = null,
        fromIdx = -1;
      for (const z of ZONES) {
        const i = b[z].indexOf(id);
        if (i >= 0) {
          from = z;
          fromIdx = i;
          nb[z] = b[z].filter((x) => x !== id);
        }
      }
      const list = nb[zone].slice();
      let at = index ?? list.length;
      if (from === zone && index != null && fromIdx < index) at--;
      list.splice(Math.max(0, Math.min(at, list.length)), 0, id);
      nb[zone] = list;
      return nb;
    });
    setSel(null);
    setBadge(undefined);
    const it = byId.get(id);
    if (it) setSaid(`${it.n} moved to ${zone === 'pool' ? 'unranked' : zone + ' tier'}`);
    if (kb) refocus.current = id;
  };
  // layout effect: focus lands on the moved item in the same frame (no moment with focus lost)
  useLayoutEffect(() => {
    if (!refocus.current) return;
    root.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(refocus.current)}"]`)?.focus();
    refocus.current = null;
  }, [board]);

  // Keyboard, for an item picked by tap/click: S A B C D (or 1–5) ranks it, U/0 unranks it, Esc lets go.
  // (A focused item handles these keys itself in TierBoard and marks the event as handled.)
  useEffect(() => {
    if (!sel || modal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest?.('input, textarea, select')) return;
      const k = e.key.toLowerCase();
      if (KEY_ZONE[k]) move(sel, KEY_ZONE[k], undefined, true);
      else if (k === 'escape') {
        refocus.current = sel;
        setSel(null);
        setBoard((b) => ({ ...b })); // re-run the refocus effect
      } else if ((k === 'delete' || k === 'backspace') && isCustom(sel)) removeCustom(sel);
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [sel, modal, byId]);

  const reset = () => {
    if (!confirm('Move all items back to unranked?')) return;
    setBoard(reconcile(null, all));
    setSel(null);
    setBadge(undefined);
  };
  const shareLink = async () => {
    const url = location.href;
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: pack.n, text: `Rank “${pack.n}” — what's in your S tier?`, url });
      else {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      /* cancelled */
    }
  };
  const shufflePool = () => setBoard((b) => ({ ...b, pool: shuffle(b.pool) }));
  const addCustom = (it: Item) => {
    setCustom((c) => [...c, it]);
    setBoard((b) => ({ ...b, pool: [it.id, ...b.pool] }));
  };
  const removeCustom = (id: string) => {
    setCustom((c) => c.filter((i) => i.id !== id));
    setBoard((b) => {
      const nb = { ...b } as Board;
      for (const z of ZONES) nb[z] = b[z].filter((x) => x !== id);
      return nb;
    });
    setSel(null);
  };

  if (err) return <main class="mx-auto max-w-3xl px-4 pt-6"><div class="err">{err}</div></main>;
  if (!ready) return <Spinner />;
  if (!all.length)
    return (
      <main class="mx-auto max-w-3xl px-4 pt-6">
        <div class="card flex flex-col items-center gap-3 py-10 text-center">
          <Inbox class="size-10 text-muted" />
          <p class="font-display text-xl font-bold">This list has no items yet</p>
          <p class="muted max-w-sm">Check back soon — or tell us what belongs in it.</p>
          <div class="flex flex-wrap justify-center gap-2">
            <button class="btn bd" onClick={onSuggest}>
              <Lightbulb /> Suggest an item
            </button>
            <a class="btn" href="#/">
              <ArrowLeft /> All lists
            </a>
          </div>
        </div>
      </main>
    );

  const selItem = sel ? byId.get(sel) : null;
  const done = !board.pool.length && ranked > 0;
  const total = ranked + board.pool.length;
  /** Move-bar button: a keyboard press (click with detail 0) keeps focus on the item. */
  const barMove = (zone: Zone) => (e: MouseEvent) => selItem && move(selItem.id, zone, undefined, e.detail === 0);

  return (
    <main class="mx-auto max-w-3xl px-3 pt-3 sm:px-4" ref={root}>
      <div class="mb-3 flex items-center gap-3 px-1">
        <p class="flex-1 text-sm text-muted">
          <span class="hidden sm:inline">Drag items into tiers — or click an item, then a tier (or press S–D).</span>
          <span class="sm:hidden">Tap an item, then a tier — or long-press to drag.</span>
        </p>
        <span class="shrink-0 text-xs font-semibold text-muted">
          {ranked}/{total} ranked
        </span>
      </div>
      <div class="mb-3 h-1.5 overflow-hidden rounded-full bg-paper-2" role="progressbar" aria-label="Ranked" aria-valuemin={0} aria-valuemax={total} aria-valuenow={ranked}>
        <div class="h-full rounded-full bg-bdg transition-all" style={{ width: `${total ? (ranked / total) * 100 : 0}%` }} />
      </div>

      <TierBoard board={board} byId={byId} selected={sel} onSelect={setSel} onMove={move} />
      <div class="sr-only" aria-live="polite">
        {said}
      </div>

      {done && onNext && (
        <button class="btn lg sun full mt-4 animate-pop" onClick={onNext}>
          <Dices /> Next tier list
        </button>
      )}
      <div class="actions mt-4 grid gap-2 sm:grid-cols-2">
        <button class="btn lg primary" onClick={() => setModal('export')} disabled={!ranked}>
          <ImageDown /> Export image
        </button>
        {!pack.local ? (
          <button class="btn lg bd" onClick={() => setModal('compare')} disabled={!ranked}>
            <Users /> Compare with {pack.group ? 'the group' : 'Bangladesh'}
          </button>
        ) : (
          <a class="btn lg" href={'#/create/' + code}>
            <Pencil /> Edit / remix
          </a>
        )}
      </div>
      <div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <button class="btn" onClick={shareLink}>
          {copied ? <Check /> : <Share2 />} {copied ? 'Copied!' : 'Share'}
        </button>
        <button class="btn" onClick={() => setModal('add')}>
          <Plus /> Add item
        </button>
        <button class="btn" onClick={shufflePool} disabled={board.pool.length < 2}>
          <Shuffle /> Shuffle
        </button>
        <button class="btn" onClick={reset} disabled={!ranked}>
          <RotateCcw /> Reset
        </button>
      </div>

      {selItem && (
        <div
          class="fixed inset-x-2 bottom-[calc(8px+env(safe-area-inset-bottom))] z-50 mx-auto max-w-lg animate-up rounded-2xl bg-ink p-3 text-white shadow-2xl"
          role="toolbar"
          aria-label={`Move ${selItem.n} to a tier`}
        >
          <div class="mb-2 flex items-center gap-2 px-1 text-sm">
            <b class="truncate">{selItem.n}</b>
            <span class="shrink-0 text-white/60">→ pick a tier</span>
          </div>
          <div class="mb-btns flex gap-1.5">
            {TIERS.map((t) => (
              <button
                key={t.k}
                class="h-12 flex-1 rounded-xl border-0 font-display text-xl font-extrabold text-ink transition active:scale-95"
                style={{ background: t.c }}
                onClick={barMove(t.k)}
                aria-label={`${t.k} tier`}
              >
                {t.k}
              </button>
            ))}
            <button class="grid h-12 w-11 place-items-center rounded-xl border-0 bg-white/10 text-white" title="Back to unranked" aria-label="Back to unranked" onClick={barMove('pool')}>
              <Undo2 class="size-5" />
            </button>
            {isCustom(selItem.id) && (
              <button class="grid h-12 w-11 place-items-center rounded-xl border-0 bg-white/10 text-white" title="Delete" aria-label="Delete this item" onClick={() => removeCustom(selItem.id)}>
                <Trash2 class="size-5" />
              </button>
            )}
            <button class="grid h-12 w-11 place-items-center rounded-xl border-0 bg-white/10 text-white" title="Cancel" aria-label="Cancel" onClick={() => setSel(null)}>
              <X class="size-5" />
            </button>
          </div>
        </div>
      )}

      {modal === 'export' && <ExportModal pack={pack} board={board} byId={byId} badge={badge} onClose={() => setModal(null)} />}
      {modal === 'compare' && (
        <CompareModal
          pack={pack}
          who={pack.group ? GROUP : BD}
          board={board}
          byId={byId}
          onClose={() => setModal(null)}
          onShare={(b) => {
            setBadge(b);
            setModal('export');
          }}
        />
      )}
      {modal === 'add' && <AddModal names={all.map((i) => i.n)} onAdd={addCustom} onClose={() => setModal(null)} />}
    </main>
  );
}
