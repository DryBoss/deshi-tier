# Deshi Tier — Rank anything, the deshi way

Mobile-first tier list maker for Bangladesh: rank anything (food, cricket, dramas, bands, campus life), compare with what Bangladesh thinks, and share the image.
English-only UI. Preact + Vite + TypeScript + Tailwind CSS v4, Lucide icons, and self-hosted Inter and Bricolage Grotesque fonts.
Drag-and-drop and image export are written in plain code, with no extra libraries.

**Lightweight where it matters, in the database and the traffic it serves:** the pack list is one cached request, each pack is one request, votes go through tiny RPCs on fixed-size counter rows, and user-made lists live entirely in their share link. All static assets (JS, CSS, fonts) have hashed filenames and are cached immutably, so returning visitors download nothing again. The public page loads about 44 KB of gzipped JS and CSS; supabase-js and the admin's styles are only loaded on `/admin/`.

```bash
npm install
npm run dev        # http://localhost:5173  (admin: /admin/)
npm run build      # → dist/
```

The app works **with no backend**. Packs come from `public/packs/*.json`. The *Compare with BD*, *Suggest*, group and publishing features show a "coming soon" message until Supabase is configured.

## Features
- **Menu screen** (`#/`) built for 100–1000+ packs. The pack list is one tiny fetch (paged from Supabase 1000 rows at a time): official lists in the admin's order, then community lists, newest first. It has search, filters (all / new / in progress / done), a progress badge on each card, a "continue" row, and shows 60 cards at a time.
- **Random**: on the menu, and as "Next" on every pack. It picks packs you haven't touched first, then unfinished ones.
- **Shareable links**: `#/p/<id>` is your list and `#/p/<id>/bd` is the community list. These are hash routes, so they work on any static host.
- **Community tier lists (user-made)**: anyone can create a list (title, optional name, 5–50 items, bulk paste, rename items in place). Creating, playing and sharing it costs **zero database calls**: the whole list is encoded in its link (`#/l/<code>`), and lists you make or open appear under "Your lists" (remove them with ×). **Publish to Community** is one RPC call (`submit_community_pack`) that stores the list as *pending*. An admin approves it (it then appears under Community and gets votes) or rejects it (it is deleted). The pending queue is capped at 500. The browser that published a list keeps a secret key, so its creator can **withdraw** it right after publishing or **delete** it later from the list's page ("You published this list → Delete").
- **Private group lists** (`#/g/<secret-id>`): on the Create page, "Share with a private group" stores the list as *private*. It needs no review and never appears in the menu or search. Anyone with the link can rank it and see **the group's ranking** and "You vs. the group". The creator's browser keeps a secret key to close/reopen voting or delete the list. **Every group list is deleted 3 days after it's created**, no matter what. It stops working the moment it expires, the app shows a countdown, and an hourly job removes the rows.
- **Bangladesh's Ranking** (`#/p/<id>/bd`): each item is placed at its average Bangladesh tier, with the % of people who chose that exact tier, and "Split" marks controversial items. It can be exported as an image.
- Only the pack you open is fetched.
- **Tap-to-move**: tap an item, then tap a tier row or use the S/A/B/C/D bar at the bottom.
- **Drag**: mouse drag on desktop. On touch, long-press (~250 ms) and then drag; a quick swipe still scrolls the page. A marker shows exactly where the item will land, and the page scrolls while you hold an item near the top or bottom edge.
- **Keyboard**: Tab to an item and press **S A B C D** (or 1–5) to rank it, **U** (or 0) to unrank it. Enter picks an item up for the move bar; Esc lets go. Focus follows the item, and screen readers hear each move.
- Auto-save to `localStorage` for each pack. Shuffle and Reset buttons.
- "Missing something?" adds your own items, with an optional image that is compressed on the device. These items are local only.
- **Canvas 2D export** in Feed 1:1, Feed 4:5 and Story 9:16, with a watermark. Titles shrink and wrap to fit; items without a picture become large name cards so they stay readable on a phone. Download, or use the native Share sheet on phones.
- **You vs. Bangladesh**: your vote is sent once per pack. You get an agreement score %, the "hot take" line, and the score can go on the exported image.
- Suggestion form (max 10 per day per browser), sent to the `pending` queue.
- **Report a list**: the flag button on official and community lists opens a one-tap "Report" dialog. Reports are anonymous and only counted, with no reason or text stored, and one count per network per list per day. Nothing is hidden or deleted automatically: the admin checks reported lists and decides.
- **`/admin/` dashboard** (Supabase email/password login, limited to user ids in the `admins` table). It has an overview with live stats, your most-voted lists and a **Health** panel (is abuse protection working, is the cleanup job scheduled); a review queue for community lists (pages of 20, Publish / Edit / Reject, bulk publish or reject); suggestions with one-click "add to list"; a tier list editor: create lists with pasted items, inline rename, paste many items, reorder, image upload, and per-item vote counts. Its **Reported** tab (⚑) lists every reported list, most reports first, with the count on each; open one to fix items, **Delete** it, or **Clear reports** if it's fine. The Overview counts reported lists under "Needs your attention".

## Supabase setup
1. Create a project and run, in order, in the SQL editor: `supabase/migrations/0001_init.sql`, `0002_community_lists.sql`, `0003_private_groups.sql`, `0004_admin_stats.sql`, `0005_hardening.sql`, `0006_reports.sql`. If 0003 reports that pg_cron isn't available, enable **pg_cron** under Database → Extensions and run the `cron.schedule(...)` line from the notice. That line schedules the hourly cleanup.
2. Seed the packs by running `supabase/seed.sql`. You can regenerate it from the JSON with `npm run seed`.
3. Authentication → Users → add your admin user (email + password). Then run:
   `insert into public.admins (user_id) values ('<your-user-uuid>');`
   Also turn off public sign-ups (Auth → Providers → Email → disable "Allow new users to sign up").
4. Copy `.env.example` to `.env` and fill in the URL and anon (or publishable) key. Set `VITE_SITE_URL` to your domain (e.g. `deshitier.com`, no `https://`): it is the watermark on exported images and makes link previews work. Without it, the watermark shows whatever domain the site is opened on.
5. Open `/admin/` → Overview → **Health**. Both lines should be green.

When Supabase is configured, packs and items load from the database. The static JSON stays as an offline fallback.

### Updating a site that is already live
Migrations 0001–0004 are already applied on an existing project. **Run `0005_hardening.sql`, then deploy the new build right away**: from 0005 on, suggestions go through the `submit_suggestion()` RPC instead of a direct table insert, so an old build can't send suggestions after the migration, and a new build can't send them before it. Everything else keeps working in either order, except reordering in the admin, which also needs 0005 (the admin Overview tells you if it hasn't been run). 0005 is safe to run twice.

**Then run `0006_reports.sql`** (it needs 0005). It adds report counts and creator deletion. The new build works on a database without 0006 (publishing falls back, and the admin's Health panel says the migration is missing), but reports can't be sent until it runs. 0006 is safe to run twice.

Afterwards, in `/admin/`:
- **Overview → Health** should show your own public IP and a scheduled cleanup job. If the job isn't scheduled, follow the instructions shown there, and run `select public.purge_stale_groups();` once to clear any expired groups that piled up.
- **Suggestions**: before 0005, anyone could add suggestions without limit. If spam is waiting (the box counts as full at 2,000), use "Select all" → Reject.

### Security notes
- Anonymous users can only: read live packs, items and counts; open a private group by its exact secret id; and call these RPCs: `submit_pack_ranking`, `submit_community_pack`, `create_group_pack`, `group_owner_action` and `delete_community_pack` (each with the creator's secret key; only its SHA-256 hash is stored), `submit_suggestion` and `submit_report`. Only admins can read report counts. Every RPC validates its input. No table accepts direct writes from anonymous users.
- **Rate limits per network** (from 0005). The database reads the visitor's address only from Cloudflare's `cf-connecting-ip` header, which Cloudflare sets and clients can't forge. `x-forwarded-for` and `x-real-ip` are ignored, because a client can forge them. IPv6 is grouped by /64. Requests without the header are never limited, so a header problem can't block everyone. **Check it once:** the admin Overview → Health line "Rate limits see your network as …" should show your own public IP (search "what is my IP" to compare).

  | Action | Per network | Site-wide |
  | --- | --- | --- |
  | Rank a list (vote) | 200 real votes per list per hour (extra ones are ignored quietly) | — |
  | Publish to Community | 20 per hour | 500 waiting for review |
  | Create a private group | 60 per hour | 1,000 per hour, 10,000 alive at once |
  | Suggestion | 30 per hour | 2,000 waiting |
  | Report a list | 30 per hour; one per list per day | — |

  The per-network limits are generous on purpose: whole campuses and mobile carriers in Bangladesh share one public address. Browsers also have their own daily limits (3 publishes, 5 groups, 10 suggestions). The site-wide group caps keep a flood of group lists from filling a free-tier database (a full group is about 10 KB, so at most about 100 MB). The trade-off: someone with many addresses could fill the cap and block new groups until theirs expire. If that happens, delete recent groups nobody has voted on:
  ```sql
  delete from public.packs p
  where p.status = 'private' and p.created_at > now() - interval '12 hours'
    and not exists (select 1 from public.items i join public.item_tier_counts t on t.item_id = i.id where i.pack_id = p.id);
  ```
  To change a limit, edit the number in the matching function in `0005_hardening.sql` (the group cap is `group_cap()`) and run that function again.
- **Privacy**: only a salted hash of the network address is stored, never the address itself, and each rate-limit row is deleted when its window ends (an hour, or a day for the one-report-per-list rule). Reports store only a count per list (`pack_reports`: list id and number), nothing about who reported. Rankings themselves are anonymous counters.
- Double-voting is still only *fully* blocked per browser (`localStorage`). The network limit stops a script from adding thousands of votes, but a determined person with many addresses can still inflate counts. If that matters, add Supabase Anonymous Auth with a `votes(user_id, pack_id)` uniqueness check.
- `public/_headers` (Netlify, Cloudflare Pages) and `vercel.json` (Vercel) send a Content-Security-Policy and other security headers. If you add a third-party script, font or analytics service, add its domain to the CSP in both files. Cloudflare Web Analytics is already allowed.

## Content
The site ships with **no tier lists**. Add your own in one of two ways:
- **With Supabase (recommended):** log in at `/admin/` → Tier lists → New tier list, then add items and upload images. Changes are live immediately, so add items when you create a list: a live list with no items shows visitors an empty page (the Overview flags these).
- **Without a backend:** add `{"id":"games","n":"Street Games"}` to `public/packs/index.json` and create `public/packs/games.json` as `{"id":"games","n":"Street Games","i":[{"id":"g1","n":"Kanamachi","img":"g1.webp"}]}`. Item ids must be unique across all packs. Put images (128–160 px WebP) in `public/img/`, and give a changed image a new file name (they are cached for a week). Items without an image get a colored initials badge. `npm run seed` turns these files into `supabase/seed.sql` if you move to Supabase later.

### Images
Every image is prepared in the browser before it is stored. The photo's rotation is applied, it is center-cropped to a square, scaled down in halving steps (sharp in every browser, Safari included), and encoded as WebP. Quality is lowered only as far as needed to stay under the size budget. Admin uploads are 160×160 and usually 4–12 KB; they go to the `item-images` bucket with a one-year cache and a unique name, and replaced or deleted images are removed from storage. Your own local items are 128×128 and stay on your device. Where a browser can't encode WebP, it falls back to JPEG on a white background.

## Deploy
Static hosting (Cloudflare Pages, Netlify or Vercel): build with `npm run build`, output folder `dist`.
`public/_headers` and `vercel.json` set immutable caching for hashed assets, plus the security headers above.
The build adds a preconnect to Supabase and preloads the two fonts the first screen uses. With `VITE_SITE_URL` set, it also writes absolute `og:image`, `og:url` and canonical URLs into the page, so links shared on Facebook, Messenger and WhatsApp show the preview card (`public/og.jpg`).
