# Thunderclap Feedback

Website feedback tool in the Thunderclap brand: paste a URL, click anywhere on the live
site to pin a comment, share one link with the client, and resolve threads as you ship.

Built with **Astro 7** (server output) on **Cloudflare Workers**, with **D1** for data.
UI is plain `.astro` components + vanilla JS modules (no front-end framework).

## How it works

```
Team / client browser
 ├─ App origin (feedback.thethunderclap.com)      Astro pages + /api/*  →  D1
 │    └─ <iframe> ───────────────────────────────┐
 └─ Proxy origin (…workers.dev)  /p/{canvas}/{path}
        Worker fetches the real page, HTMLRewriter injects:
          • <base href>  → CSS/JS/images load straight from the real site
          • a small shim  → history/pushState stay inside the proxy
          • overlay.js    → pins, click-to-comment, composer (Shadow DOM)
        overlay ⇄ review UI talk via postMessage (origins checked both ways)
```

- Pins anchor to a CSS selector + % offset inside the clicked element, so they follow
  the element across scroll and Desktop / Tablet / Mobile widths. If the element is gone,
  they fall back to page coordinates (shown dashed).
- Team members sign up with an allowed email domain. Clients never need an account:
  the share link (`/s/{token}`) lets them read and comment with just their name.
  Only the team can resolve or delete.
- **Text changes:** in Comment mode, select any text on the page to suggest new copy.
  The thread shows the original (struck through) and the suggestion, with "Copy new text".
- **@mentions:** type `@` in a comment or reply to pick a team member or client by name.
- **Comment popup:** attach files, add labels and choose Public or Private before posting (labels and private are
  team only). Clicking outside closes it and keeps what was typed for the next popup on that page.
- **Editing:** team members can reword their own comments. An "(edited)" mark shows, and the old text goes in the activity log.
- **Comment links:** opening a comment puts `?comment=12` in the address bar; copy it to link straight to that comment.
- **Page groups:** the sidebar groups comments by page with a count for each. The page on screen comes first.
- **Any screen width:** drag the edges of the site, type a width, or pick a breakpoint or device. Widths beyond
  your screen are scaled to fit. A comment is filed as Desktop from 992px, Tablet from 768px, Mobile below that.
- **Finish review:** clients click "Finish review" on the share link when they're done.
  The team gets one email summary and a "Client reviews" list on the canvas.
- **Project folders:** group canvases by project; each canvas sits in at most one folder.
- **Comment workflow:** Active, In Progress, Client input, In Review, Resolved, plus a High/Medium/Low
  priority. The team sets both; clients can see them.
- **Screenshots** dim the page and outline the exact element or text a comment is about.
- **Comment left on:** page, browser, OS and screen size of each comment (team only).
- **Activity log:** every comment lists who changed its status, priority, assignee, visibility, labels or text, and
  when. Clients see only created, status, priority and label entries.
- **Excel export:** download all comments, or just the filtered list, as .xlsx, with the screenshot and up to
  three attached images per comment inside the rows (can be switched off).
- **Password reset:** "Forgot password?" on the login page emails a one-time link (1 hour).

## Project layout

```
src/
  middleware.js              session lookup, CSRF origin check, proxy-origin lockdown
  lib/                       util, auth (PBKDF2 + D1 sessions), access, threads, origins
  pages/
    index.astro              landing page
    login.astro, signup.astro
    app/index.astro          canvases dashboard
    app/c/[id].astro         team review workspace
    s/[token].astro          client share link
    p/[id]/[...path].js      site proxy
    api/…                    JSON API (auth, canvases, threads, comments)
  components/Review.astro    review workspace UI (shared by team + client)
  scripts/                   browser JS: dashboard.js, review.js, overlay.js, ui.js
  styles/global.css          Thunderclap tokens (#0f1518, #abe5b1, DM Sans / DM Mono)
migrations/0001_init.sql     D1 schema
```

## Live

- App: https://thunderclap-feedback.ashish-jangra.workers.dev
- Repo: https://github.com/ashishjangra-ui/thunderclap-feedback

## Run locally (any machine)

Needs Node 24 (see `.nvmrc`) and git.

```powershell
git clone https://github.com/ashishjangra-ui/thunderclap-feedback.git
cd thunderclap-feedback
npm install
copy .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

Open http://localhost:4321, sign up with an `@thethunderclap.com` email, create a canvas.
`.dev.vars` serves reviewed sites from `http://proxy.localhost:4321` so local dev mirrors
production's two-origin isolation.

## Deploy to Cloudflare

1. Log in and create the database, then paste the printed `database_id` into `wrangler.jsonc`:
   ```powershell
   npx wrangler login
   npx wrangler d1 create thunderclap-feedback
   ```
2. Turn on R2 once in the Cloudflare dashboard (R2 Object Storage → Enable; free tier: 10 GB),
   then create the bucket that holds screenshots and attachments:
   ```powershell
   npx wrangler r2 bucket create thunderclap-feedback-files
   ```
3. Apply the schema to the remote database:
   ```powershell
   npm run db:migrate:remote
   ```
4. Deploy (builds once, deploys two Workers from the same code and database):
   ```powershell
   npm run deploy
   ```
   - App: `https://thunderclap-feedback.ashish-jangra.workers.dev`
   - Proxy: `https://thunderclap-feedback-proxy.ashish-jangra.workers.dev` (only serves `/p/…`)
5. Optional custom domain for the app: uncomment `routes` in `wrangler.jsonc`
   (e.g. `feedback.thethunderclap.com`), set `APP_ORIGIN` to it, and run `npm run deploy:app`
   then `npm run deploy:proxy`. Keep the proxy on workers.dev.

### Where data lives

| What | Where |
| --- | --- |
| Accounts, canvases, comments, statuses, labels | D1 database `thunderclap-feedback` |
| Screenshots and attached images / PDFs | R2 bucket `thunderclap-feedback-files`, one folder per canvas → thread |
| File index and permissions | D1 table `attachments` (files are only served through `/api/files/:id`, which checks team login or the share link) |

Screenshots are taken in the reviewer's browser when they drop a pin (html2canvas, viewport + pin),
uploaded as WebP, and shown in the list, the comment and a full-size viewer. Attachments: PNG, JPG,
GIF, WebP or PDF, up to 10 MB each and 10 per comment; the server checks the file bytes, not just
the name. Deleting a comment or thread deletes its files from R2 too.

### Team access

Anyone can sign up. What they see depends on the `team_members` table:

- **On the list:** the shared team workspace. Every team canvas, the team people pickers, shared labels.
- **Not on the list:** a private workspace with only the canvases they create themselves. They can't
  see or open team canvases (those return 404), and the team doesn't see theirs.
- **Clients** never need an account: they use the canvas share link.

Removing an email takes away team access at once, even for someone already signed in.

```bash
# give someone team access (lowercase email)
npx wrangler d1 execute DB --remote --command "INSERT INTO team_members (email, created_at) VALUES ('name@thethunderclap.com', 0)"
# take it away
npx wrangler d1 execute DB --remote --command "DELETE FROM team_members WHERE email = 'name@thethunderclap.com'"
```

The Ideas board has its own list, `idea_members`, managed the same way.

### Email (password reset + "Finish review" summaries)

Email goes through [Resend](https://resend.com). Verify a sending domain there, create an API key, then:

```bash
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put EMAIL_FROM   # e.g. Thunderclap Feedback <feedback@thethunderclap.com>
```

Until both are set, "Forgot password?" says reset emails aren't set up, and finished reviews
still show in the app (just without the email). In `npm run dev`, emails print to the terminal.

### Auto-deploy from GitHub

`.github/workflows/deploy.yml` applies migrations and deploys both Workers on every push to
`main`. It skips (with a warning) until you add two repository secrets under
**Settings → Secrets and variables → Actions**:

- `CLOUDFLARE_ACCOUNT_ID`: shown on the Cloudflare dashboard (Workers & Pages → right sidebar).
- `CLOUDFLARE_API_TOKEN`: create at dash.cloudflare.com/profile/api-tokens from the
  "Edit Cloudflare Workers" template, and add **Account → D1 → Edit**.

After that, the workflow is: edit → commit → push → live. `npm run deploy` still works by hand.

Without `APP_ORIGIN`/`PROXY_ORIGIN`, everything runs on one origin and proxied sites are
locked in a strict sandbox. That is safe, but some third-party widgets on reviewed sites
(HubSpot forms, chat bubbles, anything using storage) won't work.

## Security notes

- Reviewed sites never run on the app origin. In isolated mode they live on a separate
  site (`workers.dev` is on the Public Suffix List, so it can't set cookies for your domain);
  in fallback mode they run in an opaque-origin sandbox.
- The proxy only fetches the canvas's own host, rejects private/local addresses, and is only
  frameable by the app (`frame-ancestors`).
- Session cookies are `HttpOnly`, `SameSite=Lax`; D1 stores only a SHA-256 of the token.
- Every state-changing API call must carry the app's own `Origin`.

## Ideas for next steps

- Email/Slack notifications on new client comments (Cloudflare Queues + a mail provider).
- Screenshot attachments per comment (R2).
- Real-time updates via Durable Objects instead of 20-second polling.
- Login-protected staging sites (pass basic-auth credentials per canvas).
