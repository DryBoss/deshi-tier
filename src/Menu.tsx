// Pack picker. Built to stay fast with 100–1000+ packs: one tiny list fetch,
// client-side search/filter, and only ~60 cards in the DOM at a time.
import { useMemo, useState } from 'preact/hooks';
import { num, timeLeft, type Pack } from './core';
import { localPack } from './local';
import { Mono } from './TierBoard';
import { forgetGroup, getGroups, getGroupToken, getMine, getProgress, getRecent, removeMine } from './store';
import { Check, ChevronDown, Dices, History, Lock, LayoutGrid, Pencil, Plus, Search, SearchX, Sparkles, Star, Users, X } from 'lucide-preact';

type Filter = 'all' | 'new' | 'doing' | 'done';
type Src = 'all' | 'official' | 'community';
const PAGE = 60;

export function Menu(p: { packs: Pack[]; onRandom: () => void }) {
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [src, setSrc] = useState<Src>('all');
  const [limit, setLimit] = useState(PAGE);
  const prog = useMemo(getProgress, []);
  const byId = useMemo(() => new Map(p.packs.map((x) => [x.id, x])), [p.packs]);
  const recent = useMemo(() => getRecent().map((id) => byId.get(id)).filter(Boolean) as Pack[], [byId]);
  const [mineCodes, setMineCodes] = useState(getMine);
  const mine = useMemo(
    () => mineCodes.map((code) => ({ code, lp: localPack(code) })).filter((x) => x.lp) as { code: string; lp: NonNullable<ReturnType<typeof localPack>> }[],
    [mineCodes],
  );
  const [groups, setGroups] = useState(getGroups);
  const dropMine = (code: string) => {
    removeMine(code);
    setMineCodes(getMine());
  };
  const dropGroup = (id: string, n: string) => {
    if (getGroupToken(id) && !confirm(`Remove “${n}” from this device? You'll no longer be able to close voting or delete it. The group list itself stays online until it expires.`)) return;
    forgetGroup(id);
    setGroups(getGroups());
  };
  const state = (id: string): Filter => {
    const g = prog[id];
    if (!g || !g[0]) return 'new';
    return g[0] >= g[1] ? 'done' : 'doing';
  };
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return p.packs.filter(
      (x) =>
        (!s || x.n.toLowerCase().includes(s) || x.id.includes(s) || x.by?.toLowerCase().includes(s)) &&
        (src === 'all' || (x.src || 'official') === src) &&
        (filter === 'all' || state(x.id) === filter),
    );
  }, [q, filter, src, p.packs]);

  const card = (x: Pack, href = `#/p/${encodeURIComponent(x.id)}`, edit?: string, remove?: () => void) => {
    const g = prog[x.id];
    const st = state(x.id);
    // The link and the action buttons are siblings: buttons may not sit inside a link.
    return (
      <div
        key={x.id}
        class={
          'pcard group relative overflow-hidden rounded-2xl border border-line bg-white/90 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ' +
          (st === 'done' ? 'opacity-80' : '')
        }
      >
        <a href={href} class="flex h-full min-h-[148px] flex-col items-center justify-center gap-2 rounded-2xl p-4 pt-5 text-center no-underline outline-none focus-visible:ring-3 focus-visible:ring-bdg focus-visible:ring-inset">
          <Mono name={x.n} class="size-14 rounded-2xl text-xl transition group-hover:scale-110 group-hover:rotate-[-4deg]" />
          <span class="font-display leading-tight font-bold text-balance">{x.n}</span>
          {x.by && <span class="-mt-1 text-xs text-muted">by {x.by}</span>}
          {x.expires && <span class="-mt-1 text-xs font-semibold text-bdr">{timeLeft(x.expires)} left</span>}
          {st === 'doing' && (
            <span class="sr-only">
              {g[0]} of {g[1]} ranked
            </span>
          )}
          {st === 'done' && <span class="sr-only">done</span>}
        </a>
        {x.group && (
          <span class="pointer-events-none absolute top-2 left-2 grid size-6 place-items-center rounded-full bg-ink text-sun" title="Private group list">
            <Lock class="size-3.5" />
          </span>
        )}
        {x.src === 'community' && !x.local && !x.group && (
          <span class="pointer-events-none absolute top-2 left-2 grid size-6 place-items-center rounded-full bg-paper text-muted" title="Community list">
            <Users class="size-3.5" />
          </span>
        )}
        {st === 'done' && (
          <span class="pointer-events-none absolute top-2 right-2 flex items-center gap-1 rounded-full bg-bdg px-2 py-0.5 text-[11px] font-bold text-white" aria-hidden="true">
            <Check class="size-3" /> Done
          </span>
        )}
        {st === 'doing' && (
          <>
            <span class="pointer-events-none absolute top-2 right-2 rounded-full bg-sun px-2 py-0.5 text-[11px] font-bold" aria-hidden="true">
              {g[0]}/{g[1]}
            </span>
            <span class="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-paper-2">
              <span class="block h-full bg-bdg" style={{ width: `${(g[0] / g[1]) * 100}%` }} />
            </span>
          </>
        )}
        {(edit || remove) && (
          <span class="absolute right-2 bottom-2 flex gap-1">
            {edit && (
              <a
                class="pedit grid size-7 place-items-center rounded-full bg-paper text-muted no-underline transition hover:bg-ink hover:text-white"
                href={'#/create/' + edit}
                title="Edit"
                aria-label={`Edit ${x.n}`}
              >
                <Pencil class="size-3.5" />
              </a>
            )}
            {remove && (
              <button
                type="button"
                class="premove grid size-7 place-items-center rounded-full border-0 bg-paper text-muted transition hover:bg-bdr hover:text-white"
                title="Remove from this device"
                aria-label={`Remove ${x.n} from this device`}
                onClick={remove}
              >
                <X class="size-3.5" />
              </button>
            )}
          </span>
        )}
      </div>
    );
  };

  const FILTERS: [Filter, string][] = [
    ['all', 'Any'],
    ['new', 'New'],
    ['doing', 'In progress'],
    ['done', 'Done'],
  ];
  const SOURCES: [Src, string, typeof Star][] = [
    ['all', 'All', LayoutGrid],
    ['official', 'Official', Star],
    ['community', 'Community', Users],
  ];
  const browsing = !q && filter === 'all' && src === 'all';
  const H = ({ icon: I, children }: { icon: typeof Star; children: any }) => (
    <h2 class="mt-8 mb-3 flex items-center gap-2 px-1 text-lg font-bold">
      <I class="size-5 text-bdg" /> {children}
    </h2>
  );

  return (
    <main class="menu mx-auto max-w-5xl px-3 pt-4 sm:px-4">
      <section class="relative overflow-hidden rounded-3xl bg-bdg p-6 text-white shadow-lg sm:p-10">
        <span class="pointer-events-none absolute -top-20 -right-20 size-40 rounded-full bg-bdr/90 sm:-top-16 sm:-right-16 sm:size-72" />
        <span class="pointer-events-none absolute -bottom-24 -left-10 size-48 rounded-full bg-white/5" />
        <div class="relative">
          {p.packs.length > 0 && (
            <p class="mb-2 inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-sun">
              <Sparkles class="size-3.5" /> {num(p.packs.length)} tier list{p.packs.length === 1 ? '' : 's'} & counting
            </p>
          )}
          <h1 class="max-w-xl text-4xl leading-[1.05] font-extrabold sm:text-6xl">Rank anything. Deshi style.</h1>
          <p class="mt-3 max-w-md text-white/80">Biryani spots, cricketers, dramas, bands, campus life — make the tier list, see what Bangladesh thinks, start the debate.</p>
          <div class="mt-6 flex flex-col gap-2.5 sm:flex-row">
            {p.packs.length > 0 && (
              <button class="dice btn lg sun" onClick={p.onRandom}>
                <Dices /> Random tier list
              </button>
            )}
            <a class={'create-btn btn lg ' + (p.packs.length ? 'glass' : 'sun')} href="#/create">
              <Plus /> Create your own
            </a>
          </div>
        </div>
      </section>

      <div class={'sticky top-16 z-10 -mx-3 mt-4 bg-paper/85 px-3 py-2 backdrop-blur-md sm:-mx-4 sm:px-4' + (p.packs.length ? '' : ' hidden')}>
        <div class="relative">
          <Search class="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-muted" />
          <input
            class="search field !py-3 !pl-11"
            type="search"
            aria-label="Search tier lists"
            placeholder={p.packs.length ? `Search ${num(p.packs.length)} lists…` : 'Search lists…'}
            value={q}
            onInput={(e) => {
              setQ((e.target as HTMLInputElement).value);
              setLimit(PAGE);
            }}
          />
        </div>
        <div class="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div class="seg srcseg sm:w-[360px]">
            {SOURCES.map(([s2, l, I]) => (
              <button key={s2} class={s2 === src ? 'on' : ''} onClick={() => (setSrc(s2), setLimit(PAGE))}>
                <I /> {l}
              </button>
            ))}
          </div>
          <div class="chips flex gap-1.5 overflow-x-auto">
            {FILTERS.map(([f2, l]) => (
              <button key={f2} class={'chip shrink-0' + (f2 === filter ? ' on' : '')} onClick={() => (setFilter(f2), setLimit(PAGE))}>
                {l}
              </button>
            ))}
          </div>
        </div>
      </div>

      {browsing && mine.length > 0 && (
        <section>
          <H icon={Pencil}>Your lists</H>
          <div class="hscroll -mx-3 flex snap-x gap-3 overflow-x-auto px-3 pb-2 sm:-mx-4 sm:px-4 [&>*]:w-40 [&>*]:shrink-0 [&>*]:snap-start">
            {mine.map(({ code, lp }) => card(lp.pack, '#/l/' + code, code, () => dropMine(code)))}
          </div>
        </section>
      )}
      {browsing && groups.length > 0 && (
        <section>
          <H icon={Lock}>Your private groups</H>
          <div class="hscroll -mx-3 flex snap-x gap-3 overflow-x-auto px-3 pb-2 sm:-mx-4 sm:px-4 [&>*]:w-40 [&>*]:shrink-0 [&>*]:snap-start">
            {groups.map((g) => card({ id: g.id, n: g.n, group: 1, expires: g.exp }, '#/g/' + g.id, undefined, () => dropGroup(g.id, g.n)))}
          </div>
        </section>
      )}
      {browsing && recent.length > 0 && (
        <section>
          <H icon={History}>Continue</H>
          <div class="hscroll -mx-3 flex snap-x gap-3 overflow-x-auto px-3 pb-2 sm:-mx-4 sm:px-4 [&>*]:w-40 [&>*]:shrink-0 [&>*]:snap-start">{recent.map((x) => card(x))}</div>
        </section>
      )}

      <section>
        <H icon={src === 'community' ? Users : src === 'official' ? Star : LayoutGrid}>
          {q ? 'Search results' : src === 'community' ? 'Community tier lists' : src === 'official' ? 'Official tier lists' : 'All tier lists'}
          <span class="text-sm font-normal text-muted">({num(list.length)})</span>
        </H>
        {list.length ? (
          <div class="pgrid grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{list.slice(0, limit).map((x) => card(x))}</div>
        ) : (
          <div class="card flex flex-col items-center gap-3 py-10 text-center">
            <SearchX class="size-9 text-muted" />
            <p class="font-semibold">
              {!p.packs.length ? 'No tier lists yet — make the first one!' : src === 'community' && !q ? 'No community lists yet.' : 'Nothing found.'}
            </p>
            <a class="btn bd" href="#/create">
              <Plus /> {!p.packs.length || (src === 'community' && !q) ? 'Create the first one' : 'Create this list yourself'}
            </a>
          </div>
        )}
        {list.length > limit && (
          <button class="more btn full mt-4" onClick={() => setLimit(limit + PAGE)}>
            <ChevronDown /> Show more ({num(list.length - limit)})
          </button>
        )}
      </section>
    </main>
  );
}

/** Prefer packs the user hasn't touched, then unfinished ones, then anything else. */
export function pickRandom(packs: Pack[], exclude?: string | null): Pack | undefined {
  const prog = getProgress();
  const pool = packs.filter((p) => p.id !== exclude);
  const fresh = pool.filter((p) => !prog[p.id]?.[0]);
  const unfinished = pool.filter((p) => !prog[p.id] || prog[p.id][0] < prog[p.id][1]);
  const from = fresh.length ? fresh : unfinished.length ? unfinished : pool;
  return from[(Math.random() * from.length) | 0];
}
