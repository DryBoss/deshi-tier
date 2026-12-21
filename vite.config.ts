import { defineConfig, loadEnv, type HtmlTagDescriptor, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** Same rule as siteHost() in src/core.ts: "https://x.com/" → "x.com"; the example placeholder is ignored. */
const siteHost = (v?: string) => {
  const h = (v || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  return h && !/(^|\.)(yourdomain|example)\.(com|org)$/i.test(h) ? h : '';
};

/**
 * Build-time additions to the HTML pages:
 *  • preconnect to Supabase, so the first API call and item images skip the DNS + TLS wait;
 *  • preload the two Latin font files the first screen uses (built file names are hashed);
 *  • on the public page, absolute og:image / og:url / canonical when VITE_SITE_URL is set —
 *    link previews (Facebook, WhatsApp…) need absolute URLs.
 */
function headExtras(env: Record<string, string>): Plugin {
  const sb = (env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  const site = siteHost(env.VITE_SITE_URL);
  let base = '/';
  return {
    name: 'deshi-head-extras',
    configResolved(c) {
      base = c.base;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const tags: HtmlTagDescriptor[] = [];
        if (/^https:\/\/[^/]+$/.test(sb)) tags.push({ tag: 'link', attrs: { rel: 'preconnect', href: sb, crossorigin: true }, injectTo: 'head' });
        for (const f of Object.keys(ctx.bundle || {}))
          if (/(^|\/)(inter|bricolage-grotesque)-latin-wght-normal-[\w-]+\.woff2$/.test(f))
            tags.push({ tag: 'link', attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: base + f, crossorigin: true }, injectTo: 'head' });
        if (site && !ctx.path.includes('/admin/')) {
          html = html.replace('property="og:image" content="/og.jpg"', `property="og:image" content="https://${site}/og.jpg"`);
          tags.push(
            { tag: 'meta', attrs: { property: 'og:url', content: `https://${site}/` }, injectTo: 'head' },
            { tag: 'link', attrs: { rel: 'canonical', href: `https://${site}/` }, injectTo: 'head' },
          );
        }
        return { html, tags };
      },
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [preact(), tailwindcss(), headExtras(loadEnv(mode, r('.'), 'VITE_'))],
  build: {
    target: 'es2020',
    rollupOptions: {
      // Two separate entry points: the public app never ships supabase-js.
      input: { main: r('./index.html'), admin: r('./admin/index.html') },
    },
  },
}));
