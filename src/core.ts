// Tiers are hardcoded: never stored in the DB or sent over the network.
export type TierKey = 'S' | 'A' | 'B' | 'C' | 'D';
export type Zone = TierKey | 'pool';
export type Board = Record<Zone, string[]>;
/**
 * src: 'community' for user-made lists · local: lives only in a share link ·
 * group: private group list (secret link, group-only results) · closed: group voting stopped
 */
export type Pack = { id: string; n: string; src?: 'official' | 'community'; by?: string; local?: 1; group?: 1; closed?: boolean; expires?: number };

/** Who the "community" results belong to: all of Bangladesh, or one private group. */
export type Who = { name: string; Poss: string; poss: string; short: string };
export const BD: Who = { name: 'Bangladesh', Poss: "Bangladesh's", poss: "Bangladesh's", short: 'BD' };
export const GROUP: Who = { name: 'the group', Poss: "The group's", poss: "the group's", short: 'Group' };
export type Item = { id: string; n: string; img?: string };

export const TIERS: { k: TierKey; c: string }[] = [
  { k: 'S', c: '#ff5a5f' },
  { k: 'A', c: '#ff9f1c' },
  { k: 'B', c: '#ffd23f' },
  { k: 'C', c: '#3bceac' },
  { k: 'D', c: '#8b9cff' },
];
export const TIER_KEYS = TIERS.map((t) => t.k);
export const ZONES: Zone[] = [...TIER_KEYS, 'pool'];
export const tierColor = (k: TierKey) => TIERS.find((t) => t.k === k)!.c;

export const emptyBoard = (): Board => ({ S: [], A: [], B: [], C: [], D: [], pool: [] });

export const FONT = '"Inter Variable", system-ui, -apple-system, "Segoe UI", sans-serif';
export const DISPLAY_FONT = '"Bricolage Grotesque Variable", "Inter Variable", system-ui, sans-serif';
/** Domain shown as the watermark on exported images ("example.com", no protocol). */
export const SITE: string = siteHost(import.meta.env.VITE_SITE_URL) || location.host;
/** Normalise a configured site URL; placeholder values from the example env are ignored. */
export function siteHost(v: string | undefined) {
  const h = (v || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return h && !/(^|\.)(yourdomain|example)\.(com|org)$/i.test(h) ? h : '';
}
export const APP_TITLE = 'Deshi Tier';

/** Format a count with thousands separators */
export const num = (v: number) => v.toLocaleString('en-US');
/** "1 vote", "1,204 votes" */
export const plural = (v: number, word: string) => `${num(v)} ${word}${v === 1 ? '' : 's'}`;

/** Up to two initials for a monogram badge: "Kacchi Bhai" → "KB", "Ittadi" → "IT". */
export function initials(name: string) {
  const words = name.replace(/\(.*?\)/g, ' ').match(/[\p{L}\p{N}]+/gu) || ['?'];
  const w = words.filter((x) => !/^(the|of|and|a|an|in|by)$/i.test(x));
  const use = w.length ? w : words;
  return (use.length > 1 ? use[0][0] + use[1][0] : use[0].slice(0, 2)).toUpperCase();
}

const MONO = ['#006a4e', '#c2410c', '#7c3aed', '#0e7490', '#b91c1c', '#4d7c0f', '#a16207', '#be185d', '#1d4ed8', '#57534e'];
/** A stable color per name, so the same item always gets the same badge. */
export function monoColor(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return MONO[Math.abs(h) % MONO.length];
}

/** "2 days 5 hours", "3 hours", "12 minutes" until a timestamp (ms). */
export function timeLeft(until: number) {
  const m = Math.max(0, Math.round((until - Date.now()) / 60000));
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  const p = (n: number, u: string) => `${n} ${u}${n === 1 ? '' : 's'}`;
  if (d) return h ? `${p(d, 'day')} ${p(h, 'hour')}` : p(d, 'day');
  if (h) return p(h, 'hour');
  return p(Math.max(1, m), 'minute');
}

export const isCustom = (id: string) => id.startsWith('u_');

export function shuffle<T>(a: T[]): T[] {
  const r = a.slice();
  for (let i = r.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}
