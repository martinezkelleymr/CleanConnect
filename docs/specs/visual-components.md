# Visual components (Wave 1)

Owner: Sable (ui-designer). Styles: `styles/components.css` (section "Wave 1 additions"). Tokens only; no new fonts, images or assets.
Rules for all of these: solid surfaces; glass only on `.site-header`, `.glass` and `.approve-bar`; `prefers-reduced-transparency` makes them solid; `prefers-contrast: more` gives 2px label-colored borders; `prefers-reduced-motion` stops the only animation (streaming caret). Targets are 44px for links and buttons. Spanish runs 20-30% longer: every layout wraps; never set fixed widths on text.

## Contrast (computed with `knowledge/.../02-contrast.mjs`, WCAG 2.2)
| Pair | Light | Dark |
|---|---|---|
| label on surface / on success-bg / danger-bg / info-bg | >= 14.8 | >= 13.8 |
| label-secondary on bg / surface-2 / success-bg / danger-bg | 6.5 to 7.0 | 6.3 to 7.2 |
| success on success-bg (diff `+`, badge) | 5.76 | 9.05 |
| danger on danger-bg (diff `-`, badge) | 5.72 | 7.33 |
| warning on warning-bg / on surface (star, badge) | 5.77 / 6.33 | 9.76 / 10.22 |
| on-brand on brand (steps, avatar, user bubble, avail on) | 6.28 | 9.14 |
| brand on surface-2 (eyebrow, link-card chevron) | 5.93 | 7.82 |
| bg on info / warning / danger (budget glyph) | 6.38 / 5.65 / 5.84 | 10.05 / 11.82 / 8.26 |
| Control border vs surface (avail off, chip, diff frame) | 3.67 | 3.13 to 3.5 |

## Site header and footer
Header (`.site-header` exists): brand and actions on row 1, nav wraps to row 2 under 48rem (no JS), inline from 48rem. Safe-area padding on the sides and top. Current page: color plus a 3px underline.
```html
<header class="site-header">
  <a class="brand" href="/"><span class="brand__mark" aria-hidden="true">C</span>CleanConnect</a>
  <div class="site-header__end">
    <div class="lang-toggle" role="group" aria-label="Language"><button aria-pressed="true">EN</button><button aria-pressed="false">ES</button></div>
    <a class="btn btn--primary" href="/auth/sign-in">Sign in</a>
  </div>
  <nav class="site-nav" aria-label="Main"><ul>
    <li><a href="/book" aria-current="page">Book</a></li><li><a href="/how-it-works">How it works</a></li><li><a href="/resources">Resources</a></li>
  </ul></nav>
</header>
```
Footer (`.site-footer` exists; bottom safe area built in):
```html
<footer class="site-footer">
  <div class="footer-grid">
    <nav class="footer-col" aria-labelledby="f1"><h2 class="footer-col__title" id="f1">Company</h2>
      <ul class="footer-links"><li><a href="/about">About</a></li><li><a href="/contact">Contact</a></li></ul></nav>
    <!-- more .footer-col; the grid fills 2 columns on phones, more on desktop -->
  </div>
  <p class="footer-legal">&copy; CleanConnect. South Florida.</p>
</footer>
```

## Resources: link-list cards
```html
<ul class="link-list">
  <li><a class="link-card" href="/resources/prep"><span class="link-card__title">Prepare your home</span><span class="link-card__desc">A 5-minute checklist before your pro arrives.</span></a></li>
</ul>
```
States: hover (brand border), pressed (scale .985), focus-visible (global ring). The chevron is decorative.

## Guide: numbered steps
```html
<ol class="steps">
  <li class="steps__item"><h3 class="steps__title">Tell us about your home</h3><p>Size, rooms and any pets.</p></li>
</ol>
```
The number is real text drawn by a CSS counter; a vertical line joins the steps.

## How it works: customers / pros
```html
<div class="split">
  <section class="split__col" aria-labelledby="c"><p class="split__eyebrow">For customers</p><h2 id="c">Book in a minute</h2><ol class="steps">...</ol></section>
  <section class="split__col" aria-labelledby="p"><p class="split__eyebrow">For pros</p><h2 id="p">Fill your week</h2><ol class="steps">...</ol></section>
</div>
```
One column on phones, two from 48rem.

## Pro cards and service cards
```html
<ul class="pro-grid"><li>
  <article class="pro-card">
    <div class="pro-card__head"><span class="avatar" aria-hidden="true">MR</span><div><h3 class="pro-card__name">Maria R.</h3>
      <span class="rating"><span class="visually-hidden">Rating </span>4.9 <span class="rating__count">(128)</span></span></div></div>
    <p class="pro-card__areas">Miami-Dade, Broward</p>
    <div class="pro-card__foot"><span class="price-from"><span class="price-from__label">From</span><span class="price-from__amount">$120</span></span><a class="btn btn--secondary" href="#">View</a></div>
  </article></li></ul>

<ul class="service-grid"><li>
  <article class="service-card"><h3 class="service-card__title">Standard clean</h3><p class="service-card__desc">Kitchen, baths, floors, dusting.</p>
    <div class="service-card__foot"><span class="price-from">...</span><a class="btn btn--primary" href="/book">Book</a></div></article></li></ul>
```
Star glyph plus the number; the glyph is a visual accent only.

## Badges and danger button (new modifiers)
`.badge--info | --success | --warning | --danger` (success/warning/danger add a check, "!" or "x" glyph). `.btn--danger` is an outlined destructive button (2px danger border).

## Weekly availability (pro)
Days are rows and time blocks are columns, so phones keep 44px targets. Each slot is a toggle button; on = filled brand, 2px border and a check; off = open circle. The visible text names the block; the row group names the day.
```html
<div class="avail" role="group" aria-labelledby="av">
  <p id="av" class="visually-hidden">Weekly availability</p>
  <div class="avail__head" aria-hidden="true"><span></span><span>Morning</span><span>Afternoon</span><span>Evening</span></div>
  <div class="avail__row" role="group" aria-label="Monday">
    <span class="avail__day" aria-hidden="true">Mon</span>
    <button type="button" class="avail__slot" aria-pressed="true"><span class="visually-hidden">Monday </span>8-12</button>
    <button type="button" class="avail__slot" aria-pressed="false"><span class="visually-hidden">Monday </span>12-4</button>
    <button type="button" class="avail__slot" aria-pressed="false"><span class="visually-hidden">Monday </span>4-8</button>
  </div>
</div>
```
Note: the `visually-hidden` day prefix is optional when the row group is labelled; keep one of the two.

## Pro job card
```html
<ul class="job-list"><li><article class="job-card">
  <div class="job-card__head"><span class="job-card__time">10:00-10:30</span><span class="badge badge--info">On my way</span></div>
  <h3 class="job-card__title">Standard clean, 2 bed / 2 bath</h3>
  <dl class="job-card__meta"><div><dt>Address</dt><dd>123 Ocean Dr, Miami</dd></div><div><dt>Customer</dt><dd>Ana G.</dd></div><div><dt>Pay</dt><dd class="job-card__pay">$96.00</dd></div></dl>
  <div class="job-card__actions"><button class="btn btn--primary">On my way</button><a class="btn btn--secondary" href="#">Details</a></div>
</article></li></ul>
```

## Offline page
```html
<main id="main" class="page container"><div class="offline">
  <div class="offline__mark" aria-hidden="true"></div>
  <h1 class="offline__title">You are offline</h1><p>Your saved bookings are still here. We will reconnect when you are back online.</p>
  <div class="cluster"><button class="btn btn--primary" onclick="location.reload()">Try again</button></div>
</div></main>
```
Uses only `main.css`, so the service worker can precache it.

## Console
Layout: `.console` > `.console__side` (agent list, sticky on desktop >= 60rem) + `.console__main`.

Agent list (rows are `<button>` or `<a>`; selected = `aria-current="true"`: 2px brand border, left bar and a check after the name):
```html
<ul class="agent-list"><li><button type="button" class="agent-row" aria-current="true">
  <span class="agent-row__name">Sable</span><span class="agent-row__meta"><span class="chip">sonnet</span></span>
  <span class="agent-row__line">Sees in light, depth and materials.</span>
  <span class="agent-row__count">7 knowledge files</span></button></li></ul>
```
Chat (`role="log" aria-live="polite"`; each message shows a visible sender label; streaming = `aria-busy="true"` on `.msg`, a caret trails the text, static under reduced motion):
```html
<div class="chat" role="log" aria-live="polite" aria-label="Conversation">
  <div class="msg msg--user"><span class="msg__who">You</span><p class="msg__body">Add a footer link.</p></div>
  <div class="msg msg--agent" aria-busy="true"><span class="msg__who">Sable</span><p class="msg__body">Working on it</p></div>
</div>
<form class="chat-composer"><label class="visually-hidden" for="m">Message</label><textarea id="m" rows="2"></textarea><button class="btn btn--primary">Send</button></form>
```
Diff viewer (the scroll region needs `tabindex="0"`, `role="region"` and a label so keyboard users can scroll; line numbers and the +/- glyph are not selectable, so copying gives clean code; add/del also differ by a 4px left rail and the glyph, not only color):
```html
<section class="diff" aria-label="Changes to styles/components.css">
  <div class="diff__file"><span>styles/components.css</span><span class="diff__stat">+12 -3</span></div>
  <div class="diff__scroll" role="region" tabindex="0" aria-label="Diff, scrolls sideways">
    <table class="diff__table"><tbody>
      <tr class="diff__hunk"><td colspan="4">@@ -10,3 +10,4 @@</td></tr>
      <tr class="diff__line--ctx"><td class="diff__ln">10</td><td class="diff__ln">10</td><td class="diff__sign"></td><td class="diff__code">.a { color: red; }</td></tr>
      <tr class="diff__line--del"><td class="diff__ln">11</td><td class="diff__ln"></td><td class="diff__sign"><span class="visually-hidden">Removed </span></td><td class="diff__code">.b { top: 0; }</td></tr>
      <tr class="diff__line--add"><td class="diff__ln"></td><td class="diff__ln">11</td><td class="diff__sign"><span class="visually-hidden">Added </span></td><td class="diff__code">.b { top: 1px; }</td></tr>
    </tbody></table>
  </div>
</section>
```
Approve / Reject bar (last child of the review area; sticky, small glass bar, home-indicator safe; the page gets extra `scroll-padding-bottom` so focus is never hidden behind it):
```html
<div class="approve-bar" role="group" aria-label="Review decision">
  <p class="approve-bar__note"><strong>This commits to main and deploys.</strong> 7 of 20 deploys used this month.</p>
  <div class="approve-bar__actions"><button class="btn btn--danger" type="button">Reject</button><button class="btn btn--primary" type="button">Approve</button></div>
</div>
```
Budget banner (`--warn` and `--stop` change the glyph, so state is not color alone; keep the numbers in text):
```html
<div class="budget budget--warn" role="status">
  <div class="budget__row"><span class="budget__label">Deploys this month</span><span>17 of 20</span></div>
  <progress class="budget__meter" max="20" value="17" aria-label="Deploys used">17 of 20</progress>
</div>
```
