// localStorage persistence (no state library).
import { emptyBoard, isCustom, TIER_KEYS, ZONES, type Board, type Item } from './core';

const K = 'dt1:';
type Saved = { b: Board; c: Item[] };

function get<T>(k: string): T | null {
  try {
    const v = localStorage.getItem(K + k);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}
function set(k: string, v: unknown) {
  try {
    localStorage.setItem(K + k, JSON.stringify(v));
  } catch {
    /* quota or private mode – ignore */
  }
}

export const loadState = (pack: string) => get<Saved>('p:' + pack);
export function saveState(pack: string, s: Saved) {
  set('p:' + pack, s);
  // tiny progress index so the menu can show 1000 packs without reading 1000 keys
  const r = TIER_KEYS.reduce((a, k) => a + s.b[k].length, 0);
  const prog = getProgress();
  prog[pack] = [r, r + s.b.pool.length];
  set('prog', prog);
}

/** packId → [ranked, total] */
export const getProgress = () => get<Record<string, [number, number]>>('prog') || {};

/** Lists this browser created: share codes, newest first. */
export const getMine = () => get<string[]>('mine') || [];
export const saveMine = (code: string, replaces?: string) =>
  set('mine', [code, ...getMine().filter((c) => c !== code && c !== replaces)].slice(0, 100));
export const removeMine = (code: string) => set('mine', getMine().filter((c) => c !== code));

/** Max `n` actions per day per browser for a given key. */
export function takeQuota(key: string, n: number): boolean {
  const day = new Date().toISOString().slice(0, 10);
  const q = get<{ d: string; n: number }>('q:' + key);
  const used = q && q.d === day ? q.n : 0;
  if (used >= n) return false;
  set('q:' + key, { d: day, n: used + 1 });
  return true;
}
/** Give back one use after the action failed, so a network error doesn't cost a turn. */
export function refundQuota(key: string) {
  const q = get<{ d: string; n: number }>('q:' + key);
  if (q && q.n > 0) set('q:' + key, { d: q.d, n: q.n - 1 });
}

/** The name a creator last used for "by …", remembered for the next list. */
export const getAuthor = () => get<string>('by') || '';
export const saveAuthor = (by: string) => set('by', by);

/** Private groups this browser created or opened: newest first. Expired ones are dropped. */
export type GroupRef = { id: string; n: string; exp?: number };
export const getGroups = () => (get<GroupRef[]>('groups') || []).filter((g) => !g.exp || g.exp > Date.now());
export const saveGroup = (g: GroupRef) => set('groups', [g, ...getGroups().filter((x) => x.id !== g.id)].slice(0, 100));
export const forgetGroup = (id: string) => {
  set('groups', getGroups().filter((x) => x.id !== id));
  const t = get<Record<string, string>>('gt') || {};
  delete t[id];
  set('gt', t);
};
/** The creator's secret control token, kept only in their browser. */
export const getGroupToken = (id: string) => (get<Record<string, string>>('gt') || {})[id];
export const saveGroupToken = (id: string, token: string) => set('gt', { ...(get<Record<string, string>>('gt') || {}), [id]: token });

/** Community lists this browser published: their secret delete keys, by pack id. */
export const getPubToken = (id: string) => (get<Record<string, string>>('pt') || {})[id];
export const savePubToken = (id: string, token: string) => set('pt', { ...(get<Record<string, string>>('pt') || {}), [id]: token });
export const forgetPub = (id: string) => {
  const t = get<Record<string, string>>('pt') || {};
  delete t[id];
  set('pt', t);
};

/** Lists this browser already reported (the database also counts each network only once). */
export const hasReported = (pack: string) => !!get<number>('r:' + pack);
export const markReported = (pack: string) => set('r:' + pack, Date.now());

export const getRecent = () => get<string[]>('recent') || [];
export const pushRecent = (pack: string) => set('recent', [pack, ...getRecent().filter((p) => p !== pack)].slice(0, 12));

export const hasVoted = (pack: string) => !!get<number>('v:' + pack);
export const markVoted = (pack: string) => set('v:' + pack, Date.now());

/** Make a saved board consistent with the current item list. */
export function reconcile(saved: Board | null | undefined, items: Item[]): Board {
  const ids = new Set(items.map((i) => i.id));
  const b = emptyBoard();
  const seen = new Set<string>();
  if (saved)
    for (const z of ZONES)
      for (const id of saved[z] || [])
        if (ids.has(id) && !seen.has(id)) {
          b[z].push(id);
          seen.add(id);
        }
  for (const i of items) if (!seen.has(i.id)) b.pool.push(i.id);
  return b;
}

export const newCustomId = () => 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
export { isCustom };
