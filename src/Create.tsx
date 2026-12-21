// "Create your own tier list". Everything stays in the browser and in a share link;
// sharing with a private group or publishing to the Community each cost exactly one RPC call.
import { useState } from 'preact/hooks';
import { apiMessage, createGroup, deleteCommunityPack, hasBackend, newToken, submitCommunityPack } from './data';
import { decodeList, encodeList, LIMITS, type ListData } from './local';
import { forgetPub, getAuthor, getPubToken, refundQuota, saveAuthor, saveGroup, saveGroupToken, saveMine, savePubToken, takeQuota } from './store';
import { Mono } from './TierBoard';
import { ArrowLeft, Check, ClipboardList, Copy, Globe, ListChecks, LoaderCircle, Lock, Pencil, Play, Plus, ShieldCheck, Trash2, X } from 'lucide-preact';

/** Strip any emoji people paste or type — names are plain text only. */
const noEmoji = (v: string) => v.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu, '').replace(/\s{2,}/g, ' ');

export function Create({ from }: { from?: string }) {
  const init = from ? decodeList(from) : null;
  const [title, setTitle] = useState(init ? noEmoji(init.n).trim() : '');
  const [by, setBy] = useState(init?.by || getAuthor());
  const [rows, setRows] = useState<string[]>(init ? init.i.map((x) => noEmoji(x).trim()).filter(Boolean) : []);
  const [nn, setNn] = useState('');
  const [bulk, setBulk] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [pub, setPub] = useState<'idle' | 'busy' | 'done' | 'err'>('idle');
  const [pubId, setPubId] = useState<string | null>(null);
  const [withdrawn, setWithdrawn] = useState<'no' | 'busy' | 'yes' | 'err'>('no');
  const [msg, setMsg] = useState('');
  const [code, setCode] = useState<string | null>(null);
  const [group, setGroup] = useState<string | null>(null);
  const [gBusy, setGBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const names = new Set(rows.map((r) => r.toLowerCase()));
  const add = (raw: string) => {
    const n = noEmoji(raw).trim().slice(0, LIMITS.item);
    if (!n || names.has(n.toLowerCase()) || names.size >= LIMITS.maxItems) return false;
    names.add(n.toLowerCase());
    setRows((r) => (r.length >= LIMITS.maxItems ? r : [...r, n]));
    return true;
  };
  /** Rename item i in place; an empty or duplicate name puts the old one back. */
  const rename = (i: number, el: HTMLInputElement) => {
    const v = noEmoji(el.value).trim().slice(0, LIMITS.item);
    const old = rows[i];
    if (!v || v === old || rows.some((x, k) => k !== i && x.toLowerCase() === v.toLowerCase())) {
      el.value = old;
      return;
    }
    setRows((rs) => rs.map((x, k) => (k === i ? v : x)));
  };
  const addOne = (ev: Event) => {
    ev.preventDefault();
    if (add(nn)) setNn('');
  };
  const addBulk = () => {
    // one item per line; bullets, numbering and emojis are stripped
    for (const line of bulkText.split('\n')) add(line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, ''));
    setBulkText('');
    setBulk(false);
  };

  const t = title.trim();
  const valid = t.length >= 3 && rows.length >= LIMITS.minItems;
  const problems = [
    t.length < 3 && 'a title (3+ characters)',
    rows.length < LIMITS.minItems && `${LIMITS.minItems - rows.length} more item${LIMITS.minItems - rows.length > 1 ? 's' : ''}`,
  ].filter(Boolean);

  const save = () => {
    const d: ListData = { n: noEmoji(t).trim().slice(0, LIMITS.title), ...(by.trim() ? { by: noEmoji(by).trim().slice(0, LIMITS.by) } : {}), i: rows };
    const c = encodeList(d);
    saveMine(c, from);
    if (by.trim()) saveAuthor(noEmoji(by).trim().slice(0, LIMITS.by));
    setCode(c);
    return c;
  };
  const play = () => (location.hash = '/l/' + save());
  const publish = async () => {
    const c = save();
    if (!takeQuota('publish', 3)) {
      setPub('err');
      setMsg('You can publish up to 3 lists a day. Your list is saved — try publishing tomorrow!');
      return;
    }
    setPub('busy');
    try {
      const token = newToken();
      const r = await submitCommunityPack(noEmoji(t).trim(), noEmoji(by).trim(), rows.map((n) => ({ n })), token);
      if (r.owned) {
        savePubToken(r.id, token);
        setPubId(r.id);
      }
      setPub('done');
    } catch (e) {
      refundQuota('publish');
      setPub('err');
      setMsg(apiMessage(e, 'Could not publish. Please try again.'));
    }
    return c;
  };

  const makeGroup = async () => {
    save(); // also keep a link-only copy under "Your lists"
    if (!takeQuota('group', 5)) {
      setPub('err');
      setMsg('You can create up to 5 group lists a day — try again tomorrow!');
      return;
    }
    setGBusy(true);
    setPub('idle');
    try {
      const title = noEmoji(t).trim();
      const g = await createGroup(title, noEmoji(by).trim(), rows.map((n) => ({ n })));
      saveGroupToken(g.id, g.token);
      saveGroup({ id: g.id, n: title, exp: Date.parse(g.expires_at) });
      setGroup(g.id);
    } catch (e) {
      refundQuota('group');
      setPub('err');
      setMsg(apiMessage(e, 'Could not create the group list. Please try again.'));
    } finally {
      setGBusy(false);
    }
  };

  if (group) {
    const link = `${location.origin}${location.pathname}#/g/${group}`;
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(link);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        /* ignore */
      }
    };
    return (
      <main class="create mx-auto max-w-2xl px-3 pt-6 sm:px-4">
        <div class="card flex flex-col items-center gap-3 py-10 text-center">
          <span class="grid size-16 animate-pop place-items-center rounded-full bg-ink text-white">
            <Lock class="size-7" />
          </span>
          <h2 class="text-2xl font-bold">Your private group list is ready</h2>
          <p class="max-w-sm text-muted">Send this link to your group. Only people with the link can open it, and everyone will see the group's results.</p>
          <div class="group-link mt-1 flex w-full max-w-md items-center gap-2 rounded-xl border border-line bg-paper p-1.5 pl-3">
            <span class="flex-1 truncate text-left text-sm">{link}</span>
            <button class="btn sm primary" onClick={copy}>
              {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <div class="mt-2 flex gap-2">
            <a class="btn lg bd" href={'#/g/' + group}>
              <Play /> Open it
            </a>
            <a class="btn lg" href="#/">
              <ArrowLeft /> All lists
            </a>
          </div>
          <p class="muted mt-2 max-w-sm text-xs">This list and all its results are deleted automatically 3 days from now — export the image before then if you want to keep it. This browser keeps the key to close voting or delete it early.</p>
        </div>
      </main>
    );
  }

  const withdraw = async () => {
    if (!pubId || !confirm('Withdraw this list from the Community? It is deleted before anyone reviews it. Your own copy stays under “Your lists”.')) return;
    setWithdrawn('busy');
    try {
      await deleteCommunityPack(pubId, getPubToken(pubId)!);
      forgetPub(pubId);
      setWithdrawn('yes');
    } catch {
      setWithdrawn('err');
    }
  };

  if (pub === 'done' && code && withdrawn === 'yes')
    return (
      <main class="create mx-auto max-w-2xl px-3 pt-6 sm:px-4">
        <div class="card flex flex-col items-center gap-3 py-10 text-center">
          <span class="grid size-16 animate-pop place-items-center rounded-full bg-paper-2 text-muted">
            <Trash2 class="size-7" />
          </span>
          <h2 class="text-2xl font-bold">Withdrawn</h2>
          <p class="max-w-sm text-muted">Your list was deleted from the Community. You can still play it and share its link — that copy is never stored online.</p>
          <div class="mt-2 flex gap-2">
            <a class="btn lg primary" href={'#/l/' + code}>
              <Play /> Play it
            </a>
            <a class="btn lg" href="#/">
              <ArrowLeft /> All lists
            </a>
          </div>
        </div>
      </main>
    );

  if (pub === 'done' && code)
    return (
      <main class="create mx-auto max-w-2xl px-3 pt-6 sm:px-4">
        <div class="card flex flex-col items-center gap-3 py-10 text-center">
          <span class="grid size-16 animate-pop place-items-center rounded-full bg-bdg text-white">
            <Check class="size-8" />
          </span>
          <h2 class="text-2xl font-bold">Submitted to the Community!</h2>
          <p class="max-w-sm text-muted">Your list will appear under Community after a quick review. Meanwhile you can already play it and share the link with friends.</p>
          <div class="mt-2 flex gap-2">
            <a class="btn lg primary" href={'#/l/' + code}>
              <Play /> Play it now
            </a>
            <a class="btn lg" href="#/">
              <ArrowLeft /> All lists
            </a>
          </div>
          {pubId && (
            <p class="muted mt-2 max-w-sm text-xs">
              Changed your mind?{' '}
              <button class="withdraw linkish border-0 bg-transparent p-0 font-semibold text-bdr underline" disabled={withdrawn === 'busy'} onClick={withdraw}>
                {withdrawn === 'busy' ? 'Withdrawing…' : 'Withdraw it'}
              </button>
              . Once it's live, open it and tap Delete — this browser keeps the key.
            </p>
          )}
          {withdrawn === 'err' && <p class="err">That did not work — please try again.</p>}
        </div>
      </main>
    );

  return (
    <main class="create mx-auto max-w-2xl px-3 pt-5 sm:px-4">
      <div class="mb-5 flex items-start gap-3">
        <span class="grid size-12 shrink-0 place-items-center rounded-2xl bg-bdg text-white shadow">{from ? <Pencil /> : <Plus />}</span>
        <div>
          <h1 class="text-2xl leading-tight font-extrabold sm:text-3xl">{from ? 'Edit your tier list' : 'Create your own tier list'}</h1>
          <p class="text-sm text-muted">Biryani spots, cricketers, Bangla bands, campus canteens — anything. Rank it, share the link, or publish it for everyone.</p>
        </div>
      </div>

      <section class="card form">
        <label>
          Title
          <input maxLength={LIMITS.title} value={title} onInput={(e) => setTitle(noEmoji((e.target as HTMLInputElement).value))} placeholder="e.g. Best Kacchi in Dhaka" />
        </label>
        <label>
          Your name <small>(optional — shown as “by …”)</small>
          <input maxLength={LIMITS.by} value={by} onInput={(e) => setBy(noEmoji((e.target as HTMLInputElement).value))} placeholder="e.g. Rafi from Dhaka" />
        </label>
      </section>

      <section class="card mt-4">
        <div class="mb-3 flex items-center justify-between">
          <h2 class="flex items-center gap-2 text-lg font-bold">
            <ListChecks class="size-5 text-bdg" /> Items
          </h2>
          <span class={'rounded-full px-2.5 py-0.5 text-xs font-bold ' + (rows.length >= LIMITS.minItems ? 'bg-bdg text-white' : 'bg-paper-2 text-muted')}>
            {rows.length}/{LIMITS.maxItems} · min {LIMITS.minItems}
          </span>
        </div>
        {rows.length > 0 && (
          <div class="items-ed mb-3 flex flex-col gap-1.5">
            {rows.map((r, i) => (
              <div class="it-row flex items-center gap-2.5 rounded-xl bg-paper/70 p-1.5 pr-1" key={r}>
                <Mono name={r} class="size-9 text-xs" />
                <input
                  class="it-n min-w-0 flex-1 truncate rounded-lg border border-transparent bg-transparent px-1.5 py-1 font-semibold outline-none hover:border-line focus:border-bdg focus:bg-white"
                  defaultValue={r}
                  maxLength={LIMITS.item}
                  aria-label={`Item ${i + 1}`}
                  title="Click to rename"
                  onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), (e.target as HTMLInputElement).blur())}
                  onBlur={(e) => rename(i, e.target as HTMLInputElement)}
                />
                <button class="x" aria-label={'Remove ' + r} onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))}>
                  <X class="size-4" />
                </button>
              </div>
            ))}
          </div>
        )}

        {bulk ? (
          <div class="form">
            <textarea class="field" rows={6} value={bulkText} onInput={(e) => setBulkText((e.target as HTMLTextAreaElement).value)} placeholder={'One item per line, e.g.\nWarfaze\nMiles\nAyub Bachchu'} />
            <div class="flex gap-2">
              <button class="btn primary flex-1" onClick={addBulk}>
                <Plus /> Add items
              </button>
              <button class="btn" onClick={() => setBulk(false)}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            <form class="it-add flex gap-2" onSubmit={addOne}>
              <input class="grow field min-w-0" maxLength={LIMITS.item} value={nn} onInput={(e) => setNn(noEmoji((e.target as HTMLInputElement).value))} placeholder="Add an item and press Enter" />
              <button class="btn primary" disabled={!nn.trim()} aria-label="Add item">
                <Plus />
              </button>
            </form>
            <button class="linkish mt-2 flex items-center gap-1.5 border-0 bg-transparent px-1 py-1 text-sm font-semibold text-bdg" onClick={() => setBulk(true)}>
              <ClipboardList class="size-4" /> Paste many items at once
            </button>
          </>
        )}
      </section>

      <div class="create-actions mt-5 flex flex-col gap-2">
        {!valid && <p class="muted text-center">Still needed: {problems.join(' and ')}.</p>}
        <Opt cls="primary" icon={<Play />} title="Save & play" sub="Just for you — or share the link. Nothing is stored online." disabled={!valid} onClick={play} />
        {hasBackend ? (
          <>
            <Opt
              cls="dark-alt"
              icon={gBusy ? <LoaderCircle class="animate-spin" /> : <Lock />}
              title={gBusy ? 'Creating…' : 'Share with a private group'}
              sub="Only people with the link can see it, you all see the group's results — deleted after 3 days."
              disabled={!valid || gBusy}
              onClick={makeGroup}
            />
            <Opt
              cls="bd"
              icon={pub === 'busy' ? <LoaderCircle class="animate-spin" /> : <Globe />}
              title={pub === 'busy' ? 'Publishing…' : 'Publish to Community'}
              sub="Anyone can find it after a quick review."
              disabled={!valid || pub === 'busy'}
              onClick={publish}
            />
          </>
        ) : (
          <p class="muted text-center">Private groups and Community publishing are coming soon — you can already play and share your list by link.</p>
        )}
        {pub === 'err' && <p class="err">{msg}</p>}
        <p class="muted mt-1 flex items-center justify-center gap-1.5 text-center text-xs">
          <ShieldCheck class="size-3.5" /> Link-only lists are never stored online. Group lists are private. Community lists are reviewed first.
        </p>
      </div>
    </main>
  );
}

function Opt(p: { cls: string; icon: any; title: string; sub: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button class={'btn lg full !justify-start !gap-3 text-left ' + p.cls} disabled={p.disabled} onClick={p.onClick}>
      <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-white/15">{p.icon}</span>
      <span class="flex flex-col">
        <span>{p.title}</span>
        <span class="text-xs font-normal opacity-75">{p.sub}</span>
      </span>
    </button>
  );
}
