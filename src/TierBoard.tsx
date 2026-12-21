// Zero-dependency tier board.
//  • Tap-to-move: tap an item, then tap a tier row (or use the bottom move bar / keys S A B C D).
//  • Mouse: press + drag (pointer events).
//  • Touch: long-press (~250 ms) then drag; a quick swipe still scrolls the page.
// While dragging, a marker shows exactly where the item will land.
import { useEffect, useRef, useState } from 'preact/hooks';
import { initials, monoColor, TIERS, type Board, type Item, type Zone } from './core';
import { imgUrl } from './data';
import { Inbox, PartyPopper } from 'lucide-preact';

type Props = {
  board: Board;
  byId: Map<string, Item>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** kb: the move came from the keyboard, so focus should follow the item */
  onMove: (id: string, zone: Zone, index?: number, kb?: boolean) => void;
};

/** Keyboard shortcuts: S A B C D (or 1–5) rank, U or 0 sends back to unranked. */
export const KEY_ZONE: Record<string, Zone> = { s: 'S', a: 'A', b: 'B', c: 'C', d: 'D', '1': 'S', '2': 'A', '3': 'B', '4': 'C', '5': 'D', u: 'pool', '0': 'pool' };

/** Where a drop at (cx, cy) inside a zone lands: before/after the nearest other tile, or at the end. */
function slotAt(zone: HTMLElement, cx: number, cy: number, dragId: string): { tile: HTMLElement | null; after: boolean } {
  let best: HTMLElement | null = null;
  let bestD = Infinity;
  let after = true;
  let bottom = -Infinity;
  for (const t of zone.querySelectorAll<HTMLElement>('[data-id]')) {
    if (t.dataset.id === dragId) continue;
    const r = t.getBoundingClientRect();
    bottom = Math.max(bottom, r.bottom);
    // same visual line first: vertical distance counts much more than horizontal
    const dy = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0;
    const d = dy * 4 + Math.abs(cx - (r.left + r.width / 2));
    if (d < bestD) {
      bestD = d;
      best = t;
      after = cy > r.bottom || (cy >= r.top && cx > r.left + r.width / 2);
    }
  }
  // below every tile (e.g. the empty part of the unranked area): goes to the end
  if (cy > bottom) return { tile: null, after: true };
  return { tile: best, after };
}

export function TierBoard(p: Props) {
  const root = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const live = useRef(p);
  live.current = p;

  useEffect(() => {
    const el = root.current!;
    const g = ghost.current!;
    type Drag = { id: string; tile: HTMLElement; sx: number; sy: number; on: boolean; timer?: number };
    let d: Drag | null = null;
    let over: HTMLElement | null = null;
    let mark: HTMLElement | null = null;
    let last = { x: 0, y: 0 };
    let raf = 0;
    let suppressUntil = 0;

    const tileOf = (t: EventTarget | null) => (t as HTMLElement | null)?.closest?.('[data-id]') as HTMLElement | null;
    const zoneAt = (cx: number, cy: number) => (document.elementFromPoint(cx, cy) as HTMLElement | null)?.closest('[data-zone]') as HTMLElement | null;

    const setMark = (t: HTMLElement | null, after = false) => {
      if (mark && mark !== t) mark.classList.remove('ins-before', 'ins-after');
      mark = t;
      if (t) {
        t.classList.toggle('ins-after', after);
        t.classList.toggle('ins-before', !after);
      }
    };
    const track = () => {
      if (!d?.on) return;
      const { x: cx, y: cy } = last;
      const z = zoneAt(cx, cy);
      if (z !== over) {
        over?.classList.remove('over');
        z?.classList.add('over');
        over = z;
      }
      if (z) {
        const s = slotAt(z, cx, cy, d.id);
        setMark(s.tile, s.after);
      } else setMark(null);
    };
    // Edge auto-scroll keeps going while the finger/mouse rests near the top or bottom.
    // The top edge sits below the sticky headers.
    const scrollLoop = () => {
      raf = 0;
      if (!d?.on) return;
      const topEdge = 150;
      const bottomEdge = innerHeight - 90;
      let v = 0;
      if (last.y < topEdge) v = -Math.ceil(((topEdge - last.y) / topEdge) * 18);
      else if (last.y > bottomEdge) v = Math.ceil(((last.y - bottomEdge) / 90) * 18);
      if (v) {
        scrollBy(0, v);
        track();
      }
      raf = requestAnimationFrame(scrollLoop);
    };

    const begin = () => {
      if (!d) return;
      d.on = true;
      g.innerHTML = '';
      g.appendChild(d.tile.cloneNode(true));
      g.style.display = 'block';
      d.tile.classList.add('dragging');
      document.body.classList.add('is-dragging');
      navigator.vibrate?.(12);
      live.current.onSelect(null);
      if (!raf) raf = requestAnimationFrame(scrollLoop);
    };
    const move = (cx: number, cy: number) => {
      last = { x: cx, y: cy };
      g.style.transform = `translate(${cx - 38}px, ${cy - 44}px) rotate(-3deg)`;
      track();
    };
    const drop = (cx: number, cy: number) => {
      if (!d) return;
      const z = zoneAt(cx, cy);
      if (z) {
        const zone = z.dataset.zone as Zone;
        const s = slotAt(z, cx, cy, d.id);
        const idx = s.tile ? live.current.board[zone].indexOf(s.tile.dataset.id!) + (s.after ? 1 : 0) : undefined;
        live.current.onMove(d.id, zone, idx != null && idx >= 0 ? idx : undefined);
      }
      suppressUntil = Date.now() + 400;
    };
    const cleanup = () => {
      if (d) {
        clearTimeout(d.timer);
        d.tile.classList.remove('dragging');
      }
      d = null;
      cancelAnimationFrame(raf);
      raf = 0;
      g.style.display = 'none';
      document.body.classList.remove('is-dragging');
      over?.classList.remove('over');
      over = null;
      setMark(null);
    };

    // ---- mouse ----
    const pm = (e: PointerEvent) => {
      if (!d) return;
      if (!d.on && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 6) begin();
      if (d?.on) move(e.clientX, e.clientY);
    };
    const stopMouse = () => {
      removeEventListener('pointermove', pm);
      removeEventListener('pointerup', pu);
      removeEventListener('pointercancel', pc);
    };
    const pu = (e: PointerEvent) => {
      stopMouse();
      if (d?.on) drop(e.clientX, e.clientY);
      cleanup();
    };
    const pc = () => {
      stopMouse();
      cleanup();
    };
    const pd = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      const tile = tileOf(e.target);
      if (!tile) return;
      e.preventDefault();
      d = { id: tile.dataset.id!, tile, sx: e.clientX, sy: e.clientY, on: false };
      addEventListener('pointermove', pm);
      addEventListener('pointerup', pu);
      addEventListener('pointercancel', pc);
    };

    // ---- touch (long-press to drag) ----
    const ts = (e: TouchEvent) => {
      if (e.touches.length > 1) return cleanup();
      const tile = tileOf(e.target);
      if (!tile) return;
      const t = e.touches[0];
      d = { id: tile.dataset.id!, tile, sx: t.clientX, sy: t.clientY, on: false };
      d.timer = window.setTimeout(() => {
        if (d) {
          begin();
          move(d.sx, d.sy);
        }
      }, 250);
    };
    const tm = (e: TouchEvent) => {
      if (!d) return;
      const t = e.touches[0];
      if (!d.on) {
        if (Math.hypot(t.clientX - d.sx, t.clientY - d.sy) > 10) cleanup(); // it's a scroll
        return;
      }
      e.preventDefault();
      move(t.clientX, t.clientY);
    };
    const te = (e: TouchEvent) => {
      if (!d) return;
      if (d.on) {
        const t = e.changedTouches[0];
        drop(t.clientX, t.clientY);
        if (e.cancelable) e.preventDefault();
      }
      cleanup();
    };
    const clickGuard = (e: Event) => {
      if (Date.now() < suppressUntil) {
        e.stopPropagation();
        e.preventDefault();
      }
    };
    const noMenu = (e: Event) => tileOf(e.target) && e.preventDefault();

    el.addEventListener('pointerdown', pd);
    el.addEventListener('touchstart', ts, { passive: true });
    document.addEventListener('touchmove', tm, { passive: false });
    document.addEventListener('touchend', te);
    document.addEventListener('touchcancel', cleanup);
    el.addEventListener('click', clickGuard, true);
    el.addEventListener('contextmenu', noMenu);
    return () => {
      cleanup();
      stopMouse();
      el.removeEventListener('pointerdown', pd);
      el.removeEventListener('touchstart', ts);
      document.removeEventListener('touchmove', tm);
      document.removeEventListener('touchend', te);
      document.removeEventListener('touchcancel', cleanup);
      el.removeEventListener('click', clickGuard, true);
      el.removeEventListener('contextmenu', noMenu);
    };
  }, []);

  const onClick = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    const tile = t.closest('[data-id]') as HTMLElement | null;
    if (tile) {
      const id = tile.dataset.id!;
      p.onSelect(p.selected === id ? null : id);
      return;
    }
    const z = t.closest('[data-zone]') as HTMLElement | null;
    if (z && p.selected) p.onMove(p.selected, z.dataset.zone as Zone);
  };
  // On a focused item: Enter/Space picks it up; a tier key moves it straight away.
  const onKey = (e: KeyboardEvent) => {
    const tile = (e.target as HTMLElement).closest('[data-id]') as HTMLElement | null;
    if (!tile || e.ctrlKey || e.metaKey || e.altKey) return;
    const id = tile.dataset.id!;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      p.onSelect(p.selected === id ? null : id);
      return;
    }
    if (e.key === 'Escape' && p.selected) {
      e.preventDefault();
      p.onSelect(null);
      return;
    }
    const zone = KEY_ZONE[e.key.toLowerCase()];
    if (zone) {
      e.preventDefault(); // also tells the page-level shortcut handler it's been dealt with
      p.onMove(id, zone, undefined, true);
    }
  };

  const tiles = (ids: string[]) =>
    ids.map((id) => {
      const it = p.byId.get(id);
      return it ? <Tile key={id} it={it} sel={p.selected === id} /> : null;
    });

  return (
    <div ref={root} class={'board' + (p.selected ? ' picking' : '')} onClick={onClick} onKeyDown={onKey}>
      <div class="flex flex-col gap-2">
        {TIERS.map((t) => (
          <div class="tier-row" data-zone={t.k} key={t.k} role="group" aria-label={`${t.k} tier`}>
            <div class="tier-lab" style={{ background: t.c }} aria-hidden="true">
              {t.k}
            </div>
            <div class="cells">{tiles(p.board[t.k])}</div>
          </div>
        ))}
      </div>
      <div class="pool" data-zone="pool" role="group" aria-label="Unranked">
        <div class="flex items-center gap-2 px-3 pt-2.5 text-sm font-bold text-muted">
          <Inbox class="size-4" /> Unranked <span class="rounded-full bg-ink/10 px-2 text-xs">{p.board.pool.length}</span>
        </div>
        <div class="cells min-h-[110px]">
          {tiles(p.board.pool)}
          {!p.board.pool.length && (
            <div class="flex w-full items-center justify-center gap-2 py-6 font-semibold text-muted">
              <PartyPopper class="size-5" /> All ranked! Now export it.
            </div>
          )}
        </div>
      </div>
      <div ref={ghost} class="ghost" aria-hidden="true" />
    </div>
  );
}

/** One item. `still`: a read-only tile (results view), not something you can pick up. */
export function Tile({ it, sel, note, still }: { it: Item; sel?: boolean; note?: string; still?: boolean }) {
  const [bad, setBad] = useState(false);
  const pic = it.img && !bad;
  return (
    <div
      class={'tile' + (sel ? ' sel' : '') + (still ? ' still' : '')}
      {...(still ? {} : { 'data-id': it.id, role: 'button', tabIndex: 0, 'aria-pressed': !!sel })}
      title={it.n}
    >
      {pic ? (
        // crossorigin matches the export renderer's request, so both share one cached copy
        <img src={imgUrl(it.img!)} alt="" loading="lazy" decoding="async" draggable={false} crossOrigin="anonymous" onError={() => setBad(true)} />
      ) : (
        <Mono name={it.n} />
      )}
      <span class="nm">{it.n}</span>
      {note && <span class="note">{note}</span>}
    </div>
  );
}

/** Colored initials badge used wherever an item or pack has no picture. */
export function Mono({ name, class: cls = '' }: { name: string; class?: string }) {
  return (
    <span class={'mono ' + cls} style={{ background: monoColor(name) }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}
