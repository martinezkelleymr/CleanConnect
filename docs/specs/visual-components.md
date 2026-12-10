# Visual components (Wave 1, Wave 2 fix round, Wave 4 pro area + fix round)

Owner: Sable (ui-designer). **Console styles are not here: they live in `src/console/console.css` (Argus: the console loads no file the Agent Console can write). Do not add console-only rules to `styles/`.** Styles: `styles/components.css` (sections "Wave 1 additions" and "Wave 2"). Tokens only; one token added in Wave 2 (`--cc-text-14`). No new fonts, images or assets.

Rules for all of these:
- Solid surfaces. Glass only on `.site-header`, `.glass` and `.approve-bar` (small). Dialogs, sheets, install card and update bar are solid on purpose (text-heavy, and large blurred areas cost too much on mid-range Android). Blur is never animated.
- `prefers-reduced-transparency` makes glass solid; `prefers-contrast: more` gives 2px label-colored borders; `prefers-reduced-motion` stops the only animations (spinner, skeleton pulse). The streaming caret never animates.
- `forced-colors: active` replaces every `box-shadow` cue (current page underline, selected agent bar, diff rails) with a border, and selected toggles use `Highlight`/`HighlightText`.
- Targets are 44px for links and buttons. Spanish runs 20-30% longer: every layout wraps; never set fixed widths on text.
- Every list with `list-style: none` gets `role="list"` in the markup (Safari/VoiceOver drops list semantics otherwise).
- Generated glyphs (`::before`/`::after`) always have an empty alt text through a `content: "x" / ""` override (last block of `components.css`). The real meaning is always also in text.

## Contrast (computed with `knowledge/.../02-contrast.mjs`, WCAG 2.2)
Glass rows use the worst-case backdrop: black behind light glass, white behind dark glass (`glass-thick` = surface at 94%, `glass-regular` = 88%).

| Pair | Light | Dark |
|---|---|---|
| label on surface / on success-bg / danger-bg / info-bg | >= 14.8 | >= 13.8 |
| label on warning-bg / surface-2 | 15.51 / 16.08 | 13.96 / 13.07 |
| label on glass-thick / glass-regular (worst case) | 14.93 / 12.89 | 12.32 / 10.07 |
| label-secondary on bg / surface / surface-2 | 6.7 / 7.45 / 7.04 | 8.1 / 7.00 / 6.26 |
| label-secondary on glass-thick (worst case) | 6.54 | 5.90 |
| **danger text on surface** (field error, `.msg__error`) | **6.54** | **7.14** |
| **danger text on glass-thick (worst case)** | **5.74** | **6.02** |
| danger on surface-2 / on bg | 6.18 / 5.84 | 6.39 / 8.26 |
| danger on danger-bg (diff `-`, badge) | 5.72 | 7.33 |
| success on surface / surface-2 / success-bg | 6.54 / 6.18 / 5.76 | 9.54 / 8.53 / 9.05 |
| warning on surface / surface-2 / warning-bg | 6.33 / 5.98 / 5.77 | 10.22 / 9.14 / 9.76 |
| info on surface-2 (summary badge) | 6.75 | 7.77 |
| accent (ghost "Log in") on surface | 7.14 | 8.69 |
| **accent on glass-regular (worst case, header)** | **5.41** | **5.99** |
| brand on surface (guide eyebrow) / surface-2 | 6.28 / 5.93 | 8.74 / 7.82 |
| on-brand on brand (steps, avatar, user bubble, avail on, install icon) | 6.28 | 9.14 |
| bg on info / warning / danger (glyph discs: budget, alert, `.msg__error`) | 6.38 / 5.65 / 5.84 | 10.05 / 11.82 / 8.26 |
| Control border vs surface (avail off, chip, diff frame, code block) | 3.67 | 3.13 to 3.5 |

## Site header, menu and footer
Four links only (Find pros, Services, How it works, Resources) plus a ghost auth link ("Log in" / "Your account"; text from `nav.login`, URL `/auth/login/`). The Agents link is added by JS for `super_admin` only and is never in static HTML. The Guide lives in the footer and Resources, not in the header.

One DOM for every width: `.brand`, `.nav-toggle`, then `.nav-panel` holding `.site-nav`, `.header-auth` and `.nav-panel__lang` (the language toggle).
- Wide: `.nav-panel` is `display: contents`, so the three groups sit in the header row. The toggle is not displayed.
- Collapsed (below 56rem; below 64rem when `<html lang="es">`): logo + Menu button. The panel opens under the bar, rows are 44px, and the panel scrolls inside the viewport (`max-height` from `100dvh`). The language toggle lives in the panel.
- State comes only from `aria-expanded` on `.nav-toggle`. The toggle ships `hidden`; JS removes `hidden`, sets `aria-expanded="false"`, `aria-controls="nav-panel"`, and flips it on click and Escape. With no JS the toggle stays hidden and the panel is always visible (nothing breaks). The closed state uses `:has()`; a browser without it just shows the panel.
- `.header-auth` has a `min-width` so "Log in" to "Your account" does not shift the row.
- The header is sticky only at `(min-width: 48rem) and (min-height: 40rem)`; static otherwise (landscape phones, 200% zoom). `scroll-padding-top` (from `--cc-header-h`) is set only in that same query in `base.css`; Piper keeps `--cc-header-h` in sync with a ResizeObserver.
- **One row above the collapse point, in both languages.** `.brand`, `.header-auth` and `.nav-panel__lang` are `flex: none`; `.site-nav` is `flex: 1 1 0; min-width: 0`, so it takes only what is left and the language toggle can never drop to a second row. Links are 15px with 8px padding until the roomy size: English 17px from 64rem, Spanish 17px from 75rem (Spanish labels are ~25% longer and need about 1075px at 17px). Measured one-row widths: English 15px needs about 840px (so collapse below 56rem, not 48rem); Spanish 15px needs about 985px (fits 1024). Below 22.5rem the header gap and Menu padding shrink so logo and Menu share one row at 320px. If a label is ever much longer, the nav's own list wraps (graceful at large text) instead of pushing auth or the language toggle down.
- Header height measured: 61px collapsed, 63px expanded, at 320, 768, 1024 and 1280, in EN and ES.

```html
<header class="site-header">
  <a class="brand" href="/"><span class="brand__mark" aria-hidden="true">C</span>CleanConnect</a>
  <button type="button" class="nav-toggle" hidden aria-expanded="false" aria-controls="nav-panel">Menu</button>
  <div class="nav-panel" id="nav-panel">
    <nav class="site-nav" aria-label="Main"><ul role="list">
      <li><a href="/book" aria-current="page">Find pros</a></li><li><a href="/services">Services</a></li>
      <li><a href="/how-it-works">How it works</a></li><li><a href="/resources">Resources</a></li>
    </ul></nav>
    <div class="header-auth"><a class="btn btn--ghost" href="/auth/login/">Log in</a></div>
    <div class="nav-panel__lang"><div class="lang-toggle" role="group" aria-label="Language"><button type="button" aria-pressed="true">EN</button><button type="button" aria-pressed="false">ES</button></div></div>
  </div>
</header>
```
Footer: one column on phones (below 40rem), then as many 9.5rem columns as fit. Column titles are `<p class="footer-col__title">` labelled into the `<nav>` with `aria-labelledby` (not headings: the footer would otherwise add h2s). Every page carries the help block with a `mailto:` link.
```html
<footer class="site-footer">
  <p class="footer-help">Need help? <a href="mailto:help@example.com">Email us</a></p>
  <div class="footer-grid">
    <nav aria-labelledby="f1"><p class="footer-col__title" id="f1">Company</p>
      <ul class="footer-links" role="list"><li><a href="/about">About</a></li><li><a href="/contact">Contact</a></li></ul></nav>
  </div>
  <p class="footer-legal">&copy; CleanConnect. South Florida.</p>
</footer>
```
Banners and bars above the header:
```html
<div class="banner banner--success" role="status">You are back online.</div>        <!-- default .banner = warning (offline) -->
<div class="update-bar" role="status"><p>A new version is ready.</p><button class="btn btn--secondary" type="button">Reload</button><button class="btn btn--ghost" type="button">Later</button></div>
```
`.update-bar` is in the flow (never fixed), so it cannot cover focus.

## Resources: link-list cards
The link's name comes from its **content** (title, then description, then the hidden new-tab text). **Do not put `aria-labelledby` or `aria-label` on a card**: it was the cause of axe `label-content-name-mismatch`. The chevron and the external arrow are **drawn in CSS** (borders and gradients), so there is no glyph text anywhere in the card, nothing extra for a screen reader, and no alt-text override to keep in sync. `id`s on the title and description are not needed. External cards get a hidden "(opens in a new tab)" span inside the description. When several cards repeat the same action word (for example "Read"), add a hidden card-name suffix.
```html
<ul class="link-list" role="list">
  <li><a class="link-card" href="/resources/prep"><span class="link-card__title">Prepare your home</span><span class="link-card__desc">A 5-minute checklist before your pro arrives.</span></a></li>
  <li><a class="link-card link-card--external" href="https://example.org" target="_blank" rel="noopener noreferrer"><span class="link-card__title">Florida rules</span><span class="link-card__desc">Official guidance.<span class="visually-hidden"> (opens in a new tab)</span></span></a></li>
</ul>
```
Text from `res.external` goes in the hidden span. States: hover (brand border), pressed (scale .985), focus-visible (global ring). The chevron and the arrow are decorative drawings. In forced colors they use `LinkText`; in right-to-left the chevron flips.

## Guide: numbered steps
The number is drawn by a CSS counter (alt-empty) and the title carries a visually-hidden "Step n" (`how.step.label`), so it is not read twice or shown twice.
```html
<ol class="steps" role="list">
  <li class="steps__item"><h3 class="steps__title"><span class="visually-hidden">Step 1: </span>Tell us about your home</h3><p>Size, rooms and any pets.</p></li>
</ol>
```
One step per screen (`.guide-step`): a progress eyebrow, an `h2` with the `.steps__title--h2` modifier, text and two actions.
```html
<section class="guide-step" aria-labelledby="gs">
  <p class="guide-step__eyebrow">Step 2 of 5</p>
  <h2 class="steps__title steps__title--h2" id="gs">Pick a day</h2>
  <p>...</p>
  <div class="guide-step__actions"><a class="btn btn--secondary" href="...">Back</a><a class="btn btn--primary" href="...">Next</a></div>
</section>
```
Plus `.note` for a quiet aside (neutral rail, not a warning): `<p class="note">Tip text.</p>`, and `<a class="back-link" href="...">Back to guides</a>`.

## How it works: customers / pros
```html
<div class="split">
  <section class="split__col" aria-labelledby="c"><p class="split__eyebrow">For customers</p><h2 id="c">Book in a minute</h2><ol class="steps" role="list">...</ol></section>
  <section class="split__col" aria-labelledby="p"><p class="split__eyebrow">For pros</p><h2 id="p">Fill your week</h2><ol class="steps" role="list">...</ol></section>
</div>
```
One column on phones, two from 48rem.

## Pro cards and service cards
The rating is read as one phrase; the visual copy is hidden from assistive tech.
```html
<ul class="pro-grid" role="list"><li>
  <article class="pro-card">
    <div class="pro-card__head"><span class="avatar" aria-hidden="true">MR</span><div><h3 class="pro-card__name">Maria R.</h3>
      <span class="rating"><span aria-hidden="true">4.9 <span class="rating__count">(128)</span></span><span class="visually-hidden">4.9 out of 5, 128 reviews</span></span></div></div>
    <p class="pro-card__areas">Miami-Dade, Broward</p>
    <div class="pro-card__foot"><span class="price-from"><span class="price-from__label">From</span><span class="price-from__amount">$120</span></span><a class="btn btn--secondary" href="#">View<span class="visually-hidden"> Maria R.</span></a></div>
  </article></li></ul>
```
Repeated "View"/"Book" actions carry the hidden card-name suffix. `.service-card` follows the same pattern.

## Badges, buttons
`.badge--info | --success | --warning | --danger` add a glyph (check, "!", multiplication sign) plus text. `.btn--danger` stays for real destructive actions elsewhere; Reject in the console is `btn--secondary`. `.btn--ghost` is the header "Log in" button (accent text, 5.41:1 worst case on glass).

## Alerts, notes, empty and loading states
`.alert--info | --error | --warning | --success` (glyph disc + 5px rail). `.empty-state` (dashed card, title, text, optional action). Skeletons: put `aria-busy="true"` on the list, with one polite status outside it; shapes carry no text and pulse only when motion is allowed.
```html
<p class="visually-hidden" role="status">Loading your jobs</p>
<ul role="list" aria-busy="true"><li class="skeleton-card"><span class="skeleton skeleton--title"></span><span class="skeleton"></span><span class="skeleton skeleton--short"></span></li></ul>
<div class="empty-state"><h2 class="empty-state__title">No time blocks yet</h2><p>Choose when you can work.</p><button class="btn btn--primary" type="button">Add hours</button></div>
```

## Dialog and bottom sheet
Native `<dialog>` with `showModal()` (focus trap, Esc, inert page). Cancel is the default focus (`autofocus`); confirm is second. Below 40rem add `.sheet` to dock it to the bottom (full width, top radius, home-indicator padding, grabber). Actions stack full width on phones. The backdrop is a dim, never a blur; body scroll locks while open.
```html
<dialog class="dialog sheet" aria-labelledby="dt">
  <form method="dialog"><h2 class="dialog__title" id="dt">Approve and deploy?</h2>
    <div class="dialog__body"><p>This commits to main and deploys.</p></div>
    <div class="dialog__actions"><button class="btn btn--secondary" value="cancel" autofocus>Cancel</button><button class="btn btn--primary" value="ok">Approve</button></div></form>
</dialog>
```

## Install card
```html
<section class="install-card" aria-labelledby="ic"><span class="install-card__icon" aria-hidden="true">C</span>
  <div><h2 class="install-card__title" id="ic">Install CleanConnect</h2><p class="install-card__text">Faster, and works offline.</p></div>
  <ol class="install-card__steps"><li>Tap Share.</li><li>Tap Add to Home Screen.</li></ol>   <!-- iOS variant only -->
  <div class="install-card__actions"><button class="btn btn--primary" type="button">Install</button><button class="btn btn--ghost" type="button">Not now</button></div></section>
```

## Weekly availability (pro)
Days are rows, time blocks are columns, so phones keep 44px targets. Slot labels are visible text from `Intl` (EN "8 AM–12 PM", "12–4 PM", "4–8 PM"; ES equivalents) and wrap inside ~72px columns (the button grows). Column headers (Morning / Afternoon / Evening) are visible and not `aria-hidden`. One outer `role="group"`; no per-row group. Each button name starts with a hidden day ("Monday 8 AM–12 PM"). On = filled brand, 2px border and a check; off = open circle. In forced colors, on = `Highlight`.
```html
<div class="avail__tools"><button type="button" class="btn btn--secondary">Same hours every weekday</button></div>
<div class="avail" role="group" aria-labelledby="av">
  <p id="av" class="visually-hidden">Weekly availability</p>
  <div class="avail__head"><span class="visually-hidden">Day</span><span>Morning</span><span>Afternoon</span><span>Evening</span></div>
  <div class="avail__row">
    <span class="avail__day" aria-hidden="true">Mon</span>
    <button type="button" class="avail__slot" aria-pressed="true"><span class="visually-hidden">Monday </span>8 AM–12 PM</button>
    <button type="button" class="avail__slot" aria-pressed="false"><span class="visually-hidden">Monday </span>12–4 PM</button>
    <button type="button" class="avail__slot" aria-pressed="false"><span class="visually-hidden">Monday </span>4–8 PM</button>
  </div>
</div>
```
Empty state (no blocks chosen yet): `.empty-state` above.

## Pro job card
Badge = status, button = action. Only the next job has a primary button. States: `job-card--next` (2px brand border), `--queued` (dashed, muted, no start button), `--completed` (muted, success rail plus the "Completed" badge with a check). Wave 4 adds `--needs-answer` (5px warning rail, badge `badge--warning` "Needs your answer", buttons Accept (primary) and Decline (secondary)), `--progress` (5px info rail, badge `badge--info`, Open job) and `--past` (dashed, muted, view only: completed, cancelled, expired). Group headings use `.job-group__title` on an `h3`. Times use en dashes.
```html
<ul class="job-list" role="list">
<li><article class="job-card job-card--next">
  <div class="job-card__head"><span class="job-card__time">10:00–10:30</span><span class="badge badge--info">Scheduled</span></div>
  <h3 class="job-card__title">Standard clean, 2 bed / 2 bath</h3>
  <dl class="job-card__meta"><div><dt>Address</dt><dd>123 Ocean Dr, Miami</dd></div><div><dt>Customer</dt><dd>Ana G.</dd></div><div><dt>Pay</dt><dd class="job-card__pay">$96.00</dd></div></dl>
  <div class="job-card__actions"><button class="btn btn--primary" type="button">On my way<span class="visually-hidden"> – Ana G., 10:00</span></button><a class="btn btn--secondary" href="#">Details<span class="visually-hidden"> – Ana G., 10:00</span></a></div>
</article></li>
<li><article class="job-card job-card--queued">...<span class="badge badge--info">Queued</span>... <a class="btn btn--secondary" href="#">Details</a></article></li>
<li><article class="job-card job-card--completed">...<span class="badge badge--success">Completed</span>...</article></li>
</ul>
```

## Pro area (Wave 4, `/pro/`)
Solid surfaces, no blur. All new rules are at the end of `components.css` ("Wave 4 additions").

**Tab bar** (Jobs, Hours, Profile): `role="tablist"` of three `button.pro-tab[role="tab"]` with `aria-selected`; the panel is `.pro-panel[role="tabpanel"]`. Three equal columns, 48px high, text wraps (Spanish "Trabajos / Horario / Perfil" fit at 320px and at 200% text). Selected = filled brand with on-brand text (6.28:1 light, 9.14:1 dark; a filled shape, not color alone), `Highlight` in forced colors. It sits in the flow (not fixed), so it never covers focus.
```html
<div class="pro-tabs" role="tablist" aria-label="Pro sections">
  <button class="pro-tab" role="tab" id="t-jobs" aria-selected="true" aria-controls="p-jobs">Jobs</button>
  <button class="pro-tab" role="tab" id="t-hours" aria-selected="false" aria-controls="p-hours" tabindex="-1">Hours</button>
  <button class="pro-tab" role="tab" id="t-profile" aria-selected="false" aria-controls="p-profile" tabindex="-1">Profile</button></div>
<section class="pro-panel" role="tabpanel" id="p-jobs" aria-labelledby="t-jobs" tabindex="0">...</section>
```
**Expired badge**: `<span class="badge badge--expired">Expired</span>` (hollow circle, text, neutral surface; label-secondary on surface-2 7.04 light, 6.26 dark). `badge--cancelled` and `badge--neutral` share the look without the circle. Use it on a past `requested` booking and on past job rows.

**Hours editor** (seven days, spec 8.4; different from `.avail`, which is the slot grid): `ul.hours` > `li.hours-day` with `.hours-day__head` (`h3.hours-day__name` plus **Add hours** `btn--secondary`), then `p.hours-day__none` or `ul.hours-blocks` > `li.hours-block` (`.hours-block__range` and a `btn--ghost` Remove, 44px). Add-hours sheet: `fieldset.presets` of `button.preset[aria-pressed]` (name plus `<small>` times; selected = filled with a check) and `.field-pair` holding the From and To selects. Undo after Remove: `.toast[role="status"]` with a `btn--secondary` Undo, in the flow below the list, with no timer.
```html
<ul class="hours" role="list"><li class="hours-day">
  <div class="hours-day__head"><h3 class="hours-day__name">Monday</h3><button class="btn btn--secondary" type="button">Add hours<span class="visually-hidden"> Monday</span></button></div>
  <ul class="hours-blocks" role="list"><li class="hours-block"><span class="hours-block__range">9:00 AM to 5:00 PM</span><button class="btn btn--ghost" type="button">Remove<span class="visually-hidden"> Monday 9:00 AM to 5:00 PM</span></button></li></ul>
</li></ul>
<div class="toast" role="status"><p>Hours removed.</p><button class="btn btn--secondary" type="button">Undo</button></div>
```
**Taking jobs switch**: `button.switch[role="switch"][aria-checked]` with `<span class="switch__track"></span>` and visible text that includes the state ("Taking jobs: On"). Status card: reuse `.card` with `.job-card__meta` for the `<dl>`.

## Offline page
No inline script (CSP). "Try again" is a plain link to the same page; `href=""` reloads it.
```html
<main id="main" class="page container"><div class="offline">
  <div class="offline__mark" aria-hidden="true"></div>
  <h1 class="offline__title">You are offline</h1><p>Your saved bookings are still here. We will reconnect when you are back online.</p>
  <div class="cluster"><a class="btn btn--primary" href="">Try again</a></div>
</div></main>
```
Uses only `main.css`, so the service worker can precache it.

## Console
Headings: `h1` = `console.title`; `h2` = `console.agents.title`. Agent cards sit under that `h2`.

Layout: phone (below 60rem) with no agent selected shows `.agent-cards`; desktop (60rem and up) shows the sidebar (`.console__side` > `.agent-list` of `.agent-row`) plus `.console__main`. CSS hides the list that does not belong to the width. The sidebar is sticky only at `(min-width: 60rem) and (min-height: 40rem)`.
```html
<ul class="agent-cards" role="list"><li><article class="agent-card" aria-labelledby="a1">
  <h3 class="agent-card__name" id="a1">Sable</h3>
  <dl class="agent-card__meta"><div><dt>Model</dt><dd>sonnet</dd></div><div><dt>Personality</dt><dd>Sees in light, depth and materials.</dd></div><div><dt>Knowledge files</dt><dd>7</dd></div></dl>
  <button class="btn btn--primary" type="button">Chat with Sable</button></article></li></ul>
```
Card rows wrap label over value at 200% text; the button is full width. Leave the chat with `<a class="back-link" href="...">All agents</a>`.

Sidebar rows (selected = `aria-current="true"`: 2px brand border, left bar, a check after the name; in forced colors a thicker start border):
```html
<ul class="agent-list" role="list"><li><button type="button" class="agent-row" aria-current="true">
  <span class="agent-row__name">Sable</span><span class="agent-row__meta"><span class="chip">sonnet</span></span>
  <span class="agent-row__line">Sees in light, depth and materials.</span><span class="agent-row__count">7 knowledge files</span></button></li></ul>
```
Chat: `role="log"` with a polite live region for finished messages. The streaming message has `aria-busy="true"` and `aria-live="off"` (tokens are not announced one by one); when it ends, the builder clears both and the final text is announced once through the separate `role="status"` line under the log. The caret is static. A failed message gets `.msg--failed`, an inline error with a retry button. Send and Stop swap in the same slot.
```html
<div class="chat" role="log" aria-live="polite" aria-label="Conversation">
  <div class="msg msg--user msg--failed"><span class="msg__who">You</span><p class="msg__body">Add a footer link.</p>
    <p class="msg__error">Not sent. <button class="btn btn--secondary" type="button">Try again</button></p></div>
  <div class="msg msg--agent" aria-busy="true" aria-live="off"><span class="msg__who">Sable</span><p class="msg__body">Working on it</p></div>
</div>
<p class="chat-status" role="status"></p>
<form class="chat-composer"><label class="visually-hidden" for="m">Message</label><textarea id="m" rows="2"></textarea>
  <button class="btn btn--primary" type="submit">Send</button><button class="btn btn--secondary btn--stop" type="button" hidden>Stop</button></form>
```
Diff viewer: one `<details class="diff-file">` per file (the first is `open`). The summary is a 44px target holding an `h3` path, a status badge (Added = `badge--success`, Changed = `badge--info`, Deleted = `badge--danger`) and the stat. The table is `role="presentation"`; line-number cells are `aria-hidden="true"`; the sign cell holds a short visually-hidden "Added"/"Removed" (`console.proposal.diff.added.short` / `.removed.short`). Mono text is 14px. Add/del also differ by the glyph and a 4px rail, not only color (a border in forced colors). Under 40rem add `diff--wrap` to wrap long lines (`pre-wrap`, `overflow-wrap: anywhere`, width 100%); from 40rem the `.diff__scroll` region scrolls sideways and gets `tabindex="0"` (add it only when it overflows) with a label.
```html
<section class="diff diff--wrap" aria-label="Changes">
  <details class="diff-file" open>
    <summary><h3 class="diff-file__path">styles/components.css</h3><span class="badge badge--info">Changed</span><span class="diff__stat">+12 −3</span></summary>
    <div class="diff__scroll" role="region" tabindex="0" aria-label="Changes to styles/components.css">
      <table class="diff__table" role="presentation"><tbody>
        <tr class="diff__hunk"><td colspan="4">@@ -10,3 +10,4 @@</td></tr>
        <tr class="diff__line--ctx"><td class="diff__ln" aria-hidden="true">10</td><td class="diff__ln" aria-hidden="true">10</td><td class="diff__sign"></td><td class="diff__code">.a { color: red; }</td></tr>
        <tr class="diff__line--del"><td class="diff__ln" aria-hidden="true">11</td><td class="diff__ln" aria-hidden="true"></td><td class="diff__sign"><span class="visually-hidden">Removed </span></td><td class="diff__code">.b { top: 0; }</td></tr>
        <tr class="diff__line--add"><td class="diff__ln" aria-hidden="true"></td><td class="diff__ln" aria-hidden="true">11</td><td class="diff__sign"><span class="visually-hidden">Added </span></td><td class="diff__code">.b { top: 1px; }</td></tr>
      </tbody></table>
    </div>
  </details>
</section>
```
Counters and the Approve / Reject bar. The counters are a normal block above the bar (`role="status"`). The sticky part is one warning line plus the buttons. Reject is `btn--secondary`, Approve is primary; the confirm dialog's Cancel has default focus. The bar is sticky only at `(min-width: 40rem) and (min-height: 36rem)`, otherwise it sits in the flow. When sticky, the page gets `scroll-padding-bottom: calc(var(--approve-bar-h, 12rem) + 1rem)`; Linus sets `--approve-bar-h` from a ResizeObserver.
```html
<div class="counters" role="status"><dl class="counters__list">
  <div><dt>Deploys this month</dt><dd>7 of 18</dd></div><div><dt>Spend this month</dt><dd>$4.20</dd></div></dl></div>
<div class="approve-bar" role="group" aria-label="Review decision">
  <p class="approve-bar__note"><strong>This commits to main and deploys.</strong></p>
  <div class="approve-bar__actions"><button class="btn btn--secondary" type="button">Reject</button><button class="btn btn--primary" type="button">Approve</button></div>
</div>
```
Budget banner. The deploy limit is `max="18"`, warn from 15, stop at 18. The state is a text line as well as the glyph. Label the meter and give it a spoken value.
```html
<div class="budget budget--warn" role="status">
  <div class="budget__row"><span class="budget__label">Deploys this month</span><span>15 of 18</span></div>
  <progress class="budget__meter" max="18" value="15" aria-label="Deploys used" aria-valuetext="15 of 18">15 of 18</progress>
  <p class="budget__state">Almost at the monthly limit.</p>
</div>
```
Code block (copy values such as a command): wraps, 15px mono, a 44px copy button, and a live status.
```html
<div class="code-block"><pre><code>npm run build</code></pre>
  <div class="code-block__bar"><button class="btn btn--secondary code-block__copy" type="button">Copy</button><p class="code-block__status" role="status"></p></div></div>
```
Env table (names and status only, never values). Cells wrap (`overflow-wrap: anywhere`, `min-width: 0`, single `minmax(0, 1fr)` column in the card layout), so a long variable name or description never widens the page (the 3px overflow at 320px on /guide/ is fixed). Under 40rem each row is a card. Because changing `display` can drop table semantics, the markup carries explicit roles, and each cell has `data-label` for the visible card label.
```html
<table class="env-table" role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">Variable</th><th role="columnheader">Scope</th><th role="columnheader">Status</th></tr></thead>
  <tbody role="rowgroup"><tr role="row"><td role="cell" data-label="Variable"><code>ANTHROPIC_API_KEY</code></td><td role="cell" data-label="Scope">Functions</td><td role="cell" data-label="Status"><span class="badge badge--success">Set</span></td></tr></tbody></table>
```

## Wave 5 (small round): styled by the markup the pages emit
Piper's markup is the contract; the CSS follows it ("Wave 5" block at the end of `components.css`). No renames needed.
- **Tabs:** any `[role="tablist"]` is the segmented pill (3 equal columns) and any `[role="tab"]` child is a pill; `aria-selected="true"` = filled brand (a filled shape, not color alone; `Highlight` in forced colors). `.pro-tabs` / `.pro-tab` still work. A `.btn.btn--secondary` on a tab is overridden (no border or shadow). Focus ring sits inside the pill.
- **Switch:** `button[role="switch"][aria-checked]` with only text inside (as `/pro/` has) gets a drawn track and thumb (`::after`, state text always visible, 44px high). `.switch` with `.switch__track` still works. Forced colors: `ButtonText` off, `Highlight` on. Reduced motion: no slide.
- **Bottom sheet:** below 40rem, `dialog.dialog` and `dialog.sheet` dock to the bottom (grabber, safe-area padding, full-width stacked actions, a 250ms slide-up; none under reduced motion). From 40rem they stay centered. The confirm `dialog.card` (alertdialog) stays a centered card. `fieldset` inside `.dialog` has no native border.
- **`.pro-bio`:** `white-space: pre-line` plus `overflow-wrap: anywhere`; works on a `<p>` or an inline `<span>`.
- **ZIP groups:** `details.card > summary` + `label.choice` rows. The summary is a 44px target with a drawn chevron (`content` alt text empty). Open groups show a 2 to 3 column grid in browsers with `::details-content` (Chrome 131+, Safari 18.4+); others get one column. Closed groups have no stray gap.
- **Checked:** reduced motion (tabs, switch, sheet), forced colors (tabs, switch, sheet border and grabber, chevron), `prefers-contrast: more` (2px borders on tabs, switch track, ZIP cards). Rendered `/pro/` and `/bookings/` from `dist/` at 390 and 1280 with injected state (no sign-in in the sandbox).
