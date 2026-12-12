# Site and console flows: header and footer, content pages, setup guide, offline, install, Agent Console states

> Owner: ux-designer-apple-hig (Wren). Date: 2026-12-10. Status: draft for the project lead (Wave 1, task 6), revised in the Wave 2 fix round after Sable's review (accepted with changes). Changes: 4-item header and phone menu (2.1, 2.3), step numbers (3), setup guide variables and `noindex` (0, 5), install and update keys (6.2), console list and chat layout (8.2, 8.3), diff rendering (8.5, 8.7), warning wording (8.5, 8.6), availability strings (7.3).
> Inputs: `CLAUDE.md`, `docs/decisions.md` (D1 to D14), `docs/specs/auth-flow.md`, `docs/04-agent-console.md`, `docs/03-architecture.md` section 6 (environment variables), `docs/06-security.md` section 4 (console order; TOTP retired by D14), `.env.example`, `knowledge/ux-designer-apple-hig/`.
> **Revised 2026-12-12 for D14:** `super_admin` no longer uses an authenticator (TOTP). The console order is Log in, console password, agents. *Superseded by D15 (2026-12-12): there is no console password; the order is now Log in, then the console opens by itself.* TOTP rows, strings and checks below are marked RETIRED (D14, 2026-12-12) or rewritten; to turn TOTP back on, see D14 in `docs/decisions.md`.
> **Spanish status: every ES string in this file is a draft pending Maria's approval** (`_meta.es_status = "pending-maria"`). Spanish uses "usted", like the existing `es.json`.
> Visual styling is Sable's. Build is Piper's (pages, header, footer, service worker) and Linus's (console UI and function codes). Strings live in `src/i18n/en.json` and `src/i18n/es.json` with the exact keys in section 11.

## 0. Read first: decisions, assumptions and things I could not confirm

1. **Variable names are the ones in `.env.example`** (decided in the Wave 2 fix round; the first draft used `CONSOLE_SESSION_SECRET`, which is no longer in the file). The guide uses `CONSOLE_COOKIE_SECRET`, `CONSOLE_ENABLED` (must be exactly `true`), `JOB_SIGNING_SECRET`, `ANTHROPIC_API_KEY` and `GITHUB_TOKEN` (both optional: the console is read-only without them) and `CONSOLE_DAILY_BUDGET_CENTS` (optional, default 150). The names are literal markup in the guide, not in the string catalog, so a rename is a one-line change.
2. **Limits that have no variable.** The documented limits (5 approvals a day, deploy warning from 15 and block at 18 a month, token backstop) live in Blobs counters with fixed defaults. Only `CONSOLE_DAILY_BUDGET_CENTS` (and `CONSOLE_DAILY_TOKEN_BACKSTOP`, not shown in the guide) is a variable. The deploy limit shown in the counters is 18, and the warning starts at 15.
3. **Scopes follow `.env.example`.** `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` are **Builds and Functions**, all contexts (Functions build a per-request client with the same two values, D6). Secrets are Functions only, Production context only.
4. **The `/guide/` page is public** (it is linked from the footer and Resources for everyone). It shows only variable **names**, never values, and a SQL statement with a placeholder id. That tells a stranger how the system is wired, so it carries `<meta name="robots" content="noindex">` (decided in the Wave 2 fix round; section 5.6) and Argus reviews it. If Argus wants it gated, the page moves behind `super_admin` and the header link follows the same cosmetic rule as Agents.
5. **`/console/` returns `503 disabled` before any login check** (guard step 1, `docs/04-agent-console.md` section 3). So a signed-out stranger can see the "disabled" state. Its copy is therefore neutral (it never says "Agent Console" and never names `CONSOLE_ENABLED`).
6. **Claims I need Marco to confirm** (all in `how.*`): "we check your ID and background" and "set up payouts with Stripe" (pro onboarding, `docs/01-business-model.md`); "no lead fees; CleanConnect earns a share of each completed booking"; "you see the full price, fees included, before you pay". I did not state any fee percentage or any pay amount.
7. **No pro application page exists.** The "How it works" pros column has no sign-up button. It says applications are not open on this page yet and points to support (`how.pros.notOpen`). Wave 3 replaces this.
8. **Sources not verified live.** Supabase dashboard menu names ("Authentication", "URL Configuration", "Sign In / Providers") and Netlify menu names ("Site configuration", "Environment variables", "Trigger deploy") come from memory and the linked docs. The dashboards rename things. Vera (Supabase) and Nell (Netlify) should click through the guide once before launch. The `mcp-api.netlify.app` description is my guess (I could not confirm what it is): the lead should correct `res.link.mcp.desc`.
9. **Terms and Privacy pages do not exist yet**, so the footer has no legal links. Add them when the pages exist (`auth.*` strings already take `{terms}` and `{privacy}`).

## 1. Routes and page map

| Route | Page | Audience | Notes |
|---|---|---|---|
| `/` | Home | Everyone | Exists. Gets the new header and footer |
| `/pros/` | Find pros | Everyone | **Placeholder** (section 9). Final copy in Wave 3 |
| `/services/` | Services | Everyone | **Placeholder** (section 9). Final copy in Wave 3 |
| `/how-it-works/` | How it works | Everyone | Section 3 |
| `/resources/` | Resources | Everyone | Section 4 |
| `/guide/` | Setup guide | The project lead | Section 5. `noindex`. Linked from the footer and Resources, not from the header |
| `/console/` | Agent Console | `super_admin` signed in (`aal1` is enough since D14); no console password since D15, the console signs in by itself | Section 8. Header link is cosmetic |
| `/offline.html` | Offline page | Everyone | Section 6.1. Served by the service worker |
| `/book/`, `/bookings/`, `/account/`, `/auth/*` | Existing | | Get the same header and footer |

## 2. Global header and footer (every page)

### 2.1 Header

Purpose: let anyone reach the main areas from anywhere, and show who is signed in. It is **not** the app tab bar. Customer tabs (Home, Book, Bookings, Account) arrive with the app shell and sit at the bottom on phones; the header stays above the content on every page. Both can coexist: the header links to the public areas, the tab bar to the signed-in app areas.

Order, left to right on desktop (about 48rem and wider; 64rem and wider in Spanish):

1. Logo link to `/`. Its accessible name is its visible text (`common.appName`, "CleanConnect"), with the "C" mark `aria-hidden`. No `aria-label` on the shared header (it passes label-in-name by construction, and a hidden label could drift from the visible word). `nav.home` ("CleanConnect home") stays only where Piper already uses it as an `aria-label` that starts with the visible word: the console header.
2. **Find pros** `/pros/` (`nav.pros`)
3. **Services** `/services/` (`nav.services`)
4. **How it works** `/how-it-works/` (`nav.howItWorks`)
5. **Resources** `/resources/` (`nav.resources`)
6. **Agents** `/console/` (`nav.agents`), **only for `super_admin`**, added by script after Resources.
7. Language toggle (existing `common.language.*`).
8. Auth slot, a **ghost link** (plain text link, no fill, no border): **Log in** (`nav.login`, to `/auth/login/`) when signed out; **Your account** (`nav.account`, to `/account/`) when signed in. The wording "Log in" matches the auth screens (`auth.login.title`, `auth.login.submit`), so the link, the page title and the button all say the same thing (voice control).

Four items, not five: **Guide is not in the header** (`nav.guide` stays in the footer and on Resources). The header is for what a customer needs; the guide is for the project lead.

Primary action: none competes on the header. The page's own button is the primary action (HIG: one primary action per screen). Log in is a ghost link, never a filled button.

Phone (under 48rem; in Spanish, under 64rem, because the labels are longer; set with `:lang(es)` or a class on `<html>`): the bar holds only the logo and a **Menu** button (`nav.menu.open`). The **language toggle and Log in / Your account move inside the panel**. The menu is a **disclosure panel**, not a tab bar and not a sheet over the content: `<button aria-expanded aria-controls>`; the panel lists, top to bottom, Find pros, Services, How it works, Resources, Agents (when present), then the language toggle, then the auth link, all as vertical rows of 44 px. Opening it moves nothing; Escape or the Close label (`nav.menu.close`) closes it and returns focus to the button. At 200% text size the panel scrolls inside the viewport (no clipped items).

**The Agents link is cosmetic** (D7, `docs/04-agent-console.md` section 3). Rules:
- It is **never in the static HTML**. The script adds it only after the session is known and the caller's own `profiles.role` (read under RLS) is `super_admin`. A user who edits the DOM to show it only reaches the "no access" screen; the server is the gate.
- Role changes in the middle of a visit: the link is checked again on sign-in and sign-out events only. If it is stale, the console call returns 401/403 and the console screens in section 8 take over.
- The auth slot has a fixed minimum width and `aria-busy="true"` until the session is known, so the header does not jump. Signed-out is the default render (no flash of "Your account").

```mermaid
flowchart TD
  L[Page loads] --> S{Session known?}
  S -- not yet --> P[Auth slot reserved, aria-busy]
  P --> S
  S -- signed out --> O[Show Log in]
  S -- signed in --> A[Show Your account]
  A --> R{profiles.role is super_admin?}
  R -- yes --> G[Insert Agents link after Resources]
  R -- no --> N[No Agents link]
  R -- read fails --> N
```

States:
| State | Header |
|---|---|
| Signed out | Log in |
| Signed in | Your account |
| Session check fails or is offline | Log in (never an error banner in the header). The page's own content handles the error |
| Supabase not configured | Log in; the auth screens show `auth.notConfigured.*` |
| Current page | `aria-current="page"` on its link, plus a non-colour cue (underline or weight) |

### 2.2 Footer

Same on every page, same place (WCAG 3.2.6 Consistent Help).

- Tagline: existing `home.footer.tagline`.
- Area line: `footer.areas`.
- Two `<nav>` landmarks, each named by its visible heading with `aria-labelledby` (what Piper built; it is the better choice because the name is exactly what sighted people read, and the two names differ). **Explore** (`footer.explore.title`): Find pros, Services, How it works, Resources, Guide. **This project** (`res.group.project.title`, reused): the GitHub and MCP links, as on `/resources/`. **No Agents link in the footer.** The headings are `<p class="footer-col__title">`, not `h*`, so they do not enter the page outline. `footer.nav.label` is removed (dead).
- Help block: heading `footer.help.title`, then the existing `home.footer.support` line (the support address is identical in both languages and is a `mailto:` link).
- Copyright: existing `home.footer.copyright`.

Existing `home.footer.*` keys are reused, so the home page and every other page say the same words. The home page's inline footer should be replaced by this shared footer.

### 2.3 Accessibility (header and footer)

- Landmarks: `<header>` containing `<nav aria-label="Main navigation">`; one `<main id>`; `<footer>` containing a second `<nav>` with its own label. The skip link (`common.skipToContent`) is the first focusable element and targets `<main>`.
- Order in the DOM matches the visual order. Target size 44x44 for the menu button and the phone rows; at least 24x24 everywhere (2.5.8).
- The sticky header must not hide a focused element: `scroll-padding-top` equals the header height (2.4.11).
- Contrast 4.5:1 for link text, including over glass. With `prefers-reduced-transparency` the header is solid.
- The logo link has an accessible name: the visible text "CleanConnect" (the mark is `aria-hidden`). Axe `label-in-name` passes because there is no `aria-label` that could differ from it.
- The language toggle changes `<html lang>`; the nav labels and the breakpoint switch with it. Inside the phone panel the toggle is a normal 44 px row, reachable by keyboard in reading order.
- Spanish labels are longer ("Buscar profesionales", "Cómo funciona", "Iniciar sesión"). That is why the Menu button replaces the bar under 64rem in Spanish and under 48rem in English. Design for the longest label, not the English one. At 320 px nothing scrolls sideways (1.4.10).

## 3. How it works (`/how-it-works/`)

Purpose: in under a minute, a customer sees how booking works and a pro sees how work arrives. Primary action: a single button at the end of the customers section, **Book a cleaning** (existing `nav.book`, to `/book/`). The pros section has no button (section 0, item 7).

Content, in order:
1. `h1` `how.title`, then the lead `how.lead`.
2. `h2` `how.customers.title`, a one-line lead, then an **ordered list** of four steps. Each step: the **number in a circle** (decorative to screen readers, `aria-hidden`), a **visually hidden** "Step {n}" (`how.step.label`) at the start of the item, a step title and one sentence. The number is shown once on screen and read once by a screen reader; "Step 1" is never visible next to the circle.
3. Button `nav.book`.
4. `h2` `how.pros.title`, a lead, an ordered list of four steps, the note `how.pros.note`, and `how.pros.notOpen`.

Page `<title>` and description: `how.meta.*`.

| State | Behaviour |
|---|---|
| Default | Static HTML with the content already in it (no spinner) |
| Offline | The service worker serves the cached page if visited before, else `/offline.html` |
| Error | None possible (static) |
| Empty | None |

Customer flow it describes: ZIP and size, price first, time, pro arrives. This is the same order as the booking flow (`knowledge/.../01-flow-spec-book-cleaning.md`).

Accessibility: one `h1`; the two audiences are `h2` sections that can be reached by the heading list; steps are an `<ol>` so a screen reader says "list, 4 items"; the hidden "Step n" is real text (so a screen reader says "Step 1, Tell us about your place"), not a CSS counter only, and the visible circle is `aria-hidden` so the number is not read twice; no information in images; the two audiences are not colour-coded only. At 200% text the lists stay one column.

## 4. Resources (`/resources/`)

Purpose: a plain list of the documentation behind the product. No primary action (a reference page). Links are grouped under `h2` headings. Each item: a link whose text is the label (`res.link.<id>.label`), then a one-line description (`res.link.<id>.desc`). External links get a visually hidden suffix `res.external` ("Opens in a new tab"), `target="_blank"` and `rel="noopener noreferrer"`. The internal Guide link opens in the same tab.

| Group (`res.group.*.title`) | Id | URL |
|---|---|---|
| Hosting and data | `netlifyDocs` | https://docs.netlify.com/ |
| | `netlifyFunctions` | https://docs.netlify.com/build/functions/overview/ |
| | `netlifyEnv` | https://docs.netlify.com/build/environment-variables/overview/ |
| | `netlifyBlobs` | https://docs.netlify.com/build/data-and-storage/netlify-blobs/ |
| | `supabaseAuth` | https://supabase.com/docs/guides/auth |
| | `supabaseRls` | https://supabase.com/docs/guides/database/postgres/row-level-security |
| AI and code | `claudeApi` | https://docs.anthropic.com/en/api/ (redirects to https://platform.claude.com/docs; use the platform URL if the redirect is dropped) |
| | `githubGitData` | https://docs.github.com/en/rest/git (blobs, trees, commits and refs pages sit under it) |
| Build and test (`res.group.build.title`) | `vite` | https://vite.dev/guide/ |
| | `vitest` | https://vitest.dev/guide/ |
| | `playwright` | https://playwright.dev/docs/intro |
| | `mdnPwa` | https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps |
| Payments | `stripeConnect` | https://docs.stripe.com/connect |
| Design and accessibility | `appleHig` | https://developer.apple.com/design/human-interface-guidelines/ |
| | `wcag` | https://www.w3.org/TR/WCAG22/ |
| | `webdevPwa` | https://web.dev/learn/pwa/ |
| This project | `repo` | https://github.com/martinezkelleymr/CleanConnect |
| | `mcp` | https://mcp-api.netlify.app/ |
| | `guide` | `/guide/` (internal) |

URLs already cited in `docs/03-architecture.md`, `docs/04-agent-console.md` or the knowledge folder: the Netlify functions, environment-variables and Blobs pages, the Supabase RLS page, `docs.stripe.com/connect`, the Apple HIG root, `www.w3.org/TR/WCAG22/`, `docs.anthropic.com/en/api/`. Not previously cited and not re-checked today: `supabase.com/docs/guides/auth` (the auth section root), `docs.github.com/en/rest/git`, `web.dev/learn/pwa/`. Piper or Tessa runs a link check before launch (a Playwright test that requests each URL and expects a 2xx or 3xx, run by hand, not in CI, because CI makes no outside calls).

States: static; offline serves the cached page, else the offline page. No empty or error state.

Accessibility: link text says where it goes without the description ("Netlify Functions", not "click here"); descriptions are inside the same list item; groups are `h2` + `<ul>`; external-link icon is decorative (`aria-hidden`) because the hidden suffix says it; focus ring visible on every link; targets at least 44 px tall on phones (the whole row is the link area).

## 5. Setup guide (`/guide/`)

Purpose: the project lead turns the Agent Console on, once, without help. Primary action on the page: the last step's button **Open the console** (`guide.step7.open`, to `/console/`). Audience is non-expert: short sentences, exact menu names, one thing per step.

Layout: `h1`, lead, the secrets note (`guide.secretsNote`, a visible note, not an alert), a "Steps" list (`guide.toc.title`) of anchor links, then seven `h2` sections in an `<ol>`. Each section starts with its progress line ("Step 3 of 7", `guide.progress`) so people can find their place after a break. SQL and URLs sit in `<code>` blocks with a **Copy** button (`guide.copy.action`); success says "Copied" in an `aria-live="polite"` region and the button label does not change focus; failure says `guide.copy.fail`. Code stays selectable text.

```mermaid
flowchart TD
  A[1 Netlify variables] --> B[2 Redeploy]
  B --> C[3 Supabase URLs]
  C --> D[4 Google provider]
  D --> E[5 Sign up and confirm your email]
  E --> F[6 SQL grant of super_admin]
  F --> G{UPDATE 1?}
  G -- "no, UPDATE 0, check the user id" --> F
  G -- yes --> H[7 Open /console/: log in, it opens by itself]
  H --> I[Agent list]
```

### 5.1 Step 1: variables (table is literal markup; names are not translated)

| Name | Scopes | Context | Secret | Description key |
|---|---|---|---|---|
| `SUPABASE_URL` | Builds, Functions | All contexts | No | `guide.env.supabaseUrl` |
| `SUPABASE_PUBLISHABLE_KEY` | Builds, Functions | All contexts | No | `guide.env.supabaseKey` |
| `CONSOLE_ENABLED` (must be exactly `true`) | Functions | Production only | No | `guide.env.consoleEnabled` |
| `CONSOLE_COOKIE_SECRET` | Functions | Production only | Yes | `guide.env.consoleSecret` |
| ~~`CONSOLE_PASSWORD_HASH`~~ | RETIRED (D15, 2026-12-12): no longer read and no longer shown in the guide; the lead may delete it from Netlify | | | ~~`guide.env.consolePassword`~~ |
| `ANTHROPIC_API_KEY` (optional) | Functions | Production only | Yes | `guide.env.anthropic` |
| `GITHUB_TOKEN` (optional) | Functions | Production only | Yes | `guide.env.githubToken` |
| `GITHUB_REPO` (needed with the token) | Functions | Production only | No | `guide.env.githubRepo` (value `martinezkelleymr/CleanConnect`) |
| `JOB_SIGNING_SECRET` (optional) | Functions | Production only | Yes | `guide.env.jobSecret` |
| `CONSOLE_DAILY_BUDGET_CENTS` (optional, default 150) | Functions | Production only | No | `guide.env.budget` |

Scopes and contexts are copied from `.env.example` (Wave 2 check). The rows are ordered by need: the first five are what the console needs to open at all; the rest add chat, Approve, background jobs and the spend limit. "Optional" is written at the start of each description (`guide.env.*`), in words, so it is not colour or position only. **Without `ANTHROPIC_API_KEY` or `GITHUB_TOKEN` the console opens read-only** (no chat, no Approve). `.env.example` also lists `CONSOLE_DAILY_TOKEN_BACKSTOP`; the guide leaves it out (it has a safe default and is an operator setting).

The paragraph before the table (`guide.step1.body`) tells the reader the minimum. The table rows are literal markup; the names, the script command and `true` are wrapped with `lang="en"` in the Spanish page.

Table accessibility: a real `<table>` with `<caption>` (the step title), `<th scope="col">` headers (`guide.env.header.*`) and `<th scope="row">` for the name. On a phone the table becomes stacked rows (each row a card with label/value pairs); it never scrolls sideways. The Secret column is words ("Yes"/"No" via the description), not an icon.

Warning shown under the table: `guide.step1.noSecretKey` (D6: no other Supabase key). Never put a real value anywhere on the page, and never ask the reader to type a value into the site.

### 5.2 Step 2: redeploy
Text `guide.step2.body` and the credit note `guide.step2.credits` ("about 20 deploys a month", D3). It tells the lead to do it once.

### 5.3 Step 3: Supabase URL configuration
Site URL, in a copyable block: `https://cleanconnectsf.netlify.app`
Redirect URLs, two copyable blocks:
```
https://cleanconnectsf.netlify.app/auth/callback
https://cleanconnectsf.netlify.app/auth/reset
```
Rules (shown as `guide.step3.lowercase`): **lowercase, exactly as shown, no trailing slash, no wildcard**. Matches `docs/specs/auth-flow.md` section 1: the production allow-list is exactly `/auth/callback` and `/auth/reset`.

### 5.4 Step 4: Google provider
`guide.step4.body` and `guide.step4.redirect`. Link to the Supabase Google guide (https://supabase.com/docs/guides/auth/social-sign-in/auth-google). Vera owns the exact click path.

### 5.5 Steps 5 to 7
- **Step 5**: sign up at `/auth/signup/` and confirm the email. That is all: there is no authenticator to set up (RETIRED (D14, 2026-12-12); it used to be `/auth/mfa/enroll/`, a QR code and a second device). One button under the text: **Open the sign-up page** (`guide.step5.signup.action`, to `/auth/signup/`), which names the action and the place, not the destination page's heading, and opens in the same tab. The account must exist and be confirmed **before** the role is granted, while it is still a normal user. *To add TOTP back, see D14 in `docs/decisions.md`.*
- **Step 6**: the SQL, in a copyable block. Replace `YOUR-USER-ID` with the id from Authentication, then Users:
```sql
update public.profiles set role = 'super_admin'
where id = 'YOUR-USER-ID';
```
  Since D14 the statement no longer checks for a verified authenticator (`auth.mfa_factors`). The result message tells the reader what UPDATE 1 and UPDATE 0 mean (`guide.step6.result`). The lead runs it as the database owner in the SQL editor; Vera confirms it matches `docs/06-security.md` section 4a after D14.
- **Step 7**: go to `/console/` and log in. The console then opens by itself, with no second password (D15). The button opens `/console/`. If the optional keys are not set, the console opens read-only (the lead can add them later without repeating steps 3 to 6).
- Closing line `guide.stuck` (support address, same help place as the footer).

### 5.6 States and accessibility (guide)

| State | Behaviour |
|---|---|
| Default | Static HTML, no sign-in needed |
| Offline | Cached copy if visited, else the offline page. The copy button still works (clipboard is local) |
| Clipboard blocked | `guide.copy.fail`; the text stays selectable |
| Empty/error | None |

- Headings: one `h1`, seven `h2`. The `<ol>` of sections keeps numbering when read aloud. Anchor links in "Steps" move focus to the section heading (`tabindex="-1"`).
- Copy buttons: 44 px, label "Copy" plus a visually hidden suffix naming what is copied ("Copy Site URL"); status in a polite live region.
- Code blocks: `tabindex="0"` only if they can scroll; text wraps by default (`white-space: pre-wrap`) so 320 px needs no sideways scroll; monospace at least 15 px; contrast 4.5:1 in both themes.
- No colour-only meaning: "Secret: Yes" is text; warnings begin with a word ("Do not ...").
- Language: code, URLs, variable names and menu names that stay in English in the dashboards are wrapped with `lang="en"` inside the Spanish page so a screen reader pronounces them correctly.
- Search engines: the page has `<meta name="robots" content="noindex">` (decided; section 0, item 4). Nell may add the matching `X-Robots-Tag` header in `netlify.toml`; that is not in my files.

## 6. Offline page and install prompt

### 6.1 Offline page (`/offline.html`)

Purpose: when a page is not cached and there is no network, say so and offer one action. Primary action: **Try again** (`offline.retry`), a `<button>` that reloads the page the person wanted (`location.reload()`; it is the same URL).

Content: `h1` `offline.title`; one sentence `offline.body`; the button. No illustration is required; if one is used it is decorative (`alt=""`).

Rules for Piper:
- The page must work with **no network and no script that fetches strings**. Inline both languages in the file (or precache `en.json` and `es.json` with the shell) and choose by `localStorage cc.locale`, then `navigator.language`, then English. Set `<html lang>` to match.
- It has the same header look as the site but only links that work offline are active. Do not show the Agents link.
- The page title is `offline.meta.title`.

In-app offline banner (a connection drop while a page is open): a non-blocking bar below the header, `role="status"`, text `offline.banner`. When the connection returns the bar changes to `offline.restored` for 3 seconds in the same live region (no focus change), then is removed. Forms keep what was typed; their submit button is disabled with a visible reason (existing `auth.error.offline`). Never lose typed data (booking draft stays in memory).

```mermaid
flowchart TD
  R[Request a page] --> N{Network OK?}
  N -- yes --> P[Page loads, SW updates cache]
  N -- no --> C{In cache?}
  C -- yes --> K[Cached page + offline banner]
  C -- no --> O[offline.html]
  O --> T[Try again]
  T --> R
```

### 6.2 Install prompt

Purpose: let people add CleanConnect to the home screen, **after** a moment of value, never on first load (HIG onboarding, `pwa-core`). The prompt is a small card (not a modal) at the bottom of the content, above any tab bar, with `install.title`, `install.body`, a primary **Install** button (`install.action`) and a plain **Not now** (`install.dismiss`). The card is a region labelled `install.region` ("Install the app"). On iPhone the card's text is the one-line `install.ios.body` ("Tap the Share button, then choose Add to Home Screen.") with only **Not now**, because there is nothing to install by script; the three-step sheet below is the fuller version and may come later.

**Key names used by Piper's code** (`src/pwa`): the code asks for `install.button` and `pwa.update.reload` and `pwa.update.later`. The catalog already has the same words as `install.action`, `install.update.action` and `install.update.later`, so I did not add duplicates; Piper switches the three lookups to the catalog names. `install.title`, `install.body` (catalog wording wins over the English fallback in the code) and `install.dismiss` already existed under the same names.

When to show:
- Android/Chromium: only after the `beforeinstallprompt` event has fired **and** a moment of value happened (a booking confirmed, or a second visit). The card's Install button calls the saved event's `prompt()`. On `appinstalled`, hide the card and say `install.installed` in a polite live region.
- iPhone/iPad (Safari): there is no event. When not standalone (`!matchMedia('(display-mode: standalone)').matches && !navigator.standalone`) and the same moment of value happened, show the same card. Its primary button (`install.action`) opens a **sheet** with the three steps below (there is nothing to install by script).
- Never when already installed, or within 30 days of "Not now" (store the date in `localStorage`; it is only a hint).
- Never in the middle of a form or payment.

iPhone sheet (`install.ios.*`): title `install.ios.title`, intro `install.ios.intro`, an **ordered list** of three steps (`install.ios.step1` to `step3`), button `install.ios.done` (primary and only action). Step 1 describes the Share icon in words (a square with an arrow pointing up) and mentions the `...` menu, because the Share button moves on some iOS versions. Optional picture of the Share icon is decorative (`alt=""`).

```mermaid
flowchart TD
  V[Moment of value reached] --> I{Already installed or dismissed within 30 days?}
  I -- yes --> X[Show nothing]
  I -- no --> D{Platform}
  D -- Android or Chromium with saved event --> A[Card: Install] --> P[prompt] --> U{Accepted?}
  U -- yes --> Z[appinstalled: say CleanConnect is installed]
  U -- no --> Y[Hide card, remember date]
  D -- iPhone in Safari, not standalone --> S[Card: Install] --> H[Sheet: 3 steps] --> G[Got it]
  D -- other --> X
```

Update prompt (service worker): when a new worker is waiting, show a bar with the title `pwa.update.title`, the body `pwa.update.body` and **Reload** (`install.update.action`) or **Later** (`install.update.later`). (`install.update.body`, "A new version is ready.", is superseded by the two `pwa.update.*` strings and can be removed in a later pass.) Never reload automatically and never while a booking, payment or form with typed data is open: wait until the person finishes or taps Reload.

States: Android card (default, dismissed, accepted, declined); iOS card and sheet; installed (nothing shown); offline (the card is not shown: `prompt()` needs the network for the first install).

Accessibility (offline and install): the card is a labelled `<section>` (or `role="region"` with the title) that appears **after** the main content in the DOM so it does not steal focus; focus stays where it was. The iOS sheet is a modal dialog (`<dialog>` with `showModal()`): focus moves to its title, is trapped, Escape and the Got it button close it, focus returns to the button that opened it. Buttons are 44 px. Text is real text (not an image of steps). Spanish steps use the iOS Spanish labels ("Compartir", "Agregar a pantalla de inicio", "Agregar"): Maria confirms they match what Spanish-language iPhones show. Reduced motion: no slide-in animation.

## 7. Placeholders

Both pages use the shared header and footer and static HTML. Final content is Wave 3.

### 7.1 `/pros/`
`h1` `pros.title`; a status line `pros.status` ("coming soon", plain text, not an alert); a paragraph `pros.body`; the page's one primary action is the button **Book a cleaning** (`nav.book`, to `/book/`). Meta `pros.meta.*`.

### 7.2 `/services/`
`h1` `svc.title`; `svc.status`; `svc.body`; a plain `<ul>` of four service types (`svc.type.standard`, `svc.type.deep`, `svc.type.moveOut`, `svc.type.turnover`) with **no prices** (prices and inclusions are Marco's and come in Wave 3); the primary action is **Book a cleaning** (`nav.book`). Meta `svc.meta.*`.

States: static; offline as other pages. A11y: one `h1`; list semantics; the "coming soon" text is not hidden from screen readers; no empty cards or placeholder images.

### 7.3 Pro availability strings

The pro availability screen (hours a pro is free) is not specified here; this change only supplies its strings so the code does not ship English fallbacks. Time blocks are `avail.block.morning|afternoon|evening` ("Morning", "Afternoon", "Evening"). **Time labels for a slot ("8:00 AM to 12:00 PM") come from `Intl.DateTimeFormat` in the active language, so there are no keys for them.** `avail.sameWeekdays` is the label of the toggle that copies one day's hours to Monday through Friday (my reading of the key name; Piper confirms). `avail.empty` ("Set your hours to see jobs") is the empty state of the jobs list when no hours are set, with one action that opens the hours editor. Maria checks ES "Noche" (used for the 6 PM to 10 PM block; she may prefer "Tarde-noche" or an explicit hour range).

## 8. Agent Console states (`/console/`)

The page shell is generic until the server answers. **Before the access check the document title is just "CleanConnect" and the page shows nothing about agents** (same rule as `docs/specs/auth-flow.md` section 8). Only after a successful session call does the title become `console.meta.title` and the `h1` `console.title`.

**Where the console's strings live.** The console may not import `src/i18n/*.json` (Argus). **`src/console/strings.*` is the console's source of truth** for every `console.*` key; Linus copies the keys into that console-local catalog. Until that lands the `console.*` keys also stay in `src/i18n/en.json` and `es.json` (same text, same placeholders). After it lands, any copy change to a `console.*` string is made in the console catalog first, and the main catalog copies are removed in a later round so the two cannot drift. Console-wide strings the console shares with other pages (`common.*`, `auth.console.*`, `nav.agents`) are copied the same way: the console catalog must be self-contained.

### 8.1 Gate order and the screen for each result

| # | What happened | Server answer | Screen | Primary action | Copy |
|---|---|---|---|---|---|
| 0 | Checking | (in flight) | Neutral status line, `aria-busy` | none | `console.loading` |
| 1 | Console switched off | `503 disabled` | Neutral page | Setup guide link | `console.disabled.*` |
| 2 | Not signed in | `401` | The normal Log in screen with a line | Log in | existing `auth.console.signin`, then `/auth/login/` and back to `/console/` |
| 3 | Signed in, not `super_admin` | `403 forbidden` | "You don't have access to this page" | Go to Home | existing `auth.console.denied.*` |
| 4 | ~~`super_admin` at `aal1`~~ | ~~`403 mfa_required`~~ | RETIRED (D14, 2026-12-12): this state no longer exists. `aal1` is enough, so a `super_admin` goes from row 2 or the sign-in straight to row 5 | none | none (the `console.mfa.*` strings are retired) |
| 5 | ~~Needs the console password (D8)~~ | `401 console_session_required` | RETIRED (D15, 2026-12-12): no password screen. The page calls `login` itself, with no form, then retries the request once, and the agent list appears. A short "Checking your access..." is the only wait | none | none (the `console.password.*` strings are retired) |
| 6 | All checks pass | `200` | Agent list | Open an agent | `console.agents.*`, `console.agent.*`, counters |

Order for the lead since D15: Log in, agents; the console opens its own session automatically (the old order was Log in, console password, agents) (`docs/specs/auth-flow.md` section 8 and `docs/04-agent-console.md` section 3.1). There is no authenticator step since D14. A non-admin always gets row 3, never row 5, so the page never reveals that a console session exists. After the automatic `login` the UI retries the request **once** (no loop); if `login` is refused again it shows `console.error.generic`.

```mermaid
flowchart TD
  A[Open /console/] --> B[Checking access]
  B --> C{Answer}
  C -- 503 disabled --> D[Neutral page + setup guide link]
  C -- 401 --> E[Log in, then back here]
  C -- 403 forbidden --> F[No access screen + Go to Home]
  C -- 401 console_session_required --> J[Automatic login, no form] --> B
  C -- 200 --> K[Agent list]
  K --> L[Pick agent: chat]
  L --> M{Agent proposes a change?}
  M -- yes --> N[Proposal with diff]
  N --> O{Choice}
  O -- Approve --> P[Confirm dialog] --> Q{Result}
  Q -- 200 --> R[Success + commit link]
  Q -- 409 stale --> S[Stale message + redo]
  Q -- 429 / 401 / 5xx --> T[Specific error, nothing saved]
  O -- Reject --> U[Confirm dialog] --> V[Rejected, nothing saved]
```

Mid-visit changes: a 401 or 403 on any later call replaces the page with the matching screen and **drops what was on screen** (agent data, chat, diff). No cached agent data is shown.

### 8.2 Agent list and layout (row 6)

Purpose: choose an agent. Primary action: **Chat with {name}** on each card (one per card).

**Headings.** One `h1` for the whole console: `console.title` ("Agent Console"). Under it, `h2` `console.agents.title` ("Agents") heads the agent list. Each agent's name is a heading one level below it (`h3`) so the outline stays in order (see the hand-off: the brief said `h2` for the name; `h3` avoids skipping the "Agents" `h2`).

**Phone (under 60rem), no agent selected: the full card list.** A `<ul>` of cards. Each card: the name (heading), the description (from `agents.json`), a definition list **Model** (`console.agent.model`), **Personality** (`console.agent.personality`), **Knowledge files** (`console.agent.knowledge`, a number), and the button **Chat with {name}** (`console.agent.open`). Model and agent names are not translated. Choosing an agent opens the chat full screen with the back link **All agents** (`console.agents.back`).

**Desktop (60rem and wider): sidebar plus chat pane.**
- Left, a sidebar `<nav>` labelled by the `h2` `console.agents.title`: one row per agent (name, with the model on a second line), the selected row marked `aria-current="true"` and a non-colour cue. Same data as the cards, so the dl facts (Model, Personality, Knowledge files) show in the pane header of the selected agent.
- Right, the chat pane. With **no agent selected** it shows `console.agents.lead` ("Pick an agent to chat with.") and nothing else; no agent is chosen for the person and no chat starts by itself.
- The selected agent is kept in the URL hash so Back and reload work. The back link `console.agents.back` is hidden at this width (the sidebar replaces it).

At the top of the page, the **counters bar** (always visible on the console pages, in the same place): `console.counter.approvals` and `console.counter.deploys`, filled from the `session` action.

States: loading (skeleton cards or sidebar rows, `aria-busy`); empty (`console.agents.empty`); error (`console.agents.error` + button `console.retry`); offline (`offline.banner`; chat and approve disabled with a visible reason); budget reached (banner, section 8.4).

Accessibility: each card's button has the unique label `console.agent.open` (name inside), not a bare "Chat"; the facts are a `<dl>` with `<dt>/<dd>`; text 4.5:1 on glass; at 200% text the cards stack to one column and the desktop layout falls back to the phone one (the breakpoint is in rem, so zoom triggers it); resizing across 60rem keeps the selected agent and the typed message.

### 8.3 Chat with streaming

Layout: on phones a back link **All agents** (`console.agents.back`); the `h2` `console.chat.title` (the `h1` stays `console.title`); the counters bar, a conversation log, and a composer: a textarea labelled `console.chat.input.label` and a **Send** button (`console.chat.send`). While a reply streams, Send becomes **Stop** (`console.chat.stop`). One primary action at a time (Send).
- Empty: `console.chat.empty`.
- Each turn has a visible speaker label: `console.chat.you` or the agent's name (not colour only).
- **Streaming and screen readers**: the reply element has `aria-live="polite"` and `aria-busy="true"` while text arrives, so a screen reader does not read every token; when the stream ends `aria-busy` turns `false` and the finished reply is read once. A separate status line (`role="status"`) says `console.chat.writing` at the start and `console.chat.ready` at the end. If the person taps Stop, the status says `console.chat.stopped`.
- Composer keeps its text on any error. The message stays in the log marked as not sent, with the error next to it.
- Errors, each near the composer, in `role="alert"` only for failures the person must act on, otherwise `role="status"`:
  - dropped connection: `console.chat.error.network`;
  - `429 rate_limited`: `console.chat.error.rateLimited`;
  - model refusal (`stop_reason: refusal`): `console.chat.error.refusal`;
  - `max_tokens` stop: `console.chat.error.tooLong`;
  - any other: `console.error.generic`.
- The agent can end its turn with a proposal; then section 8.5 shows below the reply.

### 8.4 Budget reached

Purpose: explain, plainly, why Send is disabled.
- **Monthly** (`429 budget_reached`): a banner at the top of the chat and the agent list, title `console.budget.month.title`, body `console.budget.month.body` with `{date}` formatted with `Intl.DateTimeFormat` for the active language (the first of next month). Send and Start job are disabled (`aria-disabled`, with the reason in the banner linked by `aria-describedby`).
- **Daily** (`429 token_budget_exhausted`): same banner with `console.budget.day.*` (resumes after midnight New York time).
- **Approve, Reject and Revert still work** at the limit (they call only GitHub). The banner says so, and those buttons stay enabled.
- Nothing retries by itself.

### 8.5 Proposal with diff

Purpose: let the lead read exactly what will change, then decide. **Primary action: Approve**, with **Reject** as a secondary button beside it. Approve is never the default focus target.

Content, top to bottom:
1. `h2` `console.proposal.title` and the agent's one-line summary.
2. **The warning block** (always visible, not collapsible, before the buttons): title `console.proposal.warning.title` ("Approve saves this change to main and deploys the site."), body `console.proposal.warning.body` (uses `{left}` approvals). Plain text with a leading word, plus an icon that is decorative. The word "commit" is not used in the warning; it appears only on the success link (`console.approve.success.link`, "View the commit on GitHub"), where it names what the link opens.
3. Counters bar values repeated next to the buttons: approvals left and deploys this month (`console.counter.*`, for example "Deploys this month: 12 of 18."). The deploy limit is 18; at 15 or more deploys this month add `console.counter.deploys.warn`, and at 18 `console.counter.deploys.blocked`.
4. `console.proposal.files` ("Files changed: n"), then one `<details>` per file. The `<summary>` holds the path and a **status word** (`console.proposal.file.added|modified|deleted`: Added, Changed, Deleted), so the state is text, not colour. **The first file starts open**; the rest are closed.
5. Buttons: **Reject** and **Approve**.

Diff rendering:
- A monospace block per file, never rendered as HTML (`textContent` only).
- **Under 40rem the diff wraps** (`white-space: pre-wrap`, long words break); there is **no sideways scroll** at 320 px.
- **From 40rem the diff is a scroll region** with **line numbers** in a gutter: `role="region"`, `tabindex="0"`, accessible name `console.proposal.diff.label` (with the path), and it scrolls sideways inside itself without moving the page. Line numbers are decorative (`aria-hidden`).
- Every changed line has a `+` or `-` marker in the gutter (decorative) **and** a short visually hidden prefix as real text: `console.proposal.diff.added.short` ("Added") or `console.proposal.diff.removed.short` ("Removed"), so a screen reader says "Added" then the line, and colour is never the only cue. The longer `console.proposal.diff.added` ("Added line") and `.removed` ("Removed line") stay in the catalog for **region labels only** (for example a legend or the accessible name of a group of lines), not for each line, so the reading is short.

Approve disabled states (button `aria-disabled`, reason shown beside it and linked with `aria-describedby`):
- no approvals left today: `console.counter.approvals.none`;
- monthly deploy limit reached: `console.counter.deploys.blocked`;
- offline: `offline.banner`.

**Approve confirmation** (a modal dialog; Cancel is the default focus, HIG alerts): title `console.approve.confirm.title`, body `console.approve.confirm.body`, buttons **Cancel** (`console.cancel`) and **Approve and deploy** (`console.approve.confirm.action`). On confirm: the button shows `console.approve.working`, is disabled and `aria-busy` (so a double click cannot approve twice; the server is idempotent too). The dialog stays open until the server answers.

**Reject confirmation**: title `console.reject.confirm.title`, body `console.reject.confirm.body`, buttons Cancel (default focus) and **Reject change** (`console.reject.confirm.action`). Then the proposal collapses to `console.reject.done` in a polite live region, and focus moves to the composer.

**Success**: replaces the buttons with a success panel: title `console.approve.success.title`, body `console.approve.success.body`, and the link `console.approve.success.link` (opens the commit URL on github.com in a new tab). Focus moves to the success title; the counters update (approvals left minus one; deploys plus one if the server says so). The link text names the destination; no shortened or hidden URL.

**Stale base** (`409 stale_proposal`): panel with title `console.error.stale.title`, body `console.error.stale.body`, and one action `console.error.stale.action` that puts a ready message in the composer ("Redo this on the latest code") for the lead to send. Nothing was committed, and the panel says so. Approve is removed for this proposal.

**Other approve errors** (the proposal stays, nothing was saved): `429 approvals_exhausted` and `429 deploy_budget_blocked` show the counter messages above; GitHub 401 shows `console.error.githubAuth`; GitHub 422 or 5xx shows `console.error.commit`; `401 console_session_required` opens a new console session automatically (D15), shows `console.error.sessionEnded` as a status note, and the proposal is kept in memory and shown again; the failed Approve is not retried; `403 csrf_failed` and anything unknown show `console.error.generic`. Errors appear next to the buttons in `role="alert"`, and focus moves to the error text.

### 8.6 Counters (always visible on console pages)

Two plain text lines in a bar below the page title: `console.counter.approvals` ("Approvals left today: 4 of 5.") and `console.counter.deploys` ("Deploys this month: 12 of 18."). Both end with a full stop so a screen reader pauses between them. Values come from the `session` action and refresh after every approve. Never colour-only: a warning adds a text line (`console.counter.deploys.warn` from 15 deploys, `console.counter.deploys.blocked` at the limit of 18). Numbers use plain digits in both languages. The bar is a `role="status"` region so a change after Approve is announced politely once.

### 8.7 Console accessibility (WCAG 2.2 AA)

- Console is desktop-first but must work on a phone and at 200% text. No horizontal scroll at 320 px (diffs wrap under 40rem; from 40rem the diff scrolls inside its own labelled region).
- Landmarks and headings: shared header and footer; `main`; one `h1` per screen state. For the gate screens (8.1 rows 1 to 5) it is the state's title; for the console itself (row 6 and the chat) it is `console.title`, with `h2` `console.agents.title`, `h2` `console.chat.title` and `h2` `console.proposal.title`. Agent names in the list are `h3`; each file is a `<details>` summary.
- Focus: on every state change the heading of the new state receives focus (`tabindex="-1"`), the same pattern as the auth screens. Dialogs trap focus and return it to the button that opened them. No auto redirect.
- Target size 44 px for Approve, Reject, Send, Stop, Open console and the `<summary>` of each file; 24 px minimum anywhere else.
- Voice control: the Spanish chat title (`console.chat.title`) and the button (`console.agent.open`) both use the verb "Conversar con {name}", so a person who says the words they see gets the control. English uses "Chat with {name}" in both.
- Status messages (4.1.3): loading, writing, ready, counters, success, rejected are in polite live regions; errors that block a decision are `role="alert"`.
- Authentication (3.3.8): the console has no password field since D15; sign-in is the site's own (paste and password managers allowed, no puzzle). The automatic console login shows no form and needs no cognitive test.
- Do not ask twice (3.3.7): the page never asks for a console password (D15); when the console cookie expires (30 min idle, 8 h absolute) it opens a new one by itself.
- Colour: diffs, badges and counters carry text; contrast 4.5:1 on glass and in dark mode; with `prefers-reduced-transparency` surfaces are solid.
- Reduced motion: no animated streaming cursor; the text just appears.

## 9. Accessibility summary per screen (WCAG 2.2 AA)

| Screen | Key checks |
|---|---|
| Header and footer (2) | Landmarks and labels; skip link; 2.4.11 scroll padding; 44 px menu button; disclosure with `aria-expanded`; language toggle and Log in inside the phone panel; `aria-current`; 3.2.6 help in the same place; ES label length at 320 px and the wider Spanish breakpoint |
| How it works (3) | One `h1`, two `h2`; ordered lists; hidden "Step n" as text and a decorative circle number; 200% text, one column |
| Resources (4) | Descriptive link text; external-link notice for screen readers; grouped lists; 44 px rows |
| Guide (5) | `<table>` semantics and a stacked phone layout; copy buttons with live status; wrapped code; `lang="en"` on English snippets in ES; no values; focus moves to the section on anchor |
| Offline page (6.1) | Works with no script fetch; `lang` set; one button; polite banner for status |
| Install card and iOS sheet (6.2) | Not focus-stealing; modal sheet traps and returns focus; steps are text; no motion if reduced |
| Placeholders (7) | One `h1`; real text for "coming soon"; one primary action |
| Console states (8.1) | Focus to the new heading; generic title before access; no leak of what the page contains |
| Agent list (8.2) | Unique button names; `<dl>` for facts; one `h1`, `h2` Agents, `h3` names; sidebar `aria-current` on desktop; skeleton with `aria-busy` |
| Chat (8.3) | Polite live region with `aria-busy` while streaming; speaker labels; text kept on error |
| Proposal and dialogs (8.5) | Warning before the buttons; diff has short hidden text prefixes; first file open, status word in each summary; wrapped under 40rem, labelled scroll region from 40rem; Cancel default focus; double-submit blocked; errors in `role="alert"` |
| Counters (8.6) | Text, not colour; `role="status"` |

Test with VoiceOver on iPhone and TalkBack on Android for: header menu, guide copy buttons, chat streaming, Approve dialog. Keyboard-only pass on desktop. Axe in every Playwright run, in EN and ES, on every page and dialog above (fail on serious or critical).

## 10. Test notes for Tessa (Playwright, iPhone, Pixel, desktop; EN and ES; axe)

1. Header: four links (Find pros, Services, How it works, Resources) and no Guide link; Agents link absent for signed-out, `user` and `pro`; present only after a `super_admin` session; absent from the static HTML source. Under 48rem (EN) and 64rem (ES) only the logo and Menu show, and the language toggle and Log in are inside the panel.
2. Console state matrix (8.1) with mocked function answers: 503, 401, 403 forbidden (no `mfa_required` case since D14; a `super_admin` at `aal1` with no console cookie gets 401 console_session_required, never an authenticator screen), 401 console_session_required, 200. For each: the `h1`, the focus target, no leak of agent names in non-200 states, and the document title is "CleanConnect" before 200.
3. Chat: a mocked stream shows `aria-busy` true then false; Stop works; each error code shows its message and keeps the typed text.
4. Proposal: the diff wraps with no sideways scroll at 320 px and is a labelled scroll region with line numbers at 40rem and wider; the first file is open and each summary has a status word; each changed line has a hidden "Added"/"Removed" prefix; the warning is visible before Approve; Approve opens the dialog with Cancel focused; double click sends one request; stale 409, 429, 401 and success paths; the commit link text and URL; counters update.
5. Guide: every variable name from the table is present (`CONSOLE_COOKIE_SECRET`, not `CONSOLE_SESSION_SECRET`); `noindex` meta present; no value-shaped strings (secret scan); copy button success and failure; the SQL block contains `YOUR-USER-ID` and the `exists` clause.
6. Offline: with the network off, an uncached page shows `/offline.html` in the stored language; Try again reloads.
7. Install: Android card appears only after the saved event and a moment of value; iOS sheet shows three steps; dismissed for 30 days.
8. Resources: every URL in section 4 is present once and has `rel="noopener noreferrer"` when external.
9. Reflow: 320 px and 200% text on every page, in Spanish too.

## 11. Key list (new keys) and string table

Prefixes added in this change: `nav.`, `footer.`, `how.`, `res.`, `guide.`, `offline.`, `install.`, `console.`, `pros.`, `svc.`, and (Wave 2 fix round) `avail.` and `pwa.`. Existing keys reused (not duplicated): `nav.book`, `nav.bookings`, `common.*`, `home.footer.*`, `auth.console.*`, `auth.error.offline`.

| Prefix | New keys (each in EN and ES) |
|---|---|
| `nav.` | 12 |
| `footer.` | 3 |
| `how.` | 27 |
| `res.` | 49 |
| `guide.` | 51 |
| `offline.` | 6 |
| `install.` | 16 |
| `console.` | 83 |
| `pros.` | 5 |
| `svc.` | 9 |
| `avail.` | 5 |
| `pwa.` | 2 |
| **Total** | **267** |

Copy round (2026-12-10): +11 keys (9 `res.*` for the Build and test group, 2 `guide.step5.*.action`), -1 (`footer.nav.label`, dead), so 267. First draft total was 247. Wave 2 fix round: +12 keys, -1 (`guide.env.budgets` replaced by `guide.env.budget`), so +11 net. Existing keys reused, not duplicated: `nav.book`, `nav.bookings` and the rest listed above. Text changed in 12 existing keys (EN) and 14 (ES; ES also changes `console.chat.title` and `guide.meta.description`): the two counters, `console.proposal.warning.title`, `console.error.commit`, `console.error.stale.body`, and seven `guide.env.*` descriptions.

### String table (EN / ES)

| Key | EN | ES |
|---|---|---|
| `nav.account` | Your account | Su cuenta |
| `nav.agents` | Agents | Agentes |
| `nav.guide` | Guide | Guía |
| `nav.home` | CleanConnect home | Inicio de CleanConnect |
| `nav.howItWorks` | How it works | Cómo funciona |
| `nav.login` | Log in | Iniciar sesión |
| `nav.menu.close` | Close menu | Cerrar menú |
| `nav.menu.open` | Menu | Menú |
| `nav.primary.label` | Main navigation | Navegación principal |
| `nav.pros` | Find pros | Buscar profesionales |
| `nav.resources` | Resources | Recursos |
| `nav.services` | Services | Servicios |
| `footer.areas` | Serving Miami-Dade, Broward and Palm Beach. | Atendemos Miami-Dade, Broward y Palm Beach. |
| `footer.explore.title` | Explore | Explorar |
| `footer.help.title` | Help | Ayuda |
| `how.meta.title` | How CleanConnect works | Cómo funciona CleanConnect |
| `how.meta.description` | See how booking a cleaning works, and how cleaning pros get jobs, on CleanConnect in Miami-Dade, Broward and Palm Beach. | Vea cómo se reserva una limpieza y cómo los profesionales de limpieza consiguen trabajos en CleanConnect, en Miami-Dade, Broward y Palm Beach. |
| `how.title` | How CleanConnect works | Cómo funciona CleanConnect |
| `how.lead` | Booking a clean takes a few minutes. Here is what happens, for customers and for pros. | Reservar una limpieza toma unos minutos. Esto es lo que sucede, para clientes y para profesionales. |
| `how.step.label` | Step {n} | Paso {n} |
| `how.customers.title` | For customers | Para clientes |
| `how.customers.lead` | Homeowners, hosts, landlords and property managers book the same way. | Propietarios, anfitriones, arrendadores y administradores de propiedades reservan de la misma manera. |
| `how.customers.step1.title` | Tell us about your place | Cuéntenos sobre su espacio |
| `how.customers.step1.body` | Add your ZIP code, the size of your home and the kind of clean you need. | Indique su código postal, el tamaño de su casa y el tipo de limpieza que necesita. |
| `how.customers.step2.title` | See the price first | Vea el precio primero |
| `how.customers.step2.body` | You see the full price, fees included, before you pay. | Usted ve el precio completo, con las tarifas incluidas, antes de pagar. |
| `how.customers.step3.title` | Pick a time | Elija un horario |
| `how.customers.step3.body` | Choose a day and a time window that works for you. | Elija un día y un horario que le convengan. |
| `how.customers.step4.title` | Your pro arrives | Su profesional llega |
| `how.customers.step4.body` | A vetted pro comes at the time you picked. Follow the booking in My bookings. | Un profesional verificado llega a la hora que usted eligió. Siga la reserva en Mis reservas. |
| `how.pros.title` | For pros | Para profesionales |
| `how.pros.lead` | Cleaners and small cleaning companies: get booked without paying for leads. | Si limpia por su cuenta o tiene una pequeña empresa de limpieza: consiga reservas sin pagar por contactos. |
| `how.pros.step1.title` | Apply and get checked | Solicite y pase la verificación |
| `how.pros.step1.body` | We check your ID and background, and you set up your payouts with Stripe. | Verificamos su identificación y sus antecedentes, y usted configura sus pagos con Stripe. |
| `how.pros.step2.title` | Choose where and when you work | Elija dónde y cuándo trabaja |
| `how.pros.step2.body` | Set your areas in Miami-Dade, Broward and Palm Beach and the hours you are free. | Indique sus zonas en Miami-Dade, Broward y Palm Beach y las horas en que está disponible. |
| `how.pros.step3.title` | Accept jobs | Acepte trabajos |
| `how.pros.step3.body` | See the job, the area and your pay before you say yes. | Vea el trabajo, la zona y su pago antes de aceptar. |
| `how.pros.step4.title` | Do the job and get paid | Haga el trabajo y reciba su pago |
| `how.pros.step4.body` | Follow the checklist, add your photos, and get paid through Stripe after the job. | Siga la lista de tareas, agregue sus fotos y reciba su pago por Stripe después del trabajo. |
| `how.pros.note` | There are no lead fees. CleanConnect earns a share of each completed booking. | No hay cargos por contactos. CleanConnect gana una parte de cada reserva completada. |
| `how.pros.notOpen` | Pro applications are not open on this page yet. Write to support@cleanconnect.com and we will tell you the next step. | Las solicitudes de profesionales todavía no están abiertas en esta página. Escriba a support@cleanconnect.com y le diremos el siguiente paso. |
| `res.meta.title` | Resources: CleanConnect | Recursos: CleanConnect |
| `res.meta.description` | Documentation and references behind CleanConnect: hosting, sign-in, payments, design and accessibility. | Documentación y referencias detrás de CleanConnect: alojamiento, inicio de sesión, pagos, diseño y accesibilidad. |
| `res.title` | Resources | Recursos |
| `res.lead` | The tools and standards we build on. Handy if you run the site or want to see how it is made. | Las herramientas y los estándares en los que nos basamos. Útil si administra el sitio o quiere ver cómo está hecho. |
| `res.external` | Opens in a new tab | Se abre en una pestaña nueva |
| `res.group.platform.title` | Hosting and data | Alojamiento y datos |
| `res.group.ai.title` | AI and code | IA y código |
| `res.group.payments.title` | Payments | Pagos |
| `res.group.design.title` | Design and accessibility | Diseño y accesibilidad |
| `res.group.project.title` | This project | Este proyecto |
| `res.group.build.title` | Build and test | Compilación y pruebas |
| `res.link.vite.label` | Vite | Vite |
| `res.link.vite.desc` | The build tool that bundles the site. | La herramienta que empaqueta el sitio. |
| `res.link.vitest.label` | Vitest | Vitest |
| `res.link.vitest.desc` | Fast unit tests for our code. | Pruebas unitarias rápidas para nuestro código. |
| `res.link.playwright.label` | Playwright | Playwright |
| `res.link.playwright.desc` | Browser tests on phone and desktop sizes. | Pruebas en el navegador con pantallas de teléfono y de computadora. |
| `res.link.mdnPwa.label` | MDN: Progressive web apps | MDN: Aplicaciones web progresivas |
| `res.link.mdnPwa.desc` | Reference for manifests, service workers and installing. | Referencia sobre manifiestos, service workers e instalación. |
| `res.link.netlifyDocs.label` | Netlify docs | Documentación de Netlify |
| `res.link.netlifyDocs.desc` | Hosting, builds and deploys. | Alojamiento, compilaciones y despliegues. |
| `res.link.netlifyFunctions.label` | Netlify Functions | Netlify Functions |
| `res.link.netlifyFunctions.desc` | How our server-side code runs. | Cómo se ejecuta nuestro código de servidor. |
| `res.link.netlifyEnv.label` | Netlify environment variables | Variables de entorno de Netlify |
| `res.link.netlifyEnv.desc` | Where keys and settings live, and who can read them. | Dónde se guardan las claves y los ajustes, y quién puede leerlos. |
| `res.link.netlifyBlobs.label` | Netlify Blobs | Netlify Blobs |
| `res.link.netlifyBlobs.desc` | Small stored data the console uses for counters and progress. | Datos pequeños que la consola usa para contadores y progreso. |
| `res.link.supabaseAuth.label` | Supabase Auth | Supabase Auth |
| `res.link.supabaseAuth.desc` | Sign-in and Google. | Inicio de sesión y Google. |
| `res.link.supabaseRls.label` | Supabase row level security | Seguridad por filas de Supabase |
| `res.link.supabaseRls.desc` | How each person sees only their own data. | Cómo cada persona ve solo sus propios datos. |
| `res.link.claudeApi.label` | Claude API docs | Documentación de la API de Claude |
| `res.link.claudeApi.desc` | How the agents talk to Claude. | Cómo hablan los agentes con Claude. |
| `res.link.githubGitData.label` | GitHub Git Data API | API Git Data de GitHub |
| `res.link.githubGitData.desc` | How an approved change becomes one commit. | Cómo un cambio aprobado se convierte en un solo commit. |
| `res.link.stripeConnect.label` | Stripe Connect | Stripe Connect |
| `res.link.stripeConnect.desc` | How customers pay and pros get paid. | Cómo pagan los clientes y cobran los profesionales. |
| `res.link.appleHig.label` | Apple Human Interface Guidelines | Guías de interfaz de Apple |
| `res.link.appleHig.desc` | The design principles behind our screens. | Los principios de diseño detrás de nuestras pantallas. |
| `res.link.wcag.label` | WCAG 2.2 | WCAG 2.2 |
| `res.link.wcag.desc` | The accessibility standard we aim for, level AA. | El estándar de accesibilidad que buscamos cumplir, nivel AA. |
| `res.link.webdevPwa.label` | web.dev: Progressive web apps | web.dev: aplicaciones web progresivas |
| `res.link.webdevPwa.desc` | Installing, working offline and updating the app. | Cómo instalar la app, usarla sin conexión y actualizarla. |
| `res.link.repo.label` | CleanConnect on GitHub | CleanConnect en GitHub |
| `res.link.repo.desc` | The source code and its history. | El código fuente y su historial. |
| `res.link.mcp.label` | MCP API | API MCP |
| `res.link.mcp.desc` | The project's MCP endpoint, hosted on Netlify. | El punto de acceso MCP del proyecto, alojado en Netlify. |
| `res.link.guide.label` | Setup guide | Guía de configuración |
| `res.link.guide.desc` | Step-by-step setup for the Agent Console. | Configuración paso a paso de la consola de agentes. |
| `guide.meta.title` | Setup guide: CleanConnect | Guía de configuración: CleanConnect |
| `guide.meta.description` | Step-by-step setup for the project lead: Netlify variables, Supabase sign-in settings and first access to the console. | Configuración paso a paso para el responsable del proyecto: variables de Netlify, ajustes de Supabase y primer acceso a la consola. |
| `guide.title` | Setup guide | Guía de configuración |
| `guide.lead` | For the project lead. Follow these steps once, in order, to turn on the Agent Console. | Para el responsable del proyecto. Siga estos pasos una vez, en orden, para activar la consola de agentes. |
| `guide.secretsNote` | Names are safe to share. Values are not. Never paste a key, token or password into this site, a chat or an email. | Los nombres se pueden compartir. Los valores no. Nunca pegue una clave, un token o una contraseña en este sitio, en un chat ni en un correo. |
| `guide.toc.title` | Steps | Pasos |
| `guide.progress` | Step {n} of {total} | Paso {n} de {total} |
| `guide.copy.action` | Copy | Copiar |
| `guide.copy.done` | Copied | Copiado |
| `guide.copy.fail` | Could not copy. Select the text and copy it yourself. | No se pudo copiar. Seleccione el texto y cópielo usted mismo. |
| `guide.step1.title` | Add the variables in Netlify | Agregue las variables en Netlify |
| `guide.step1.body` | In Netlify, open your site, then Site configuration, then Environment variables. Add each name below with its value, and choose the scopes shown. | En Netlify, abra su sitio, luego Site configuration y después Environment variables. Agregue cada nombre de abajo con su valor y elija los ámbitos indicados. |
| `guide.step1.scopes` | Scopes decide who can read a value. Builds is the site build. Functions is our server code. Set secrets to Functions only, in the Production context, and tick Contains secret values. | Los ámbitos (scopes) deciden quién puede leer un valor. Builds es la compilación del sitio. Functions es nuestro código de servidor. Ponga los secretos solo en Functions, en el contexto Production, y marque Contains secret values. |
| `guide.step1.noSecretKey` | Do not add any other Supabase key, such as a secret or service key. This project does not use one. | No agregue ninguna otra clave de Supabase, como una clave secreta o de servicio. Este proyecto no usa ninguna. |
| `guide.env.header.name` | Name | Nombre |
| `guide.env.header.scopes` | Scopes | Ámbitos |
| `guide.env.header.what` | What it is | Qué es |
| `guide.env.supabaseUrl` | Your Supabase project address. Find it in Supabase under Project Settings, then API. | La dirección de su proyecto de Supabase. La encuentra en Supabase, en Project Settings y luego API. |
| `guide.env.supabaseKey` | The publishable key from the same page. It is built into the site and is meant to be public. | La clave publicable de la misma página. Se incluye en el sitio y está pensada para ser pública. |
| `guide.env.anthropic` | Optional. Your Claude API key, from the Anthropic Console. Without it the console is read-only and chat is off. Set a monthly spend limit there first. | Opcional. Su clave de la API de Claude, de la Consola de Anthropic. Sin ella la consola es de solo lectura y el chat no funciona. Antes, fije allí un límite de gasto mensual. |
| `guide.env.githubToken` | Optional. A fine-grained GitHub token for this repository only: Contents read and write, no Workflows, expiring within 90 days. Without it the console is read-only and Approve is off. | Opcional. Un token de GitHub de acceso detallado solo para este repositorio: Contents con lectura y escritura, sin Workflows, con vencimiento en 90 días o menos. Sin él la consola es de solo lectura y Aprobar no funciona. |
| `guide.env.githubRepo` | Needed with the token. The repository, written owner/name: martinezkelleymr/CleanConnect. | Se necesita junto con el token. El repositorio, escrito como propietario/nombre: martinezkelleymr/CleanConnect. |
| `guide.env.consoleEnabled` | Type true, in lowercase and nothing else, to turn the console on. Any other value keeps it off. | Escriba true, en minúsculas y nada más, para activar la consola. Cualquier otro valor la mantiene apagada. |
| `guide.env.consoleSecret` | A long random value that signs your console session. Make one with a password manager. If you change it, everyone is signed out of the console. | Un valor largo y aleatorio que firma su sesión de la consola. Créelo con un administrador de contraseñas. Si lo cambia, se cierra la sesión de todos en la consola. |
| ~~`guide.env.consolePassword`~~ | RETIRED (D15, 2026-12-12): not shown. History: A hash of your console password, not the password itself. Make it by running node scripts/hash-console-password.mjs in the project folder. The password needs at least 20 random characters and must be used nowhere else. | Un hash de su contraseña de la consola, no la contraseña. Créelo ejecutando node scripts/hash-console-password.mjs en la carpeta del proyecto. La contraseña necesita al menos 20 caracteres aleatorios y no debe usarse en ningún otro lugar. |
| `guide.env.jobSecret` | Optional. A long random value that signs background jobs. Use 64 random hex characters. Without it, agent jobs are off. | Opcional. Un valor largo y aleatorio que firma las tareas en segundo plano. Use 64 caracteres hexadecimales aleatorios. Sin él, las tareas de los agentes no funcionan. |
| `guide.env.budget` | Optional. The daily limit for AI spend, in US cents. If you leave it out, 150 applies (about $1.50 a day). | Opcional. El límite diario de gasto en IA, en centavos de dólar. Si no lo agrega, se usa 150 (unos $1.50 al día). |
| `guide.step2.title` | Redeploy the site | Vuelva a desplegar el sitio |
| `guide.step2.body` | New values only reach the site after a new deploy. In Netlify, open Deploys, then Trigger deploy, then Deploy site. Wait until it says Published. | Los valores nuevos solo llegan al sitio con un nuevo despliegue. En Netlify, abra Deploys, luego Trigger deploy y después Deploy site. Espere hasta que diga Published. |
| `guide.step2.credits` | Do this once, after every value is in. Each deploy uses one of about 20 monthly credits on the Free plan. | Hágalo una sola vez, cuando todos los valores estén cargados. Cada despliegue usa uno de unos 20 créditos mensuales del plan gratuito. |
| `guide.step3.title` | Set the Supabase URLs | Configure las direcciones de Supabase |
| `guide.step3.body` | In Supabase, open Authentication, then URL Configuration. Set the Site URL, then add the two redirect URLs. | En Supabase, abra Authentication y luego URL Configuration. Escriba la Site URL y agregue las dos Redirect URLs. |
| `guide.step3.siteUrl` | Site URL | Site URL |
| `guide.step3.redirectUrls` | Redirect URLs | Redirect URLs |
| `guide.step3.lowercase` | Type them in lowercase, exactly as shown, with no trailing slash and no wildcard. A capital letter or an extra slash makes sign-in fail. | Escríbalas en minúsculas, exactamente como se muestran, sin barra final y sin comodines. Una mayúscula o una barra de más hace que el inicio de sesión falle. |
| `guide.step4.title` | Turn on Google sign-in | Active el inicio de sesión con Google |
| `guide.step4.body` | In Supabase, open Authentication, then Sign In / Providers, then Google. Paste the Client ID and Client secret from Google Cloud and switch Google on. | En Supabase, abra Authentication, luego Sign In / Providers y después Google. Pegue el Client ID y el Client secret de Google Cloud y active Google. |
| `guide.step4.redirect` | In Google Cloud, add the callback address that Supabase shows on that page as an authorized redirect URI. | En Google Cloud, agregue como URI de redirección autorizada la dirección de retorno (callback) que Supabase muestra en esa página. |
| `guide.step5.title` | Create your account | Cree su cuenta |
| `guide.step5.body` | Sign up with your email and confirm it. You will give yourself the super_admin role in the next step. | Cree su cuenta con su correo y confírmelo. En el siguiente paso se otorgará el rol super_admin. |
| ~~`guide.step5.backup`~~ | RETIRED (D14, 2026-12-12): not shown. History: Then add a second authenticator on another device. If you lose the only one, you are locked out of the console. | (no ES needed) |
| `guide.step5.signup.action` | Open the sign-up page | Abrir la página de registro |
| ~~`guide.step5.enroll.action`~~ | RETIRED (D14, 2026-12-12): not shown. History: Open authenticator setup | (no ES needed) |
| ~~`guide.step5.order`~~ | RETIRED (D14, 2026-12-12): not shown. History: Do this before step 6. The role is only granted to an account that already has an authenticator. | (no ES needed) |
| `guide.step6.title` | Give yourself the super_admin role | Otórguese el rol super_admin |
| `guide.step6.body` | Only you can do this, in Supabase, never in the app. Open SQL Editor, paste the statement, replace YOUR-USER-ID with your user id (Authentication, then Users), and run it. | Solo usted puede hacerlo, en Supabase, nunca en la app. Abra SQL Editor, pegue la instrucción, reemplace YOUR-USER-ID con su id de usuario (Authentication y luego Users) y ejecútela. |
| `guide.step6.result` | UPDATE 1 means it worked. UPDATE 0 means the user id was not found: check the id in Authentication, then Users. | UPDATE 1 significa que funcionó. UPDATE 0 significa que no se encontró el id de usuario: revise el id en Authentication y luego Users. |
| `guide.step7.title` | Open the console | Abra la consola |
| `guide.step7.body` | Go to /console/. If you are signed in, it opens on its own and you will see the list of agents. | Vaya a /console/. Si ya inició sesión, se abre sola y verá la lista de agentes. |
| `guide.step7.open` | Open the console | Abrir la consola |
| `guide.stuck` | Stuck on a step? Check Netlify's deploy log or Supabase's Auth logs, then write to support@cleanconnect.com. | ¿Se atascó en un paso? Revise el registro de despliegue de Netlify o los registros de Auth de Supabase, y escriba a support@cleanconnect.com. |
| `offline.meta.title` | You're offline: CleanConnect | Sin conexión: CleanConnect |
| `offline.title` | You're offline | Sin conexión |
| `offline.body` | This page needs an internet connection. Check your Wi-Fi or mobile data and try again. | Esta página necesita conexión a internet. Revise su Wi-Fi o sus datos móviles e intente de nuevo. |
| `offline.retry` | Try again | Intentar de nuevo |
| `offline.banner` | You're offline. Some things won't work until you're back. | Está sin conexión. Algunas funciones no estarán disponibles hasta que vuelva. |
| `offline.restored` | You're back online. | Ya tiene conexión de nuevo. |
| `install.title` | Install CleanConnect | Instale CleanConnect |
| `install.body` | Open CleanConnect like an app, straight from your home screen. | Abra CleanConnect como una app, directo desde su pantalla de inicio. |
| `install.action` | Install | Instalar |
| `install.dismiss` | Not now | Ahora no |
| `install.installed` | CleanConnect is installed. | CleanConnect está instalada. |
| `install.ios.title` | Add CleanConnect to your Home Screen | Agregue CleanConnect a su pantalla de inicio |
| `install.ios.intro` | On iPhone, you add it from Safari in three taps. | En iPhone, se agrega desde Safari en tres toques. |
| `install.ios.step1` | Tap the Share button, a square with an arrow pointing up. On some iPhones it is under the ... menu. | Toque el botón Compartir, un cuadrado con una flecha hacia arriba. En algunos iPhone está en el menú ... |
| `install.ios.step2` | Scroll down and tap Add to Home Screen. | Desplácese hacia abajo y toque Agregar a pantalla de inicio. |
| `install.ios.step3` | Tap Add. CleanConnect now appears with your apps. | Toque Agregar. CleanConnect aparecerá entre sus apps. |
| `install.ios.done` | Got it | Entendido |
| `install.update.body` | A new version is ready. | Hay una versión nueva lista. |
| `install.update.action` | Reload | Recargar |
| `install.update.later` | Later | Más tarde |
| `install.region` | Install the app | Instalar la app |
| `install.ios.body` | Tap the Share button, then choose Add to Home Screen. | Toque el botón Compartir y elija Agregar a pantalla de inicio. |
| `pwa.update.title` | A new version is available | Hay una versión nueva disponible |
| `pwa.update.body` | Reload to get the latest CleanConnect. Finish what you are doing first. | Recargue para obtener la versión más reciente de CleanConnect. Antes, termine lo que está haciendo. |
| `pros.meta.title` | Find cleaning pros: CleanConnect | Buscar profesionales de limpieza: CleanConnect |
| `pros.meta.description` | Browse vetted cleaning pros in Miami-Dade, Broward and Palm Beach. This page is coming soon. | Explore profesionales de limpieza verificados en Miami-Dade, Broward y Palm Beach. Esta página estará disponible pronto. |
| `pros.title` | Find cleaning pros | Buscar profesionales de limpieza |
| `pros.status` | This page is coming soon. | Esta página estará disponible pronto. |
| `pros.body` | Soon you will be able to browse vetted pros near you. For now, tell us what you need and we will show you the price. | Pronto podrá explorar profesionales verificados cerca de usted. Por ahora, cuéntenos qué necesita y le mostraremos el precio. |
| `svc.meta.title` | Services: CleanConnect | Servicios: CleanConnect |
| `svc.meta.description` | The cleaning services you can book on CleanConnect in South Florida. Details are coming soon. | Los servicios de limpieza que puede reservar en CleanConnect en el sur de Florida. Los detalles estarán disponibles pronto. |
| `svc.title` | Services | Servicios |
| `svc.status` | Full details are coming soon. | Los detalles completos estarán disponibles pronto. |
| `svc.body` | These are the kinds of cleaning you can book. Prices and what is included will be listed here soon. | Estos son los tipos de limpieza que puede reservar. Pronto aquí verá los precios y lo que incluye cada uno. |
| `svc.type.standard` | Standard clean | Limpieza estándar |
| `svc.type.deep` | Deep clean | Limpieza profunda |
| `svc.type.moveOut` | Move-out clean | Limpieza de mudanza |
| `svc.type.turnover` | Vacation rental turnover | Limpieza entre huéspedes de alquiler vacacional |
| `avail.block.morning` | Morning | Mañana |
| `avail.block.afternoon` | Afternoon | Tarde |
| `avail.block.evening` | Evening | Noche |
| `avail.sameWeekdays` | Same hours Monday to Friday | Mismo horario de lunes a viernes |
| `avail.empty` | Set your hours to see jobs | Indique su horario para ver trabajos |
| `console.meta.title` | Agents: CleanConnect | Agentes: CleanConnect |
| `console.title` | Agent Console | Consola de agentes |
| `console.loading` | Checking your access... | Comprobando su acceso... |
| `console.retry` | Try again | Intentar de nuevo |
| `console.cancel` | Cancel | Cancelar |
| `console.error.generic` | Something went wrong. Nothing was changed. Try again. | Algo salió mal. No se cambió nada. Intente de nuevo. |
| `console.error.sessionEnded` | Your console session ended, so we opened a new one. Nothing was changed. Try your last step again. | Su sesión de la consola terminó, así que abrimos una nueva. No se cambió nada. Vuelva a intentar su último paso. |
| `console.disabled.title` | This page isn't available right now | Esta página no está disponible por ahora |
| `console.disabled.body` | Try again later. | Intente de nuevo más tarde. |
| `console.disabled.hint` | If you run this site, the setup guide explains how to turn it on. | Si usted administra este sitio, la guía de configuración explica cómo activarla. |
| `console.disabled.action` | Setup guide | Guía de configuración |
| ~~`console.mfa.title`~~ | RETIRED (D14, 2026-12-12): not shown. History: Verify it's you | (no ES needed) |
| ~~`console.mfa.body`~~ | RETIRED (D14, 2026-12-12): not shown. History: The console needs the 6-digit code from your authenticator app. | (no ES needed) |
| ~~`console.mfa.action`~~ | RETIRED (D14, 2026-12-12): not shown. History: Enter code | (no ES needed) |
| ~~`console.mfa.enroll.body`~~ | RETIRED (D14, 2026-12-12): not shown. History: You haven't set up an authenticator yet. It takes about a minute. | (no ES needed) |
| ~~`console.mfa.enroll.action`~~ | RETIRED (D14, 2026-12-12): not shown. History: Set up authenticator | (no ES needed) |
| ~~`console.password.title`~~ | RETIRED (D15, 2026-12-12): not shown. History: Console password | (no ES needed) |
| ~~`console.password.label`~~ | RETIRED (D15, 2026-12-12): not shown. History: Console password | (no ES needed) |
| ~~`console.password.hint`~~ | RETIRED (D15, 2026-12-12): not shown. History: This is not your account password. It is the long one from your password manager. | (no ES needed) |
| ~~`console.password.action`~~ | RETIRED (D15, 2026-12-12): not shown. History: Open console | (no ES needed) |
| ~~`console.password.error.wrong`~~ | RETIRED (D15, 2026-12-12): not shown. History: That password is not right. Check it and try again. | (no ES needed) |
| ~~`console.password.error.locked`~~ | RETIRED (D15, 2026-12-12): not shown. History: Too many tries. Wait 15 minutes, then try again. | (no ES needed) |
| `console.agents.title` | Agents | Agentes |
| `console.agents.lead` | Pick an agent to chat with. | Elija un agente para conversar. |
| `console.agents.empty` | No agents found. | No se encontraron agentes. |
| `console.agents.error` | We couldn't load the agents. Try again. | No pudimos cargar los agentes. Intente de nuevo. |
| `console.agents.back` | All agents | Todos los agentes |
| `console.agent.model` | Model | Modelo |
| `console.agent.personality` | Personality | Personalidad |
| `console.agent.knowledge` | Knowledge files | Archivos de conocimiento |
| `console.agent.open` | Chat with {name} | Conversar con {name} |
| `console.chat.title` | Chat with {name} | Conversar con {name} |
| `console.chat.empty` | Say hello or describe the change you want. | Salude o describa el cambio que desea. |
| `console.chat.input.label` | Message for {name} | Mensaje para {name} |
| `console.chat.send` | Send | Enviar |
| `console.chat.stop` | Stop | Detener |
| `console.chat.you` | You | Usted |
| `console.chat.writing` | {name} is writing... | {name} está escribiendo... |
| `console.chat.ready` | Reply ready. | Respuesta lista. |
| `console.chat.stopped` | Stopped. | Detenido. |
| `console.chat.error.network` | The connection dropped. Your message is still here. Send it again. | Se cortó la conexión. Su mensaje sigue aquí. Envíelo de nuevo. |
| `console.chat.error.rateLimited` | You're sending messages too fast. Wait a moment, then try again. | Está enviando mensajes muy rápido. Espere un momento e intente de nuevo. |
| `console.chat.error.refusal` | The agent couldn't help with that request. Try rewording it. | El agente no pudo ayudar con esa solicitud. Intente decirlo de otra manera. |
| `console.chat.error.tooLong` | The reply was cut short. Ask the agent to continue. | La respuesta se cortó. Pida al agente que continúe. |
| `console.budget.month.title` | Budget reached | Presupuesto alcanzado |
| `console.budget.month.body` | The monthly AI limit is used up. Chat and agent jobs are paused until {date}. Approve, Reject and Revert still work. | Se agotó el límite mensual de IA. El chat y las tareas de los agentes están en pausa hasta el {date}. Aprobar, Rechazar y Revertir siguen funcionando. |
| `console.budget.day.title` | Today's budget is used up | Se agotó el presupuesto de hoy |
| `console.budget.day.body` | Today's AI budget is used up. Chat and agent jobs resume after midnight (New York time). | Se agotó el presupuesto de IA de hoy. El chat y las tareas de los agentes vuelven después de la medianoche (hora de Nueva York). |
| `console.counter.approvals` | Approvals left today: {left} of {total}. | Aprobaciones restantes hoy: {left} de {total}. |
| `console.counter.deploys` | Deploys this month: {used} of {limit}. | Despliegues este mes: {used} de {limit}. |
| `console.counter.deploys.warn` | You are close to the monthly deploy limit. Batch your changes into one proposal. | Está cerca del límite mensual de despliegues. Agrupe sus cambios en una sola propuesta. |
| `console.counter.deploys.blocked` | The monthly deploy limit is reached. Approve is paused until next month. | Se alcanzó el límite mensual de despliegues. Aprobar está en pausa hasta el próximo mes. |
| `console.counter.approvals.none` | No approvals left today. Try again after midnight (New York time). | No quedan aprobaciones hoy. Intente de nuevo después de la medianoche (hora de Nueva York). |
| `console.proposal.title` | Proposed change | Cambio propuesto |
| `console.proposal.files` | Files changed: {count} | Archivos modificados: {count} |
| `console.proposal.file.added` | Added | Agregado |
| `console.proposal.file.modified` | Changed | Modificado |
| `console.proposal.file.deleted` | Deleted | Eliminado |
| `console.proposal.diff.label` | Changes to {path} | Cambios en {path} |
| `console.proposal.diff.added` | Added line | Línea agregada |
| `console.proposal.diff.removed` | Removed line | Línea eliminada |
| `console.proposal.diff.added.short` | Added | Agregada |
| `console.proposal.diff.removed.short` | Removed | Eliminada |
| `console.proposal.warning.title` | Approve saves this change to main and deploys the site. | Aprobar guarda este cambio en main y despliega el sitio. |
| `console.proposal.warning.body` | The change goes live in a few minutes and may use a deploy credit. You have {left} approvals left today. Reject it if you are not sure. | El cambio se publica en unos minutos y puede usar un crédito de despliegue. Le quedan {left} aprobaciones hoy. Rechácelo si no está seguro. |
| `console.approve.action` | Approve | Aprobar |
| `console.approve.confirm.title` | Approve this change? | ¿Aprobar este cambio? |
| `console.approve.confirm.body` | It will be saved to main and the site will deploy. To undo it later you need Revert, which is another approval. | Se guardará en main y el sitio se desplegará. Para deshacerlo después necesitará Revertir, que es otra aprobación. |
| `console.approve.confirm.action` | Approve and deploy | Aprobar y desplegar |
| `console.approve.working` | Saving to main... | Guardando en main... |
| `console.approve.success.title` | Change saved. Deploying now. | Cambio guardado. Desplegando ahora. |
| `console.approve.success.body` | It is saved to main. Netlify is deploying it and it should be live in a few minutes. | Está guardado en main. Netlify lo está desplegando y debería estar publicado en unos minutos. |
| `console.approve.success.link` | View the commit on GitHub | Ver el commit en GitHub |
| `console.reject.action` | Reject | Rechazar |
| `console.reject.confirm.title` | Reject this change? | ¿Rechazar este cambio? |
| `console.reject.confirm.body` | The proposal is discarded. Nothing is saved or deployed. The agent can propose a new one. | La propuesta se descarta. No se guarda ni se despliega nada. El agente puede proponer otra. |
| `console.reject.confirm.action` | Reject change | Rechazar cambio |
| `console.reject.done` | Proposal rejected. Nothing was saved. | Propuesta rechazada. No se guardó nada. |
| `console.error.stale.title` | The code changed after this proposal | El código cambió después de esta propuesta |
| `console.error.stale.body` | A newer version of these files was saved, so this change was not applied. Nothing was changed. Ask the agent to redo it on the latest code. | Se guardó una versión más nueva de estos archivos, así que este cambio no se aplicó. No se cambió nada. Pida al agente que lo rehaga con el código más reciente. |
| `console.error.stale.action` | Ask the agent to redo it | Pedir al agente que lo rehaga |
| `console.error.commit` | The change didn't go through. Nothing was saved. Try again. | El cambio no se completó. No se guardó nada. Intente de nuevo. |
| `console.error.githubAuth` | GitHub refused the request. The token may have expired. Check it in Netlify, then try again. | GitHub rechazó la solicitud. Es posible que el token haya vencido. Revíselo en Netlify e intente de nuevo. |

## 12. Definition of done

1. **Fits the decisions:** no new server; no secret in any string; the guide never shows a value; D6 respected (the guide forbids any other Supabase key without using the forbidden variable name).
2. **Tests:** `npx vitest run tests/unit/i18n` run after editing (result in the hand-off). E2E notes are in section 10 for Tessa; no E2E written here.
3. **Security:** names only, no values; the Agents link is cosmetic and the server is the gate; console non-200 screens leak nothing; points for Argus in the hand-off.
4. **Accessibility:** per-screen notes in sections 2 to 9. Axe will run once Piper builds the pages.
5. **Bilingual:** every string has EN and ES with identical keys; ES is a draft pending Maria.
6. **Performance:** all pages are static HTML; the console loads its own module only on `/console/`.
7. **Docs:** this spec is new; `src/i18n/README.md` key-group table needs the new prefixes (not in my file list; see hand-off).
8. **Small and reversible:** docs and two catalogs only.
9. **Hand-off:** below, in the report message.
