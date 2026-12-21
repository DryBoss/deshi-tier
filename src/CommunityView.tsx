// "Bangladesh's" (or a private group's) tier list: each item placed at its rounded average community tier.
import { useEffect, useState } from 'preact/hooks';
import { plural, emptyBoard, TIER_KEYS, TIERS, type Board, type Item, type Pack, type Who } from './core';
import { getCounts, hasBackend, loadItems } from './data';
import { ExportModal } from './Modals';
import { Tile } from './TierBoard';
import { hasVoted } from './store';
import { ChartBar, ImageDown, Info, LoaderCircle, Pencil } from 'lucide-preact';

type Placed = { it: Item; avg: number; pct: number; total: number };

export function CommunityView({ pack, who: w, base }: { pack: Pack; who: Who; base: string }) {
  const [st, setSt] = useState<'load' | 'ok' | 'err'>('load');
  const [rows, setRows] = useState<Record<string, Placed[]>>({});
  const [unvoted, setUnvoted] = useState<Item[]>([]);
  const [voters, setVoters] = useState(0);
  const [exp, setExp] = useState(false);

  useEffect(() => {
    if (!hasBackend) return;
    Promise.all([loadItems(pack.id), getCounts(pack.id)])
      .then(([items, counts]) => {
        const cm = new Map(counts.map((c) => [c.item_id, [c.s, c.a, c.b, c.c, c.d]]));
        const r: Record<string, Placed[]> = Object.fromEntries(TIER_KEYS.map((k) => [k, []]));
        const none: Item[] = [];
        let max = 0;
        for (const it of items) {
          const d = cm.get(it.id);
          const total = d ? d.reduce((a, b) => a + b, 0) : 0;
          if (!d || !total) {
            none.push(it);
            continue;
          }
          max = Math.max(max, total);
          const avg = d.reduce((a, v, i) => a + v * i, 0) / total;
          const ti = Math.min(4, Math.max(0, Math.round(avg)));
          r[TIER_KEYS[ti]].push({ it, avg, total, pct: Math.round((d[ti] / total) * 100) });
        }
        for (const k of TIER_KEYS) r[k].sort((a, b) => a.avg - b.avg);
        setRows(r);
        setUnvoted(none);
        setVoters(max);
        setSt('ok');
      })
      .catch(() => setSt('err'));
  }, [pack.id]);

  const wrap = (c: any) => <main class="mx-auto max-w-3xl px-3 pt-4 sm:px-4">{c}</main>;
  if (!hasBackend) return wrap(<div class="card py-10 text-center">{w.Poss} ranking is coming soon!</div>);
  if (st === 'load') return wrap(<div class="loading"><LoaderCircle class="size-5 animate-spin" /> Counting {w.poss} votes…</div>);
  if (st === 'err') return wrap(<p class="err">Could not load. Please try again in a bit.</p>);

  const board: Board = emptyBoard();
  const byId = new Map<string, Item>();
  for (const k of TIER_KEYS)
    for (const x of rows[k]) {
      board[k].push(x.it.id);
      byId.set(x.it.id, x.it);
    }

  return wrap(
    <>
      <div class="bd-head relative mb-3 flex items-center gap-4 overflow-hidden rounded-2xl bg-bdg p-4 text-white">
        <span class="pointer-events-none absolute -top-8 -right-8 size-28 rounded-full bg-bdr/80" />
        <div class="relative grid size-12 shrink-0 place-items-center rounded-xl bg-white/10">
          <ChartBar class="size-6" />
        </div>
        <div class="relative">
          <div class="font-display text-lg font-bold">{w.Poss} Tier List</div>
          <div class="text-sm text-white/75">{voters ? `from ${plural(voters, 'vote')}` : 'No votes yet — be the first!'}{pack.closed ? ' · voting is closed' : ''}</div>
        </div>
      </div>
      {!hasVoted(pack.id) && voters > 0 && !pack.closed && (
        <p class="mb-3 flex gap-2 rounded-xl bg-white/70 p-3 text-sm text-muted">
          <Info class="size-4 shrink-0 translate-y-0.5" /> You haven't voted yet — rank it under “My List” and tap “Compare with {w.name}” to add your vote.
        </p>
      )}
      <div class="board">
        <div class="flex flex-col gap-2">
          {TIERS.map((t) => (
            <div class="tier-row" key={t.k} role="group" aria-label={`${t.k} tier`}>
              <div class="tier-lab" style={{ background: t.c }} aria-hidden="true">
                {t.k}
              </div>
              <div class="cells">
                {rows[t.k].map((x) => (
                  <Tile key={x.it.id} it={x.it} still note={x.pct >= 25 ? `${x.pct}%` : 'Split'} />
                ))}
              </div>
            </div>
          ))}
        </div>
        {unvoted.length > 0 && (
          <div class="pool">
            <div class="px-3 pt-2.5 text-sm font-bold text-muted">No votes yet</div>
            <div class="cells">
              {unvoted.map((it) => (
                <Tile key={it.id} it={it} still />
              ))}
            </div>
          </div>
        )}
      </div>
      <div class="actions mt-4 grid gap-2 sm:grid-cols-2">
        <button class="btn lg primary" disabled={!voters} onClick={() => setExp(true)}>
          <ImageDown /> Export {w.poss} list
        </button>
        <a class="btn lg" href={base}>
          <Pencil /> Make my list
        </a>
      </div>
      <p class="muted mt-3 text-center">
        Each item sits in its average tier · % = share of people who chose exactly that tier · “Split” = controversial, votes are divided!
      </p>
      {exp && <ExportModal pack={pack} board={board} byId={byId} sub={`${w.Poss} tier list · ${plural(voters, 'vote')}`} tag="bd" onClose={() => setExp(false)} />}
    </>,
  );
}
