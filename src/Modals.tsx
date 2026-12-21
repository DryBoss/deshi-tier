import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  Check, Download, Flag, Flame, ImagePlus, Lightbulb, LoaderCircle, Plus, RotateCcw, Send, Share2, Smartphone, Square, RectangleVertical, Users, X,
} from 'lucide-preact';
import { isCustom, plural, TIER_KEYS, TIERS, type Board, type Item, type Pack, type TierKey, type Who } from './core';
import { apiMessage, getCounts, hasBackend, sendSuggestion, submitRanking, submitReport, type Count } from './data';
import { canvasToBlob, FORMATS, renderTierImage, type Fmt } from './exporter';
import { blobToDataURL, compressImage } from './imageCompress';
import { LIMITS } from './local';
import { hasReported, hasVoted, markReported, markVoted, newCustomId, refundQuota, takeQuota } from './store';
import { Mono } from './TierBoard';

let modalSeq = 0;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function Modal(p: { title: ComponentChildren; onClose: () => void; children: ComponentChildren; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [titleId] = useState(() => `modal-title-${++modalSeq}`);
  const close = useRef(p.onClose);
  close.current = p.onClose;

  // layout effect: focus moves in the same frame the dialog appears
  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    // focus the first field (or the dialog itself) so keyboard and screen-reader users land inside
    const first = box.current?.querySelector<HTMLElement>('input:not([type=checkbox]), textarea, select');
    (first || box.current)?.focus({ preventScroll: true });
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab' || !box.current) return;
      // keep Tab inside the dialog
      const f = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!f.length) return;
      const [a, z] = [f[0], f[f.length - 1]];
      if (e.shiftKey && (document.activeElement === a || document.activeElement === box.current)) {
        e.preventDefault();
        z.focus();
      } else if (!e.shiftKey && document.activeElement === z) {
        e.preventDefault();
        a.focus();
      }
    };
    addEventListener('keydown', k);
    document.body.classList.add('noscroll');
    return () => {
      removeEventListener('keydown', k);
      document.body.classList.remove('noscroll');
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      class="fixed inset-0 z-[100] flex items-end justify-center bg-ink/50 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={(e) => e.target === e.currentTarget && p.onClose()}
    >
      <div
        ref={box}
        tabIndex={-1}
        class={
          'max-h-[92vh] w-full animate-up overflow-auto rounded-t-3xl bg-paper pb-[env(safe-area-inset-bottom)] shadow-2xl outline-none sm:rounded-3xl ' +
          (p.wide ? 'sm:max-w-2xl' : 'sm:max-w-md')
        }
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div class="sticky top-0 z-10 flex items-center justify-between bg-paper/95 px-5 pt-4 pb-2 backdrop-blur">
          <h2 id={titleId} class="flex items-center gap-2 text-xl font-bold">
            {p.title}
          </h2>
          <button class="x" onClick={p.onClose} aria-label="Close">
            <X class="size-5" />
          </button>
        </div>
        <div class="m-body px-5 pb-6">{p.children}</div>
      </div>
    </div>
  );
}

const rowsOf = (board: Board, byId: Map<string, Item>) =>
  TIERS.map((t) => ({ k: t.k, c: t.c, items: board[t.k].map((id) => byId.get(id)!).filter(Boolean) }));

// ---------------- Export ----------------
const FMT_ICON = { '1:1': Square, '4:5': RectangleVertical, '9:16': Smartphone };

export function ExportModal(p: { pack: Pack; board: Board; byId: Map<string, Item>; badge?: string; sub?: string; tag?: string; onClose: () => void }) {
  const [fmt, setFmt] = useState<Fmt>('1:1');
  const [withBadge, setWithBadge] = useState(!!p.badge);
  const [url, setUrl] = useState('');
  const [blob, setBlob] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let dead = false;
    let u = '';
    setBusy(true);
    setFailed(false);
    renderTierImage({ fmt, packName: p.pack.n, rows: rowsOf(p.board, p.byId), badge: withBadge ? p.badge : undefined, sub: p.sub })
      .then(canvasToBlob)
      .then((b) => {
        if (dead) return;
        u = URL.createObjectURL(b);
        setBlob(b);
        setUrl(u);
        setBusy(false);
      })
      .catch((e) => {
        console.error(e);
        if (!dead) {
          setBusy(false);
          setFailed(true);
        }
      });
    return () => {
      dead = true;
      if (u) URL.revokeObjectURL(u);
    };
  }, [fmt, withBadge, attempt]);

  const fname = `deshi-tier-${p.pack.id}${p.tag ? '-' + p.tag : ''}-${fmt.replace(':', 'x')}.png`;
  const file = blob ? new File([blob], fname, { type: 'image/png' }) : null;
  const canShare = !!file && !!navigator.canShare?.({ files: [file] });
  const ready = !busy && !failed && !!url;

  const share = async () => {
    try {
      await navigator.share({ files: [file!], title: p.pack.n, text: `What do you think? ${location.href}` });
    } catch {
      /* user cancelled */
    }
  };

  return (
    <Modal title={<><ImagePlus class="size-5 text-bdg" /> Export image</>} onClose={p.onClose} wide>
      <div class="seg mb-3" role="group" aria-label="Image format">
        {FORMATS.map((f) => {
          const I = FMT_ICON[f.f];
          return (
            <button key={f.f} class={f.f === fmt ? 'on' : ''} aria-pressed={f.f === fmt} onClick={() => setFmt(f.f)}>
              <I /> {f.label}
            </button>
          );
        })}
      </div>
      {p.badge && (
        <label class="check mb-3 flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" class="size-4 accent-bdg" checked={withBadge} onChange={(e) => setWithBadge((e.target as HTMLInputElement).checked)} /> Show my
          agreement score on the image
        </label>
      )}
      <div class="preview mb-4 grid min-h-[280px] place-items-center rounded-2xl bg-paper-2 p-3">
        {busy ? (
          <div class="loading">
            <LoaderCircle class="size-5 animate-spin" /> Creating image…
          </div>
        ) : failed ? (
          <div class="flex flex-col items-center gap-3 text-center">
            <p class="err">Couldn't create the image.</p>
            <button class="btn" onClick={() => setAttempt((a) => a + 1)}>
              <RotateCcw /> Try again
            </button>
          </div>
        ) : (
          <img class="max-h-[56vh] max-w-full rounded-lg shadow-xl" src={url} alt={`Preview of the ${fmt} image`} />
        )}
      </div>
      <div class="flex gap-2">
        <a class={'btn lg primary flex-1' + (ready ? '' : ' disabled')} href={ready ? url : undefined} download={fname} aria-disabled={!ready}>
          <Download /> Download
        </a>
        {canShare && ready && (
          <button class="btn lg bd flex-1" onClick={share}>
            <Share2 /> Share
          </button>
        )}
      </div>
      <p class="muted mt-3 text-center">The image is made entirely on your device — nothing is uploaded.</p>
    </Modal>
  );
}

// ---------------- Compare with BD ----------------
const IDX: Record<TierKey, number> = { S: 0, A: 1, B: 2, C: 3, D: 4 };
type Stat = { it: Item; my: TierKey; dist: number[]; total: number; avg: number; mode: TierKey };

export function CompareModal(p: { pack: Pack; who: Who; board: Board; byId: Map<string, Item>; onClose: () => void; onShare: (badge: string) => void }) {
  const w = p.who;
  const [state, setState] = useState<'load' | 'ok' | 'err'>('load');
  const [stats, setStats] = useState<Stat[]>([]);
  const [justVoted, setJustVoted] = useState(false);

  const mine: Record<string, TierKey> = {};
  for (const k of TIER_KEYS) for (const id of p.board[k]) if (!isCustom(id)) mine[id] = k;
  const n = Object.keys(mine).length;

  useEffect(() => {
    if (!hasBackend || n < 3) return;
    (async () => {
      try {
        if (!hasVoted(p.pack.id) && !p.pack.closed) {
          await submitRanking(p.pack.id, mine);
          markVoted(p.pack.id);
          setJustVoted(true);
        }
        const counts = await getCounts(p.pack.id);
        const cm = new Map<string, Count>(counts.map((c) => [c.item_id, c]));
        const out: Stat[] = [];
        for (const [id, my] of Object.entries(mine)) {
          const c = cm.get(id);
          const it = p.byId.get(id);
          if (!c || !it) continue;
          const dist = [c.s, c.a, c.b, c.c, c.d];
          const total = dist.reduce((a, b) => a + b, 0);
          if (!total) continue;
          const avg = dist.reduce((a, v, i) => a + v * i, 0) / total;
          const mode = TIER_KEYS[dist.indexOf(Math.max(...dist))];
          out.push({ it, my, dist, total, avg, mode });
        }
        out.sort((a, b) => Math.abs(IDX[b.my] - b.avg) - Math.abs(IDX[a.my] - a.avg));
        setStats(out);
        setState('ok');
      } catch (e) {
        console.error(e);
        setState('err');
      }
    })();
  }, []);

  let body: ComponentChildren;
  if (!hasBackend) body = <p class="py-6 text-center">Community comparison is coming soon!</p>;
  else if (n < 3) body = <p class="py-6 text-center">Rank at least 3 items first, then compare.</p>;
  else if (state === 'load')
    body = (
      <div class="loading">
        <LoaderCircle class="size-5 animate-spin" /> Counting {w.poss} votes…
      </div>
    );
  else if (state === 'err') body = <p class="err">Server error. Please try again in a bit.</p>;
  else if (!stats.length) body = <p class="py-6 text-center">Not enough votes yet.</p>;
  else {
    const score = Math.round((stats.reduce((a, s) => a + (1 - Math.abs(IDX[s.my] - s.avg) / 4), 0) / stats.length) * 100);
    const hot = stats.find((s) => s.mode !== s.my);
    const voters = Math.max(...stats.map((s) => s.total));
    const badge = `I agree with ${w.name}: ${score}%`;
    body = (
      <>
        <div class="score relative flex items-center gap-4 overflow-hidden rounded-2xl bg-bdg p-5 text-white">
          <span class="pointer-events-none absolute -top-10 -right-10 size-32 rounded-full bg-bdr/80" />
          <div class="relative font-display text-5xl font-extrabold text-sun">{score}%</div>
          <div class="relative">
            <div class="font-semibold">Your agreement with {w.name}</div>
            <div class="text-xs text-white/75">
              Based on {plural(voters, 'vote')}
              {justVoted ? ' · your vote was added' : ''}
              {p.pack.closed ? ' · voting is closed' : ''}
            </div>
          </div>
        </div>
        {hot && (
          <p class="hot mt-3 flex gap-2 rounded-xl border-l-4 border-bdr bg-[#fff1d6] p-3 text-sm">
            <Flame class="size-5 shrink-0 text-bdr" />
            <span>
              You put <b>{hot.it.n}</b> in <b>{hot.my}</b> — but {Math.round((hot.dist[IDX[hot.mode]] / hot.total) * 100)}% of {w.name} put it in{' '}
              <b>{hot.mode}</b>!
            </span>
          </p>
        )}
        <div class="mt-4 mb-1 grid grid-cols-[1fr_auto_90px_auto] gap-2 px-1 text-[11px] font-bold tracking-wide text-muted uppercase" aria-hidden="true">
          <span>Item</span>
          <span>You</span>
          <span>Votes</span>
          <span>{w.short}</span>
        </div>
        <ul class="cmp flex flex-col gap-1.5">
          {stats.map((s) => (
            <li
              key={s.it.id}
              class="grid grid-cols-[1fr_auto_90px_auto] items-center gap-2 rounded-xl bg-white/70 px-2 py-1.5 text-sm"
              aria-label={`${s.it.n}: you ${s.my}, ${w.name} ${s.mode}`}
            >
              <span class="flex min-w-0 items-center gap-2">
                <Mono name={s.it.n} class="size-6 rounded-md text-[9px]" />
                <span class="truncate">{s.it.n}</span>
              </span>
              <span class="grid size-7 place-items-center rounded-lg font-display font-extrabold" style={{ background: TIERS[IDX[s.my]].c }}>
                {s.my}
              </span>
              <span class="flex h-2.5 overflow-hidden rounded-full bg-paper-2">
                {s.dist.map((v, i) =>
                  v ? <i key={i} class="block h-full" style={{ flex: v, background: TIERS[i].c }} title={`${TIER_KEYS[i]}: ${Math.round((v / s.total) * 100)}%`} /> : null,
                )}
              </span>
              <span class="grid size-7 place-items-center rounded-lg border-[3px] font-display font-extrabold" style={{ borderColor: TIERS[IDX[s.mode]].c }}>
                {s.mode}
              </span>
            </li>
          ))}
        </ul>
        <button class="btn lg primary full mt-4" onClick={() => p.onShare(badge)}>
          <ImagePlus /> Export with my score
        </button>
      </>
    );
  }
  return (
    <Modal title={<><Users class="size-5 text-bdg" /> You vs. {w.name}</>} onClose={p.onClose}>
      {body}
    </Modal>
  );
}

// ---------------- Suggest ----------------
export function SuggestModal(p: { packs: Pack[]; current: string | null; onClose: () => void }) {
  const [n, setN] = useState('');
  const [pack, setPack] = useState(p.current && p.packs.some((x) => x.id === p.current) ? p.current : '');
  const [note, setNote] = useState('');
  const [st, setSt] = useState<'idle' | 'busy' | 'done' | 'err' | 'quota'>('idle');
  const [msg, setMsg] = useState('');

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!n.trim()) return;
    if (!takeQuota('suggest', 10)) return setSt('quota');
    setSt('busy');
    try {
      await sendSuggestion({ n: n.trim().slice(0, LIMITS.item), pack_id: pack || null, note: note.trim().slice(0, 140) || null });
      setSt('done');
    } catch (e) {
      refundQuota('suggest');
      setMsg(apiMessage(e, 'Could not send, please try again.'));
      setSt('err');
    }
  };

  return (
    <Modal title={<><Lightbulb class="size-5 text-bdg" /> Suggest a new item</>} onClose={p.onClose}>
      {!hasBackend ? (
        <p class="py-6 text-center">Suggestions are coming soon!</p>
      ) : st === 'done' ? (
        <div class="flex flex-col items-center gap-3 py-6 text-center">
          <span class="grid size-14 place-items-center rounded-full bg-bdg text-white">
            <Check class="size-7" />
          </span>
          <p>Thanks! We'll review it and add it soon.</p>
          <button class="btn primary full" onClick={p.onClose}>
            OK
          </button>
        </div>
      ) : (
        <form onSubmit={submit} class="form">
          <label>
            What's missing?
            <input required maxLength={LIMITS.item} value={n} onInput={(e) => setN((e.target as HTMLInputElement).value)} placeholder="e.g. Tiger Biscuit" />
          </label>
          <label>
            Which list?
            <select value={pack} onChange={(e) => setPack((e.target as HTMLSelectElement).value)}>
              <option value="">Idea for a new list</option>
              {p.packs.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.n}
                </option>
              ))}
            </select>
          </label>
          <label>
            Anything else? <small>(optional)</small>
            <textarea maxLength={140} rows={2} value={note} onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)} />
          </label>
          {st === 'err' && <p class="err">{msg}</p>}
          {st === 'quota' && <p class="err">That's a lot of suggestions for today — come back tomorrow!</p>}
          <button class="btn lg primary full" disabled={st === 'busy'}>
            {st === 'busy' ? <LoaderCircle class="animate-spin" /> : <Send />} {st === 'busy' ? 'Sending…' : 'Send'}
          </button>
        </form>
      )}
    </Modal>
  );
}

// ---------------- Report ----------------
/** One tap: the report is only counted. Admins sort lists by their report count and check them. */
export function ReportModal(p: { pack: Pack; onClose: () => void }) {
  const [st, setSt] = useState<'idle' | 'busy' | 'done' | 'err' | 'quota'>(hasReported(p.pack.id) ? 'done' : 'idle');
  const [msg, setMsg] = useState('');

  const send = async () => {
    if (!takeQuota('report', 10)) return setSt('quota');
    setSt('busy');
    try {
      await submitReport(p.pack.id);
      markReported(p.pack.id);
      setSt('done');
    } catch (e) {
      refundQuota('report');
      setMsg(apiMessage(e, 'Could not send the report, please try again.'));
      setSt('err');
    }
  };

  return (
    <Modal title={<><Flag class="size-5 text-bdr" /> Report this list</>} onClose={p.onClose}>
      {st === 'done' ? (
        <div class="report-done flex flex-col items-center gap-3 py-6 text-center">
          <span class="grid size-14 place-items-center rounded-full bg-bdg text-white">
            <Check class="size-7" />
          </span>
          <p class="font-semibold">Thanks — an admin will check “{p.pack.n}”.</p>
          <button class="btn primary full" onClick={p.onClose}>
            OK
          </button>
        </div>
      ) : (
        <div class="flex flex-col gap-3.5">
          <p class="muted">Is “{p.pack.n}” offensive, hurtful to someone, spam or wrong? Report it and an admin will take a look. Reports are anonymous.</p>
          {st === 'err' && <p class="err">{msg}</p>}
          {st === 'quota' && <p class="err">You've sent a lot of reports today — thank you! Please come back tomorrow.</p>}
          <button class="report-send btn lg primary full" disabled={st === 'busy'} onClick={send}>
            {st === 'busy' ? <LoaderCircle class="animate-spin" /> : <Flag />} {st === 'busy' ? 'Sending…' : 'Report'}
          </button>
        </div>
      )}
    </Modal>
  );
}

// ---------------- Add custom (local only) ----------------
export function AddModal(p: { names: string[]; onAdd: (it: Item) => void; onClose: () => void }) {
  const [n, setN] = useState('');
  const [img, setImg] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [imgErr, setImgErr] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const dupe = !!n.trim() && p.names.some((x) => x.toLowerCase() === n.trim().toLowerCase());

  const pick = async () => {
    const f = fileRef.current?.files?.[0];
    if (!f) return;
    setBusy(true);
    setImgErr(false);
    try {
      // 128 px is plenty for a tile (and for the export); it's kept in this browser only
      const c = await compressImage(f, 128, 0.78, 8);
      setImg(await blobToDataURL(c.blob));
    } catch {
      setImgErr(true);
    }
    setBusy(false);
  };

  const submit = (ev: Event) => {
    ev.preventDefault();
    if (!n.trim() || dupe) return;
    p.onAdd({ id: newCustomId(), n: n.trim().slice(0, LIMITS.item), ...(img ? { img } : {}) });
    p.onClose();
  };

  return (
    <Modal title={<><Plus class="size-5 text-bdg" /> Missing something?</>} onClose={p.onClose}>
      <form onSubmit={submit} class="form">
        <label>
          Name
          <input required maxLength={LIMITS.item} value={n} onInput={(ev) => setN((ev.target as HTMLInputElement).value)} placeholder="e.g. Potato Crackers" />
          {dupe && <small class="!text-bdr">That item is already in this list.</small>}
        </label>
        <label>
          Image <small>(optional — stays on your device)</small>
          <div class="flex items-center gap-3">
            {busy ? (
              <span class="grid size-14 place-items-center rounded-xl bg-paper-2 text-muted">
                <LoaderCircle class="size-5 animate-spin" />
              </span>
            ) : img ? (
              <img class="size-14 rounded-xl object-cover shadow" src={img} alt="" />
            ) : n.trim() ? (
              <Mono name={n.trim()} class="size-14 text-xl" />
            ) : (
              <span class="grid size-14 place-items-center rounded-xl border-2 border-dashed border-line text-muted">
                <ImagePlus class="size-5" />
              </span>
            )}
            <input ref={fileRef} type="file" accept="image/*" onChange={pick} class="min-w-0 text-sm font-normal file:mr-3 file:rounded-lg file:border-0 file:bg-ink file:px-3 file:py-1.5 file:text-white" />
          </div>
          {imgErr && <small class="!text-bdr">Couldn't read that image — try a JPG, PNG or WebP.</small>}
        </label>
        <button class="btn lg primary full" disabled={busy || dupe}>
          Add to my list
        </button>
        <p class="muted text-center">Only added to your list. To add it for everyone, use “Suggest”.</p>
      </form>
    </Modal>
  );
}
