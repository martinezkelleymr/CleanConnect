# Pro flows: find pros, services, choosing a pro, booking states, applying, and the pro area

> Owner: ux-designer-apple-hig (Wren). Date: 2026-12-10. Status: draft for the project lead (Wave 3). Nothing here is decided until the lead approves D12.
> Inputs: [ADR 0003](../adr/0003-provider-model.md) (sections 3, 5, 6, 7), `docs/specs/marketplace-providers.md` (Marco), `docs/specs/booking-expiry.md` (Penny), `docs/specs/site-and-console-flows.md` (Wren, Wave 1 and 2), the existing `book/` and `bookings/` pages and `src/pages/book.ts`, `src/booking/*`, and `knowledge/ux-designer-apple-hig/`.
> **Spanish status: every ES string is a draft pending Maria's approval** (`_meta.es_status = "pending-maria"`). ES uses "usted", also for pros (Marco M3 is still open; if the lead prefers "tú" for pros, only the `apply.*`, `pro.*` and `avail.*` strings change).
> Build is Piper's. Visual styling is Sable's. Server behaviour is Rowan's (RPCs) and Linus's (console). Strings are in `src/i18n/en.json` and `src/i18n/es.json` under the keys in section 11.

## 0. Read first

### 0.1 Decisions this spec follows (all from ADR 0003 unless noted)
1. **Hybrid model.** The customer picks an available pro or "Any available pro". An assigned pro accepts or declines. The lead assigns what is left, by SQL. No pro can assign themself and there is no job board.
2. **Application path is `/pro/apply/`** (not `/pros/apply/`). `/pros/` stays public. (Marco, this round.)
3. **Pro languages:** `en`, `es`, `ht`, `pt`, `fr`, at most 5 (Marco, this round). Display names are `lang.*`. They are written in the page language (EN page: "Haitian Creole"; ES page: "Criollo haitiano"). Join the names with `Intl.ListFormat` in the active language, never with a hard-coded comma.
4. **Open-request cap** (Marco, this round): while payments are off the cap is **10** and counts requests that are waiting **and** confirmed jobs that have not started. Payments on: 3 (Penny). The message takes `{max}` so the number is never in the string. See question Q1: this counting differs from `booking-expiry.md`, which counts only `requested`.
5. **Everything under `/pro/*` is network-only** (ADR section 7: `no-store`). This **replaces** my earlier assumption in `marketplace-providers.md` S8 that Today and job detail load from cache. Offline, the pro area shows an offline state, never stale jobs or an old address. The Wave 1 pro tab bar (Today, Jobs, Earnings, Account) is cut to what the ADR builds: three sections **Jobs, Hours, Profile**. Account stays the site-wide `/account/`. Earnings is shown per job only.
6. Time: South Florida time (`America/New_York`), 15-minute start steps in `/book/`, formatted with `Intl.DateTimeFormat` in the active language. Money `$1,234.56` in both languages.

### 0.2 Things Piper must know
- **An expired request can still read `requested` in the database.** With payments off, expiry happens lazily inside that customer's next `create_booking`. So `/bookings/` must **derive** the display state: `status = requested` and `scheduled_at <= now` shows as **Expired** (`bookings.status.expired`, `bookings.state.expired.body`), with no actions except "Book a cleaning". Same for the pro: a `requested` job whose time has passed shows under "Past 30 days", with no Accept.
- **The customer cannot tell "any pro" from "a pro declined" on a fresh page load.** Both are `requested`, `pro_id` null, `pro_assigned_at` null. The decline notice (`booking.pro.declined`) is therefore shown only when the page sees the change live (Realtime or the 30-second refresh) while the booking was previously shown as "waiting for a pro". On a fresh load the neutral unassigned state shows. Question Q2 for Lloyd asks whether that is acceptable.
- The key `booking.pro.declined` uses the singular `booking.` prefix because Marco asked for that exact name. Everything else is `bookings.*`.
- `book.error.openLimit` (existing, says "3 requests waiting") is wrong while payments are off. **Superseded by `book.error.openLimitMax`** (F15; decision: supersede, not edit). I did not change the old text to take `{max}`: `src/booking/api.ts` and `tests/unit/booking/format.test.ts` still map `open_booking_limit` to it without passing a value, so a `{max}` in it would show as the literal "{max}". Piper: map to `book.error.openLimitMax` and pass `{max}`; once nothing uses the old key, it is deleted in the next copy round. Until then, use `openLimitMax` with `{max}` instead. Learn `{max}` from `payments_enabled()` (true gives 3, false gives 10) or fall back to the number-free wording of `bookings.cap.body` if that call fails.
- The existing `/book/` time list is every 30 minutes from 8:00 to 16:00. The pro step needs **15-minute steps** (the RPC refuses any other minute). The range is unchanged (8:00 AM to 4:00 PM latest start) until Marco says otherwise (Q4).
- The placeholders `pros.body`, `pros.status`, `svc.body`, `svc.status`, `pros.meta.description`, `svc.meta.description` and `how.pros.notOpen` become dead once the real pages ship. I did not delete them (the placeholder pages still use them). Remove them in the same change that replaces the pages.

## 1. Routes and navigation

| Route | Page | Who | Reads | Writes |
|---|---|---|---|---|
| `/services/` | Services | Everyone | `service_prices`, `quote_price` (anon) | none |
| `/pros/` | Find pros | Everyone | public `pros` columns, `pro_services`, `service_areas` | none |
| `/pros/?id=<uuid>` | Pro profile | Everyone | one `pros` row, its `pro_services` | none |
| `/book/` | Book, now two steps | Signed in | `service_areas`, `list_available_pros` | `create_booking`, then `assign_pro` |
| `/bookings/` | My bookings | Customer | own `bookings`, pro card, `list_available_pros` (choose-a-pro sheet) | `assign_pro` (a pro in the sheet), `unassign_pro` ("Any available pro" in the sheet), `cancel_booking` |
| `/pro/apply/` | Apply | Signed-in `user` | own `pro_applications`, `my_pro_status` | insert, delete own `submitted` row |
| `/pro/` | Pro area (Jobs, Hours, Profile) | `pro` | `my_jobs`, `get_job_access`, own `pros`, `pro_availability`, `my_pro_status` | `accept_job`, `release_job`, `start_job`, `complete_job`, own `pros`, `pro_services`, `pro_availability` |

Header: the existing 4-item header keeps "Find pros" and "Services". A signed-in `pro` gets one extra link, "Pro area" (`nav.proArea` is **not** added here: Piper reuses `pro.title`). Signed-out visitors see no pro links except "Find pros" and the "For pros" footer link to `/how-it-works/`. `/how-it-works/` "For pros" column gets a button to `/pro/apply/` and `how.pros.notOpen` is removed (Wave 3 as promised in site spec 0.7).

## 2. Patterns shared by every screen in this spec

**Page states.** Every page has: loading, content, empty, error, offline. Wording:
- Loading: skeleton rows (3) with `aria-busy="true"` on the region, and one visually hidden `role="status"` line (`pros.loading`, `svc.loading`, `pro.loading`, `apply.loading`, `common.loading`). After 400 ms only (no flash on fast loads).
- Error: inline `role="alert"` message in the region that failed, one **Try again** button (`auth.common.tryAgain`). Nothing else on the page disappears.
- Offline: a banner `role="status"` at the top of main with the page's offline string. The page keeps what it has already rendered **for public pages and the customer's own pages**; `/pro/*` clears job data (rule 0.1.5). Buttons that need the network stay focusable but use `aria-disabled="true"` and the banner is their `aria-describedby`. When the connection returns, announce `auth.common.backOnline` and reload the region once.
- Server words to messages (use these, never show a raw code):
- **`assign_pro` and `unassign_pro` answer with data (ADR 0003 §5.1, §12.3; W4-1).** Both return `text`. Success is exactly `'assigned'` or `'unassigned'`. A business refusal comes back as the **result**, with HTTP 200 and no error: `assign_pro` returns `invalid_input`, `not_found`, `invalid_transition`, `pro_unavailable` or `assignment_limit`; `unassign_pro` returns `invalid_input`, `not_found` or `invalid_transition`. Only `not_authenticated`, `rate_limited` and a grant refusal (`42501`) arrive as errors. So the page treats **any result other than the success word as a refusal** and maps it with the rows below (`src/booking/market.ts` does this); an unknown word is the generic error, never success. Every other RPC in this spec still raises its words.

| Server word | Where | Message key |
|---|---|---|
| `pro_unavailable` (any reason, one answer) | `assign_pro` (returned) | `bookings.error.proUnavailable`; in `/book/` `book.sent.unavailable` |
| `invalid_transition` | any job or booking action; returned by `assign_pro` and `unassign_pro` (`unassign_pro`: the booking is no longer `requested`, e.g. the pro accepted) | `bookings.error.changed` (customer), `pro.err.changed` (pro); refresh the row. In the choose-a-pro sheet: close the sheet and reload the list |
| `not_found` | job actions; returned by `assign_pro` and `unassign_pro` (missing or not the caller's booking) | `pro.err.gone` (pro); customer sheet: the generic changed message, close the sheet and reload |
| `forbidden` | pro actions | `pro.err.forbidden` |
| `payment_required` | `accept_job` (payments on) | `pro.err.payment` |
| `pro_unavailable` | `accept_job` (payments on only; the pro no longer passes the trust rules, payout status included) | `pro.error.acceptUnavailable` as a polite status next to the card, then reload `my_pro_status` and show its banner (for example "Finish payout setup"). The booking is unchanged. **Unused while payments are off** (phase 5): wire it with `payment_required` and do not show it earlier |
| `assignment_limit` | `assign_pro`, returned (the 5th customer assignment on one booking is the last; `provider_rules().max_assignments`; `unassign_pro` does not count toward it) | `bookings.error.assignmentLimit` in the `/bookings/` flash. The sheet narrows to **Any available pro** (`unassign_pro` is still allowed). The booking stays as it is. The card hides **Choose another pro** and shows **Finding a pro** (`bookings.badge.unassigned`); the lead's assignment fills it. The text points to **Any available pro**, the same words as `book.pro.any.title` |
| `outside_job_window` | `start_job` | `pro.err.window` |
| `open_booking_limit` | `create_booking` | `book.error.openLimitMax` |
| `rate_limited` | `list_available_pros` on `/pros/` | `pros.error.rateLimited` (inline `role="alert"` in the results region; the filters keep their values; no **Try again** button, the text says to wait) |
| `rate_limited` | `list_available_pros` on `/book/` step 2, and `assign_pro` and `unassign_pro` (`/book/` and the choose-a-pro sheet; one shared budget of 60 calls an hour and 300 a day; raised, not returned) | `book.error.rateLimited`. On step 2 only **Any available pro** stays, so the customer can still send the request. After `assign_pro`, the booking exists: the message goes in the `/bookings/` flash with the card's **Choose a pro** action beside it |
| `availability_overlap`, `availability_limit` | hours save | `avail.error.overlap`, `avail.error.limit` |
| `not_authenticated`, 401 | anywhere | `auth.error.sessionEnded`, then the Log in screen |
| network failure | anywhere | the page's offline string, nothing lost |

**Live regions.** One polite `role="status"` per page for outcomes ("12 pros found", "Hours saved", "Maria accepted your booking"). Errors that block use `role="alert"`. Never both for the same event.

**Sheets and dialogs** (choose a pro, add hours, confirms): `<dialog>` with `showModal()`. Focus goes to the title (`tabindex="-1"` on the heading), is trapped, Escape closes, focus returns to the control that opened it. Confirm dialogs (`role="alertdialog"`) focus the **safe** button first (Keep, Go back, Cancel), like the existing cancel dialog.

**Targets and text.** 44 px for primary actions and radio rows, 24 px minimum anywhere. Layout holds at 200% text and 320 px width. ES runs about 25% longer: nothing has a fixed width, buttons wrap, and no label is cut with an ellipsis.

**Sticky bars never hide focus** (2.4.11): set `scroll-padding-bottom` to the bar height wherever a sticky primary button exists (`/book/` step 2, hours sheet).

**One primary action per screen** is named in each section.

## 3. `/services/` (public)

**Purpose:** let a visitor see what each service is and what it costs before signing in. **Primary action:** Get a price (`svc.cta`), to `/book/?service=<code>`.

**Content, top to bottom** (`<h1>` once):
1. `h1` `svc.title` (existing), lead `svc.lead`.
2. Host callout first when the viewer is not signed in or is a host (`svc.host.title`, `svc.host.body`, link `svc.host.link` to `/how-it-works/`). It is a plain `<aside>` under the h1, not a banner, so hosts see the turnover first without hiding the other services.
3. `<ul>` of service cards, in this order: vacation rental turnover, standard, deep, move-out. Each card: `h2` service name (`service.<code>`), one line (`service.<code>.desc`), the price line, and the button **Get a price**. Price line: `svc.price.from` with the amount from `quote_price` (a studio-or-1-bed, 1-bath home, no extras [A, Marco]). A service whose row has `is_test_value` shows `svc.price.soon` and **never** a number (U7). The button is still shown.
4. `h2` `svc.addons.title`, lead `svc.addons.lead`, a `<ul>` of add-ons with name and `svc.price.from`. No buttons (add-ons are chosen inside the booking).

**States:** loading (3 skeleton cards); empty (`svc.empty.title`, `svc.empty.body`, button Book a cleaning `nav.book`); error (`svc.error.load`, Try again); offline (`svc.offline`).

**Accessibility:** one `h1`; cards are list items, not clickable divs; each button's accessible name includes the service ("Get a price" plus the card heading through `aria-describedby` on the heading, so a screen reader hears "Get a price, Deep cleaning"). Price text is real text, not an image. Focus order is DOM order: skip link, header, h1, host callout, cards, add-ons, footer.

**Copy risk:** the one-line descriptions say what the clean is for, not what is inside it, because I have no confirmed inclusion list. Marco supplies inclusions (Q5); they would be a second `service.<code>.includes` string, not a change to this layout.

## 4. `/pros/` (public) and the profile

### 4.1 Find pros (`/pros/`)

**Purpose:** build trust before sign-up. **Primary action:** Get a price (`pros.cta`), a button below the results. Each card's profile link is a text link, not a second primary.

```mermaid
flowchart TD
  A[Open /pros/] --> B[Loading]
  B --> C{Result}
  C -- error --> D[Error + Try again]
  C -- offline --> E[Offline banner]
  C -- 0 pros, no filters --> F[No pros yet + Get a price]
  C -- 0 pros, filters set --> G[No match + Clear filters + Get a price]
  C -- pros --> H[List of up to 20]
  H --> I[Change a filter] --> B
  H --> J[Show more pros] --> H
  H --> K[Open a profile] --> L{Found and active?}
  L -- yes --> M[Profile + Book with name]
  L -- no --> N[Not found + All pros]
  M --> O[Book with name: /book/?pro=id]
```

**Layout** (`<h1>` `pros.title`, lead `pros.lead`):
1. **Filters** in a `<form role="search">` labelled by `pros.filter.title`: three `<select>`s with visible labels above (County, Service, Language), each with "Any" first (`pros.filter.any`). They apply as soon as they change; there is no Apply button. A **Clear filters** text button (`pros.filter.clear`) appears only when a filter is set. Counties are `county.*`, services `service.<code>`, languages `lang.*`.
2. **Result count** in the polite status line: `pros.results.one` / `pros.results.many`. It updates after each filter change, so a screen reader hears the result without moving focus.
3. **List** `<ul>` of cards, 20 per page, in the server order (reviewed pros first, then rating, then jobs). A card shows:
   - `h2` with a link: the pro's `public_name` (set with `textContent`). Link target `/pros/?id=<id>`.
   - Rating: a number plus star mark and count ("4.8 (23)") when `reviews_count >= 3`; otherwise the word **New** (`pros.rating.new`). Never "0.0". The rating's accessible name is `pros.card.rating`, or `pros.card.newLabel`. The star glyph is `aria-hidden`.
   - Facts as a `<dl>` or plain lines: jobs (`pros.card.jobs`), years (`pros.card.years`, hidden if null), languages (`pros.card.languages`), up to three services then "and N more" (`pros.card.services`).
   - `pros.verified` badge as text with a check icon (`aria-hidden`). It is true for every listed pro (a pro is only active after the background check), so it is never colour only.
4. **Show more pros** (`pros.more`), a button, loads the next 20 and announces `pros.more.loaded`. Focus moves to the first new card's link (so a keyboard user does not have to tab back through the list). The button disappears when there is no next page.
5. Primary button **Get a price** (`pros.cta`) to `/book/`.

**States:**
- Loading: 3 skeleton cards, `aria-busy`, status `pros.loading`. Filters stay usable.
- Empty, no filters: `pros.none.title`, `pros.none.body`, **Get a price**. Never a dead end.
- Empty, filters set: `pros.empty.title`, `pros.empty.body`, **Clear filters**, then **Get a price**.
- Error: `pros.error.load`, Try again. The filters keep their values.
- Offline: `pros.offline`.

**URL state:** filters live in the query string (`?county=broward&service=deep&language=es`), so a result can be shared and the Back button works. Unknown values are ignored, not echoed.

**Accessibility:** one `h1`; card headings are `h2`; the list is a `<ul>`; every filter has a visible `<label for>`; changing a filter never moves focus; the result count is announced; target size 44 px; contrast on ratings 4.5:1; the page works with the keyboard only (Tab through filters, then card links, then Show more).

### 4.2 Pro profile (`/pros/?id=<uuid>`)

**Primary action:** **Book with {name}** (`pros.profile.book`), to `/book/?pro=<id>`. Signed-out visitors go through Log in and return with the pro pre-selected (the `next` parameter, as for other pages). The hint `pros.profile.bookHint` sits under the button: "we check that {name} is free", because the link only pre-selects.

**Content:** a back link `pros.profile.back` (to `/pros/`, keeps the filters); `h1` = the pro's public name; rating line and **Verified**; facts (jobs, years, languages as in the card); `h2` `pros.profile.about` with the bio (`textContent`, line breaks kept with CSS `white-space: pre-line`; if empty, `pros.profile.noBio`); `h2` `pros.profile.services` as a list of service names; `h2` `pros.profile.areas` as a list of **counties** (derived from the zips; never a list of zip codes, which is noise). Languages as `pros.profile.languages`.

**States:** loading; error (retry); offline; **not found** for an invalid UUID, an unknown id and an inactive pro, all the same screen (`pros.profile.notFound.title`, `pros.profile.notFound.body`, button **All pros**). The UUID is validated before any request.

**Document title:** `pros.profile.meta.title` with the name set through `textContent` on the title, never HTML.

## 5. `/book/`: choosing a pro

### 5.1 Design decision: two steps, not one long form

`list_available_pros` needs a **saved property** you own, a service and a 15-minute start time. A new place does not exist until it is saved. So `/book/` becomes two steps on the same page:

- **Step 1 of 2, Details:** place, type of cleaning, extras, date, start time, price. **Primary action:** **See available pros** (`book.step1.next`), which replaces the old submit button. It validates, saves a new place if one was typed (the existing insert), then fetches the pros.
- **Step 2 of 2, Choose your pro:** a summary, the list of free pros, **Any available pro**. **Primary action:** **Send booking request** (`book.submit`, existing).

Why not inline on one page: the list depends on a saved property and on a time that may still be changing. Two steps keep one primary action per screen and let the pro list load once. A returning customer with a saved place, a service and a time: open `/book/`, tap **See available pros**, tap **Send booking request** (the default is "Any available pro"). That is 2 taps after the details, inside the 60-second target.

Saving the place at step 1 means an abandoned booking leaves a saved place. That is harmless (it is the customer's own place, offered next time) and the copy says nothing about it. The customer's typed details are kept when going back (3.3.7), in memory and in `sessionStorage` (no phone or ID is collected here).

```mermaid
flowchart TD
  A[Open /book/] --> B{Signed in?}
  B -- no --> C[Log in, return here]
  B -- yes --> D[Step 1: details]
  D --> E[See available pros]
  E --> F{Valid and ZIP served?}
  F -- no --> D
  F -- yes --> G[Save new place if typed]
  G --> H[Step 2: list_available_pros]
  H --> I{Result}
  I -- pros --> J[Any available pro + pros, Any is selected]
  I -- none --> K[Only Any available pro + empty note]
  I -- error --> L[Only Any available pro + error note + retry]
  J --> M[Send booking request]
  K --> M
  L --> M
  M --> N[create_booking]
  N -- ok, Any --> O[/bookings/ with Request sent]
  N -- ok, a pro picked --> P[assign_pro]
  P -- assigned --> Q[/bookings/ with Request sent to name]
  P -- pro_unavailable --> R[/bookings/ with name can't take it + Pick another pro]
  P -- network --> S[/bookings/ with could not save your choice]
  N -- open_booking_limit --> T[Cap message on step 2]
  N -- slot_unavailable --> U[Slot message, back to step 1]
```

### 5.2 Step 1: details
Unchanged fields (place, kind, beds, baths, service, extras, date) with these changes:
- Start time is a `<select>` with **15-minute steps** from 8:00 AM to 4:00 PM, grouped by `<optgroup>` ("Morning" before 12:00 PM, "Afternoon" after; `avail.block.morning`, `avail.block.afternoon`). Hint under it: `book.when.timeHint`. Default 9:00 AM. Labels via `Intl.DateTimeFormat` (the existing code uses `en-US` for the label; it must follow the page language).
- ZIP check against `service_areas` runs on blur and on **See available pros**. A ZIP that is well-formed but not served shows `book.error.zipNotServed` (with the support address) next to the field, focus moves to the field, and no property is saved. (The old rule "starts with 330 to 334" is only a first filter.)
- A progress line `book.step.progress` ("Step 1 of 2") sits above the `h2` `book.step.details`.
- `?service=<code>` pre-selects a service. `?pro=<id>` is remembered for step 2.
- The button is busy (`aria-busy`, label `book.step1.checking`) while saving and fetching. Offline: `book.error.network` in the form alert and the button stays enabled so the customer can retry (nothing typed is lost).

### 5.3 Step 2: choose your pro
**Heading order:** `h1` `book.title`, progress "Step 2 of 2", `h2` `book.pro.title`. On arrival focus moves to the `h2` (`tabindex="-1"`) and the status line says the result count (`book.pro.count.one` / `.many`), or the empty or error sentence.

**Content, top to bottom:**
1. A compact summary (place, service, "Tue, Jan 6 · 10:00 AM", total price) and a text button **Change details** (`book.pro.back`) that returns to step 1 with everything filled in. The price is the same one shown in step 1 (not asked twice).
2. Lead `book.pro.lead`.
3. `<fieldset>` with `<legend>` `book.pro.title`, a **radio group**. First radio: **Any available pro** (`book.pro.any.title`, description `book.pro.any.body`). It is preselected, so the primary button is always enabled and there is never a dead end. Then one radio per pro returned, in the server order.
   - Radio label = the pro's public name. The rest (rating or New, jobs, years, languages) is a description linked with `aria-describedby`, so a screen reader reads the name first, then the details.
   - Each row is a 44 px-tall target; the whole row selects. The same fields as the `/pros/` card. No link out (it would lose the form).
   - Arrow keys move inside the group (native radios). Tab leaves the group.
4. Sticky bottom bar with the primary **Send booking request**. It has `scroll-padding` so the focused radio is never hidden behind it.

**Arriving from a profile (`?pro=<id>`):** if that pro is in the list, they are preselected and the status says `book.pro.preselected`. If they are not free at the chosen time, "Any available pro" stays selected and a note says `book.pro.preselectGone` (no reason is given: the server never reveals why).

**States:**
- Loading: 3 skeleton rows under the "Any available pro" row (which is already usable), `book.pro.loading` in the status line.
- Empty: only **Any available pro**, with `book.pro.empty` above it.
- Error loading: only **Any available pro** plus `book.pro.error.load` and a **Try again** button. The customer can still send the request.
- Past time (`invalid_input` because the time is now in the past): `book.pro.error.past` and focus on **Change details**.
- Offline on send: `book.error.network`, the selection stays, nothing is created.
- Cap: `book.error.openLimitMax` as the form alert, with a link "My bookings" (`nav.bookings`). Nothing is created.
- Slot taken: `book.error.slot`, back to step 1 with the time field focused.

**After sending** (`create_booking` first, `assign_pro` second; a failure in the second call never loses the first):

| Result | Where | Message (flash on `/bookings/`, `role="status"`) |
|---|---|---|
| "Any available pro" | `/bookings/` | `bookings.created` (existing) |
| A pro, assigned | `/bookings/` | `book.sent.pro` |
| A pro, `pro_unavailable` | `/bookings/` | `book.sent.unavailable`, with the card's **Choose a pro** action next to it |
| A pro, network failed on `assign_pro` | `/bookings/` | `book.sent.assignFailed` |

The `/bookings/` flash is read once, then removed from `sessionStorage`. Focus lands on the flash (it has `tabindex="-1"`), not on the top of the page.

**Accessibility:** radio group in a `fieldset`; error and result messages are announced; the pro count is in a polite status; contrast 4.5:1 for the rating text; no information by colour or star shape alone; the layout works at 200% and in ES (radio rows wrap).

## 6. `/bookings/`: every state of a booking

**Purpose:** show who is doing the job and what happens next, in place. **Primary action** is chosen **per card** and listed below; every card has only one.

### 6.1 State machine (what the customer sees)

```mermaid
stateDiagram-v2
  [*] --> Unassigned: Any available pro
  [*] --> PendingPro: picked a pro
  Unassigned --> PendingPro: customer chooses a pro (assign_pro)
  Unassigned --> PendingPro: lead assigns
  PendingPro --> Accepted: pro accepts
  PendingPro --> Unassigned: pro declines (notice shown)
  PendingPro --> PendingPro: customer picks another pro
  PendingPro --> Unassigned: customer chooses Any available pro (unassign_pro)
  Accepted --> Unassigned: pro hands the job back (notice shown)
  Accepted --> InProgress: pro starts
  InProgress --> Completed: pro completes
  Unassigned --> Expired: date passes
  PendingPro --> Expired: date passes
  Unassigned --> Cancelled: customer cancels
  PendingPro --> Cancelled: customer cancels
  Accepted --> Cancelled: customer cancels (existing rules)
```

### 6.2 The cards
Every card shows: a status badge (text, never colour alone), service, when (`bookings.when`), where, extras, total. Then the state block:

| State (how to tell) | Badge | State text | Primary action | Secondary |
|---|---|---|---|---|
| **Unassigned**: `requested`, no `pro_id`, date in the future | `bookings.badge.unassigned` | `bookings.state.unassigned.body` | **Choose a pro** (`bookings.action.choose`) opens the sheet in 6.3 | Cancel booking |
| **Declined or released** (seen live, was pending or accepted a moment ago) | same as Unassigned | `booking.pro.declined` shown above the state text, in a polite status | **Pick another pro** (`booking.pro.declined.action`), one tap, opens the sheet | Cancel booking |
| **Pending pro**: `requested`, `pro_id` set | `bookings.badge.pending` | `bookings.state.pending.body` ("Waiting for Ana R. to accept. Sent Tue, Dec 8 · 2:15 PM") using `pro_assigned_at`; the pro card (6.4) | none; **Pick another pro** (`bookings.action.another`) is a secondary button, **but after 12 hours it becomes the primary** and the text is `bookings.state.pending.slow` [A: same 12 h as the lead's "stuck" query] | Cancel booking |
| **Accepted** | `bookings.status.accepted` | `bookings.state.accepted.body`, then `bookings.state.accepted.privacy` and `bookings.state.accepted.change`; the pro card | none (nothing is needed). Cancel stays secondary and follows the existing rules (`bookings.error.feeApplies`) | Cancel booking |
| **In progress** | `bookings.status.in_progress` | `bookings.state.started.body` | none | none (cannot cancel) |
| **Completed** | `bookings.status.completed` | `bookings.state.completed.body` | **Book {name} again** (`bookings.state.completed.again`), to `/book/?pro=<id>` | none |
| **Expired**: `expired`, or `requested` with a past date (derive it) | `bookings.status.expired` | `bookings.state.expired.body` | **Book a cleaning** (`nav.book`) | none |
| **Cancelled** | `bookings.status.cancelled` | existing | none | none |

Order of the list: upcoming first (soonest first), then past ones. Past cards are visually quieter but keep full contrast.

**The cap.** When the number of open bookings (waiting, plus confirmed and not started) reaches the cap, a banner sits above the list: heading `bookings.cap.title`, text `bookings.cap.body` with `{max}`. It has no button of its own: the action is to cancel one of the cards below, so the banner links nothing and the cards' **Cancel booking** buttons stay where they are. The **Book a cleaning** header button is not disabled (the server decides), but a rejected request shows `book.error.openLimitMax`. The banner is `role="status"` (not an alert) and is placed before the list so a screen reader reaches it first.

**Live updates.** Realtime on the customer's own bookings, plus a refresh every 30 seconds while the page is visible and on focus. When a card changes, the card re-renders in place and **one** polite message is announced, using `bookings.live.*` (accepted, started, completed, assigned) or `booking.pro.declined`. Focus is never moved. If the focused element is inside the card that changed, it stays on the same control when that control still exists, otherwise on the card heading.

### 6.3 Sheet: Choose a pro
Opens from **Choose a pro** or **Pick another pro**. `<dialog>` (a bottom sheet on a phone, centred on desktop). Heading `bookings.choose.title`, lead `bookings.choose.lead` (the booking's date and time). It calls `list_available_pros` for that booking's property, service and time. Content: the radio list from 5.3, **including** "Any available pro" as the first row (choosing it calls `unassign_pro`: a pending pro is released and the booking goes back to the lead's queue; on an already unassigned booking it is a no-op that answers `unassigned`), nothing preselected, primary **Choose this pro** (`bookings.choose.confirm`, disabled until one is selected: `aria-disabled` with the hint "Choose a pro first" is not needed because the radio is the hint; use native `disabled`), and **Cancel** (`auth.common.cancel`).

States: loading skeleton; empty `bookings.choose.empty` ("Any available pro" and Cancel); "Any available pro" confirmed: the sheet closes, the card shows **Finding a pro**, status `bookings.state.unassigned.body`; after `assignment_limit` only "Any available pro" stays in the list; error `book.pro.error.load` with Try again; `pro_unavailable` on confirm: `bookings.error.proUnavailable` inside the sheet, the list reloads, the sheet stays open; success: the sheet closes, the card updates, status `bookings.choose.done`, focus returns to the card heading. A pro who already declined this booking never appears and, if the customer somehow picks them, gets `pro_unavailable` like any other reason.

### 6.4 Pro card on a booking
`bookings.pro.title` as a small heading ("Your pro"), then the public name, rating or New, jobs, languages. No phone, no email, ever. A link to their public profile only while they are active (otherwise just the card).

### 6.5 Other states
- Loading, empty (`bookings.empty` + **Book a cleaning**), error (`bookings.error.load` + Try again), signed out: as today.
- Offline: `bookings.error.offline`. The list from the last successful load stays on screen with the banner; cancel and choose buttons are `aria-disabled` and explain why. (Customer pages may keep what they showed: nothing here is a secret.)
- Focus and headings: `h1` `bookings.title`; each card is an `<li>` with an `h2` (the service and date); the cap banner has an `h2` `bookings.cap.title`; dialogs follow section 2.

## 7. `/pro/apply/`

**Purpose:** let a signed-in customer ask to become a pro, and always show where their application stands. **Primary action** depends on the state and is named in the table.

```mermaid
stateDiagram-v2
  [*] --> SignedOut
  SignedOut --> Form: logs in
  [*] --> Form: role user, no application
  Form --> Submitted: Send my application
  Submitted --> Form: Withdraw (row deleted)
  Submitted --> Approved: lead approves (role becomes pro)
  Submitted --> Rejected: lead rejects
  Rejected --> Reapply: 30 days later
  Reapply --> Submitted: Send my application
  Approved --> [*]: goes to /pro/
```

The page asks `my_pro_status()` and reads the user's own newest `pro_applications` row, then shows exactly one of these (`h1` is always `apply.title`):

| State | How the page knows | Shows | Primary action |
|---|---|---|---|
| Loading | request in flight | `apply.loading`, `aria-busy` | none |
| Signed out | no session | `apply.signedOut.title` and body | **Log in** (`auth.login.submit`), returns here. **Sign up** (`home.cta.signup`) is the secondary |
| Blocked | role is `host` or `super_admin` (an insert would be refused) | `apply.blocked.title` and body with the support address | none |
| **Form** | role `user`, no open application, no rejection in the last 30 days | the form (7.1) | **Send my application** |
| **Pending** | newest application `submitted` | badge `apply.status.submitted.badge`, `h2` `apply.status.submitted.title`, `apply.status.submitted.body` | none. Secondary **Withdraw application** (7.3) |
| **Approved** | role is `pro` (and application `approved`) | `h2` `apply.status.approved.title`, `apply.status.approved.body` | **Open my pro area** (`apply.status.approved.action`), to `/pro/` |
| **Rejected** | newest `rejected` and `reviewed_at` under 30 days ago | `h2` `apply.status.rejected.title`, body with the date (`reviewed_at` plus 30 days, long date via `Intl`). No reason is shown (the lead decides what to say) | none. The support address is in the body |
| **Reapply** | newest `rejected` and 30 days have passed | `h2` `apply.status.reapply.title` and body, then the form **prefilled with the old answers** except the two consent boxes, which must be ticked again | **Send my application** |
| Error | request failed | `apply.error.load`, Try again | Try again |
| Offline | no connection | `auth.error.offline` banner; the form stays editable | none |

A refused insert that races these states (a rejection 30 days check, or a second open application) shows `apply.error.reapply` or `apply.error.duplicate` and re-reads the state, never a raw error.

### 7.1 The form
One column, labels above, three groups in `<fieldset>`s with legends (`apply.section.you`, `apply.section.work`, `apply.section.confirm`). **No SSN, birth date, ID image, bank detail or home address** (ADR R4); the copy never asks for them.

| # | Field | Control | Notes |
|---|---|---|---|
| 1 | Full legal name (`apply.field.legalName`) | text, `autocomplete="name"`, 2 to 120 characters | hint `apply.field.legalName.hint` |
| 2 | Mobile phone (`apply.field.phone`) | `type="tel"`, `inputmode="tel"`, `autocomplete="tel-national"` | a US number: the page accepts digits with spaces, dashes or parentheses, and sends `+1` plus 10 digits. Hint `apply.field.phone.hint` |
| 3 | Services you offer (`pro.field.services`) | checkboxes from active `service_prices` services | at least 1 |
| 4 | ZIP codes you serve (`pro.field.zips`) | one disclosure per county (`county.*`), each a list of checkboxes with the ZIPs; a live counter `pro.field.zips.count`; each county's button shows `pro.field.zips.county` | 1 to 50. At 50, the other checkboxes become `aria-disabled` with `apply.zips.max`. No "select all" (it would hit the cap). Disclosure buttons use `aria-expanded` and keep their open state when the page re-renders |
| 5 | Languages (`pro.field.languages`) | checkboxes from `lang.*` | optional, max 5 (all five options fit) |
| 6 | Years of experience (`pro.field.years`) | `type="number"`, `inputmode="numeric"`, 0 to 60 | optional (`pro.optional`) |
| 7 | About you (`pro.field.bio`) | textarea, 500 characters | optional; counter `pro.field.bio.count` is `aria-live="off"` (it does not read every keystroke) and becomes a polite message at 450 and at 500 |
| 8 | Own supplies (`apply.field.supplies`) | radio group Yes / No (`apply.yes`, `apply.no`) in a fieldset | required |
| 9 | ID and background check (`apply.consent.check`) | checkbox, required, hint `apply.consent.check.hint` | |
| 10 | Independent contractor (`apply.consent.contractor`) | checkbox, required | |

**Validation:** on blur for each field, and on submit for all. Messages are next to the field (`aria-describedby`, `aria-invalid`), in the plain words of the `apply.error.*` keys. On a failed submit an **error summary** appears at the top (`role="alert"`, heading `apply.error.summary.one` or `.many`) with a link to each field, and focus moves to it. After the user fixes a field its message and its summary link go away.

**Draft:** answers are kept in `sessionStorage` (not `localStorage`: the phone and name are personal data) while the user is logging in, and removed when the application is sent or the tab closes. The consent boxes are never stored.

**Submit:** button label `apply.submit`, busy label `apply.submitting` (`aria-busy`, no double submit). Success: the page re-reads the state and shows **Pending**; focus moves to its `h2`; a polite status says `apply.status.submitted.title`.

### 7.2 Offline and errors
Offline on submit: `apply.error.offline` in the summary, answers kept. Server error: `apply.error.generic`. A refused write never clears the form.

### 7.3 Withdraw
**Withdraw application** opens a confirm dialog (focus on **Keep application**): `apply.withdraw.title`, `apply.withdraw.body`, buttons `apply.withdraw.keep` and `apply.withdraw.confirm`. It deletes the user's own `submitted` row. Success: the page shows the empty **Form** and a polite `apply.withdraw.done`.

### 7.4 After approval
The lead's SQL makes the user a `pro` with an inactive `pros` row. The next time the user opens `/pro/apply/` they see **Approved**, and the `/pro/` banners (section 8.1) tell them what is left (hours, background check). There is no email in this release: the lead tells the applicant (WhatsApp or email) when approving [A, Marco M4]. The "3 business days" wording is an **[A]**: the lead must be able to keep it (Q6).

## 8. `/pro/`: the pro area

One page, three sections as a **tab bar** (HIG: peer sections, always visible): **Jobs**, **Hours**, **Profile** (`pro.tab.*`). Implement it as a `role="tablist"` labelled `pro.tabs.label`, with `role="tab"` buttons and `role="tabpanel"` regions; Left and Right arrows move between tabs, Home and End jump, only the active tab is in the Tab order. The URL hash (`#jobs`, `#hours`, `#profile`, `#job=<id>`) mirrors the state, so Back works and a link from a banner can target a tab. Each tab keeps its own scroll and state when switching. Default tab: Jobs.

Gate (before anything shows): signed out gives `pro.signedOut.title` and Log in; a signed-in non-pro gives `pro.notPro.title`, `pro.notPro.body`, primary **Apply to be a pro** (`pro.notPro.apply`, to `/pro/apply/`) and secondary "My bookings". Nothing about jobs is requested for them.

**Headings:** `h1` `pro.title`; section `h2`s: `pro.status.title`, then the active tab's heading (`pro.jobs.title`, `avail.title`, `pro.profile.title`).

### 8.1 Status and banners (above the tabs, always visible)
A "Your status" card (`<section>` with `h2`) driven by `my_pro_status()`, with a `<dl>`: Listed to customers (`pro.status.yes` / `.no`), Background check (`pro.check.passed` / `.pending`), Hours (`pro.status.set` / `.notSet`), and the **Taking jobs** switch.

- **Taking jobs** is a switch (`role="switch"`, `aria-checked`, label `pro.accepting.label`, state text `pro.accepting.on` / `.off`, hint `pro.accepting.hint`). It saves on change. Failure: the switch returns to its old position and `pro.accepting.error` is announced (`role="alert"`).
- **One banner at a time**, the first that applies (a stack of warnings is noise):
  1. Background check not passed: `pro.banner.check.title` and body. No action (nothing the pro can do but wait).
  2. No hours: `pro.banner.hours.title` and body, action **Set my hours** (`avail.setHours`), which opens the Hours tab and focuses its first **Add hours** button.
  3. Payments are on and payout is not enabled: `pro.banner.payout.title` and body, action **Set up payouts** (`pro.banner.payout.action`). The destination is Penny's onboarding screen, not built yet (Q7); until it exists the banner is hidden because the flag is off.
  4. Paused: `pro.banner.paused.title` and body, action **Start taking jobs** (`pro.banner.paused.action`), which flips the switch.
  5. None apply: a quiet line `pro.status.live`.
- Banners are `role="status"` text blocks with a heading, not dismissible, and they disappear when the condition clears.

### 8.2 Jobs tab
**Primary action:** the next step of the **first card that needs an answer** (Accept job). Every card has at most one primary button.

```mermaid
flowchart TD
  A[Jobs list: my_jobs] --> B{Card state}
  B -- requested, future --> C[Accept job or Decline]
  B -- accepted --> D[Start job or I can't make it]
  B -- in progress --> E[Mark complete]
  B -- completed / past --> F[View only]
  C -- Accept --> G[accept_job then get_job_access: address shown]
  C -- Decline --> H[Confirm then release_job: job leaves list]
  D -- Start, in window --> I[start_job then in progress]
  D -- Start, outside window --> J[Message: 2 hours before up to 4 after]
  D -- I can't make it --> K[Confirm then release_job, late warning inside 24 h]
  E -- Mark complete --> L[Confirm then complete_job]
```

**List.** From `my_jobs()` (last 30 days to a year ahead, 100 rows). Grouped under `h3`s, in this order, each shown only when it has rows: **Needs your answer** (`requested`, future), **Coming up** (`accepted`), **In progress**, **Past 30 days** (completed, cancelled, expired, and `requested` rows whose date passed). Inside a group: soonest first.

**Card (a job row).** Service name, date and time (`Intl`), `{zip} · {county}`, size (`pro.job.size` or `pro.job.size.studio`), extras, **`pro.job.earnings`** (what the pro earns, in dollars), and a status badge. **No address, no customer name** before accept (the data is not even in the response). Buttons:

| State | Primary | Secondary |
|---|---|---|
| Needs your answer | **Accept job** (`pro.job.accept`) | **Decline** (`pro.job.decline`) |
| Coming up | **Open job** (`pro.job.open`) to see the address | none. **Start job** and **I can't make it** are on the detail |
| In progress | **Open job** | none |
| Past | none (the row is a link to a read-only detail) | none |

Accept from the list: calls `accept_job`, then the card moves to **Coming up**, a polite status says `pro.toast.accepted`, and focus moves to the card's **Open job** button. **Decline** opens the confirm dialog (focus on **Go back**): `pro.decline.title`, `pro.decline.body`, `pro.decline.keep`, `pro.decline.confirm`. After declining, the card leaves the list, status `pro.toast.declined`, and focus goes to the next card's heading, or to the empty state heading if it was the last.

**Realtime.** Subscribe only to `bookings` filtered `pro_id=eq.<uid>`. A new row announces `pro.live.new`; a removed row (the lead unassigned it) announces `pro.live.removed`; any other change announces `pro.live.changed` at most once every 10 seconds. A change never moves focus.

**States:**
- Loading: 3 skeleton cards.
- Empty with hours set: `pro.jobs.empty.title`, `pro.jobs.empty.body` (jobs arrive by a customer's choice or the lead's assignment, so there is no "find jobs" action).
- Empty with **no hours**: the existing `avail.empty` ("Set your hours to see jobs") with one action **Set my hours**. This takes priority over the previous state.
- Error: `pro.jobs.error.load`, Try again.
- Offline: `pro.jobs.offline`; the list is cleared (rule 0.1.5).

### 8.3 Job detail (`#job=<id>`)
Push navigation (HIG drill-down) with a back link **All jobs** (`pro.job.back`) at the top, `h2` `pro.job.detail.title`. Focus moves to that heading on open and back to the card's **Open job** button on return.

**Content:** service, when, size, extras, earnings. Then an **Access** section that depends on the state:

| State and time | Address | Customer | Access notes | Actions |
|---|---|---|---|---|
| Needs your answer | hidden: `pro.job.access.hidden` | hidden | hidden | **Accept job**, **Decline** |
| Accepted, more than 2 h before start | shown | first name (`customer_name`; omitted if null) | `pro.job.notes.later` | **Start job** disabled (see below), **I can't make it** |
| Accepted or in progress, in the notes window (2 h before to 12 h after) | shown | shown | shown, or `pro.job.notes.none` | Accepted: **Start job**, **I can't make it**. In progress: **Mark complete** |
| Past 24 h after start, or completed | none: `pro.job.access.ended` | none | none | none |

**Job access window notes (what the pro and the customer are told).**
- The address comes only from `get_job_access`, on open, and is kept **in memory only** (never in `localStorage`, `sessionStorage`, the service-worker cache or the URL), and is cleared on `pagehide` and when the pro leaves the detail.
- Access notes appear **2 hours before the start until 12 hours after** [A, Marco confirms 2 h and 12 h]. Before that the page says `pro.job.notes.later`; the page uses the clock to choose, the server is the real gate.
- `pro.job.privacy` (W4-5) is shown once under the Access heading, as plain text (not an alert, not a tooltip): the pro sees the customer's name and address only around the time of the job, and each look is recorded. It is shown in every state, including when the address is hidden or ended, so the screen above it never contradicts it. It is honest, it tells the pro why the address disappears, and it discourages sharing. It supersedes `pro.job.access.privacy` ("Opening this job records that you viewed the address and notes."), which only covered the recording; the old key stays in the catalog until Piper confirms nothing uses it (the pro area does not use it yet).
- The customer is told the same windows in plain words on their booking (`bookings.state.accepted.privacy`).
- Do not auto-refresh the access call on focus or on a timer (each read with notes is audited). Reload it only when the pro opens the job or taps the page's refresh by reloading.

**Start job.** Enabled from 2 hours before the start until 4 hours after [A, Marco]. Outside the window the button uses `aria-disabled="true"` (so it stays focusable), with the reason linked by `aria-describedby`: `pro.job.startHint` before, `pro.job.startLate` after. If the server still answers `outside_job_window`, show `pro.err.window`. On success: status `pro.toast.started`, the primary becomes **Mark complete**, focus stays on the primary button.

**I can't make it** (`pro.job.release`, for accepted jobs only; hidden once in progress). Confirm dialog (focus on **Keep job**): `pro.release.title`, `pro.release.body`, and, when the start is under 24 hours away, `pro.release.late` above the buttons; buttons `pro.release.keep` and `pro.release.confirm`. Success: back to the list, status `pro.toast.released`.

**Mark complete.** Confirm dialog (focus on **Not yet**): `pro.complete.title`, `pro.complete.body`, buttons `pro.complete.keep` and `pro.complete.confirm`. It cannot be undone, so it gets a confirm. Success: `pro.toast.completed`, the card moves to **Past 30 days**.

**Errors:** map the server words with the table in section 2. After `invalid_transition` or `not_found`, reload the row (and leave the detail if the job is gone).
**Offline:** actions need the network; they are `aria-disabled` and the banner says `pro.err.offline`; the address on screen is cleared if the page goes to the background and back offline.

### 8.4 Hours tab (availability editor)
**Purpose:** let the pro say when they are free. **Primary action:** **Add hours** (`avail.add`). Uses the keys I added in Wave 2 (`avail.block.*`, `avail.empty`, `avail.sameWeekdays`) plus the `avail.*` keys in section 11.

**Layout:** `h2` `avail.title`, lead `avail.lead`, a `<ul>` of seven days, Monday first. Each day is a `<li>` with an `h3` (the weekday name from `Intl`, long form), then either `avail.none` or the day's blocks, then **Add hours** (`avail.add`; accessible name `avail.add.for` with the day). A block shows `avail.range` ("9:00 AM to 5:00 PM", times from `Intl` in the page language) and a **Remove** button (`avail.remove`; accessible name `avail.remove.label` with day and range). At most 21 blocks in total.

**Add hours sheet** (a modal `<dialog>`, opens with focus on its title `avail.sheet.title` with the day):
1. A group **Quick picks** (`avail.sheet.presets`), three toggle buttons with `aria-pressed` that fill the two selects: Morning (8:00 AM to 12:00 PM), Afternoon (12:00 PM to 6:00 PM), Evening (6:00 PM to 10:00 PM) [A: Marco confirms the hours; Maria checks ES "Noche"]. The button text is the block name plus its times.
2. **From** and **To** (`avail.sheet.start`, `avail.sheet.end`), `<select>`s in **15-minute steps** from 5:00 AM to 11:00 PM (stored as local minutes). Defaults 9:00 AM and 5:00 PM.
3. When the chosen length is under 3 hours, an inline hint `avail.hint.short` (not an error: the server accepts it; it only explains that it can never match a job).
4. When the day is Monday to Friday and **all five weekdays are empty**, a checkbox **Same hours Monday to Friday** (`avail.sameWeekdays`) that adds the same block to each weekday. It is hidden once any weekday has hours, so it can never create an overlap.
5. Primary **Save hours** (`avail.sheet.save`), and **Cancel**.

**Saving.** Each save is immediate (no page-level Save button): the sheet's button is busy (`avail.saving`), then the sheet closes, the list updates, a polite status says `avail.saved`, and focus returns to that day's **Add hours** button. Errors stay inside the sheet next to the fields: `avail.error.order` (end not after start, checked before sending), `avail.error.overlap` with the day, `avail.error.limit` when the 22nd block is refused, `avail.error.save` for anything else. The sheet stays open and keeps the values.

**Remove with undo.** **Remove** deletes the block at once (no confirm), shows a toast `avail.removed` with **Undo** (`avail.undo`) that re-adds the same block, and announces it politely. Focus moves to the day's **Add hours** button. The toast stays until dismissed or until the next change, so keyboard and screen-reader users are not racing a timer (WCAG 2.2.1); re-adding is possible by hand anyway.

**Drag:** none. There is no drag anywhere in this editor, so 2.5.7 needs no alternative.

**Time zone:** the lead sentence says hours are South Florida time (`avail.lead`). Blocks are wall-clock, so a 9 to 5 block stays 9 to 5 across the daylight-saving change.

**States:** loading (7 skeleton rows); empty (`avail.editor.empty` above the days, and the status banner in 8.1); error load `avail.error.load` + Try again; offline: every **Add hours** and **Remove** is `aria-disabled` with `pro.err.offline`.

### 8.5 Profile tab
**Purpose:** let the pro edit what customers see. **Primary action:** **Save profile** (`pro.profile.save`). One form with `h2` `pro.profile.title`, lead `pro.profile.lead`:

public name (`pro.field.publicName`, max 40, hint `pro.field.publicName.hint`, error `pro.error.publicName`; when the server refuses a reserved name such as CleanConnect, Support or Admin, `pro.error.publicNameReserved`), about you (`pro.field.bio`), languages (`pro.field.languages`), years (`pro.field.years`), services (`pro.field.services`), ZIP codes (`pro.field.zips`, same control as in the apply form). When the pro is not listed yet, a notice `pro.profile.notListed` sits at the top (it explains why customers do not see them yet). When listed, a link **See my public profile** (`pro.profile.view`, to `/pros/?id=<id>`).

Save writes the pro's own `pros` row, then the `pro_services` differences (inserts and deletes). **Success:** polite status `pro.profile.saved`; focus stays on the button. **Failure:** `pro.profile.error` and, when the server rejects a ZIP, `pro.profile.error.zip`; the form keeps the values. Validation is on blur and on submit with an error summary, as in 7.1. Offline: `pro.err.offline`, values kept.

**Refused public name (W4-8).** Names that could pass for the company (CleanConnect, Support, Admin and similar) are refused by the server. The page shows `pro.error.publicNameReserved` under the field in the same place and way as `pro.error.publicName`: `aria-invalid="true"`, the message linked with `aria-describedby`, an entry in the error summary, focus on the field. The text does not list the reserved words (that would help someone look for gaps) and does not say "reserved" (a pro cannot act on that). It says the name is not available and shows the fix, the same pattern as the field hint (first name and last initial). The typed value stays. No other field is cleared.

### 8.6 Accessibility and offline (pro area)
- Tab bar pattern above; one `h1`; sections and job groups use headings; every card is an `<li>`.
- Buttons are 44 px (gloves). Disabled-looking buttons use `aria-disabled` with a visible reason, never colour alone.
- Contrast: badges and status text 4.5:1 in light and dark.
- Status and results are announced; the address and notes are never put in a live region.
- Network-only: if the service worker has an old copy of any `/pro/*` document, it serves the offline page, never the job data.

## 9. Console: read-only banner

**When:** the console loads and the server reports that a connection it needs is not set up (`ANTHROPIC_API_KEY` or `GITHUB_TOKEN` is unset). Linus maps his server codes to this one banner; the wording is **generic on purpose**: it names no variable, no vendor and no code, so a stranger who reached the page learns nothing about how it is wired, and the same banner covers one missing connection or both.

**Placement:** the first element inside the console's main area, above the agent list, shown on every console screen after the gate (not on the login, MFA or password screens). Not dismissible, because the state is real until it is fixed.

**Content:** `h2` `console.readonly.title`, text `console.readonly.body`, and a text link **Setup guide** (existing `console.disabled.action`, to `/guide/`). Container `role="status"` (polite; it is not an error and it must not interrupt). Colour plus a text label, never colour alone, and an info icon with `aria-hidden`.

**Effect on controls:** chat input, **Send**, **Approve** and **Reject** are `aria-disabled="true"` (still focusable, so a keyboard user finds them) and each has `aria-describedby` pointing at the banner text. Listing agents and reading past proposals still work. Disabled controls are not hidden: a missing button is more confusing than a labelled one.

**Offline vs read-only:** these are different states. Offline uses the existing console offline wording; read-only shows this banner.

## 10. Accessibility summary and test notes

| Screen | Heading | Focus on arrival | Announced |
|---|---|---|---|
| `/services/` | `h1` Services; cards `h2` | top (browser default) | none |
| `/pros/` | `h1`; cards `h2` | top | result count |
| `/pros/?id=` | `h1` = name | top | none |
| `/book/` step 2 | `h2` Choose your pro | that heading | pro count |
| `/bookings/` | `h1`; cards `h2` | flash if present, else top | live changes |
| `/pro/apply/` | `h1`; state `h2` | state heading after a change | success and errors |
| `/pro/` | `h1`; tab `h2`; groups `h3` | top; detail: its `h2` | accept, decline, start, complete, hours |
| Console banner | `h2` | not moved | role status |

For Tessa (Playwright on iPhone, Pixel and desktop, EN and ES, axe on every page and dialog, 200% text, 320 px):
1. `/pros/`: filters change the count, the empty state has no dead end, "Show more" moves focus to the first new card.
2. `/book/`: 15-minute list; a returning customer reaches the pro step and sends with "Any available pro" in under 60 seconds with two taps after the details; `?pro=` preselects or falls back; `pro_unavailable` after `create_booking` still leaves the booking and shows the notice; no pro is free shows only "Any available pro".
3. `/bookings/`: one test per state in 6.2 (including a `requested` row with a past date shown as Expired), the live decline notice, the cap banner, the sheet's focus return.
4. `/pro/apply/`: each state of section 7, the 30-day rule, withdraw, error summary focus, draft kept on login.
5. `/pro/`: the banner priority order, the switch, accept, decline, start outside the window (disabled with reason), release inside 24 hours (warning), complete (confirm), notes only inside the window, nothing about the address in storage after `pagehide`, offline clears jobs, the hours sheet (overlap, limit, undo, same hours Monday to Friday).
6. Console: banner present when either connection is unset, controls disabled with the banner as description, none of the variable names appear on the page.
7. Spanish at 200% text: no clipped labels on the pro cards, the radio rows, the tab bar, and the hours sheet.

## 11. Keys added (EN and ES)

All keys are in `src/i18n/en.json` and `src/i18n/es.json` (sorted, same key set, `_meta.es_status` still `pending-maria`). `{name}` is always inserted as text, never HTML. Money and dates come from `Intl`, never from the strings.

| Key | EN | ES |
|---|---|---|
| `pros.list.meta.description` | Browse vetted cleaning pros in Miami-Dade, Broward and Palm Beach. See ratings, languages and services, then book. | Explore profesionales de limpieza verificados en Miami-Dade, Broward y Palm Beach. Vea calificaciones, idiomas y servicios, y luego reserve. |
| `pros.lead` | Vetted cleaners in Miami-Dade, Broward and Palm Beach. Browse first. You only log in when you book. | Profesionales de limpieza verificados en Miami-Dade, Broward y Palm Beach. Explore primero. Solo inicie sesión cuando reserve. |
| `pros.loading` | Loading pros... | Cargando profesionales... |
| `pros.filter.title` | Filter pros | Filtrar profesionales |
| `pros.filter.county` | County | Condado |
| `pros.filter.service` | Service | Servicio |
| `pros.filter.language` | Language | Idioma |
| `pros.filter.any` | Any | Cualquiera |
| `pros.filter.clear` | Clear filters | Quitar filtros |
| `pros.results.one` | 1 pro found. | Se encontró 1 profesional. |
| `pros.results.many` | {count} pros found. | Se encontraron {count} profesionales. |
| `pros.rating.new` | New | Nuevo |
| `pros.card.newLabel` | New to CleanConnect, no rating yet | Nuevo en CleanConnect, todavía sin calificación |
| `pros.card.rating` | Rating {rating} from {count} reviews | Calificación {rating} con {count} reseñas |
| `pros.card.jobs` | Cleanings done: {count} | Limpiezas realizadas: {count} |
| `pros.card.years` | Years of experience: {count} | Años de experiencia: {count} |
| `pros.card.languages` | Speaks: {languages} | Habla: {languages} |
| `pros.card.services` | Services: {services} | Servicios: {services} |
| `pros.verified` | Verified | Verificado |
| `pros.more` | Show more pros | Ver más profesionales |
| `pros.more.loaded` | {count} more pros loaded. | Se cargaron {count} profesionales más. |
| `pros.cta` | Get a price | Ver precio |
| `pros.empty.title` | No pros match these filters | Ningún profesional coincide con estos filtros |
| `pros.empty.body` | Try another county, service or language. Or get a price and we'll match you with a verified pro. | Pruebe con otro condado, servicio o idioma. O vea el precio y le asignaremos un profesional verificado. |
| `pros.none.title` | No pros are listed yet | Todavía no hay profesionales en la lista |
| `pros.none.body` | We're adding vetted pros in your area. Get a price and we'll match you with one. | Estamos sumando profesionales verificados en su zona. Vea el precio y le asignaremos uno. |
| `pros.error.load` | We couldn't load the pros. Try again in a moment. | No pudimos cargar los profesionales. Intente de nuevo en un momento. |
| `pros.error.rateLimited` | Too many tries. Wait a few minutes and try again. | Demasiados intentos. Espere unos minutos e intente de nuevo. |
| `pros.offline` | You're offline. Reconnect to browse pros. | No tiene conexión. Vuelva a conectarse para explorar profesionales. |
| `pros.profile.meta.title` | {name}: CleanConnect | {name}: CleanConnect |
| `pros.profile.back` | All pros | Todos los profesionales |
| `pros.profile.book` | Book with {name} | Reservar con {name} |
| `pros.profile.bookHint` | You'll log in first, then pick a time. We check that {name} is free. | Primero inicie sesión y luego elija la hora. Comprobamos que {name} esté libre. |
| `pros.profile.about` | About | Acerca de |
| `pros.profile.noBio` | This pro hasn't added a bio yet. | Este profesional todavía no agregó una descripción. |
| `pros.profile.services` | Services | Servicios |
| `pros.profile.areas` | Areas served | Zonas de servicio |
| `pros.profile.languages` | Languages | Idiomas |
| `pros.profile.notFound.title` | We couldn't find that pro | No encontramos a ese profesional |
| `pros.profile.notFound.body` | They may no longer be listed. Browse other pros near you. | Es posible que ya no esté en la lista. Explore otros profesionales cerca de usted. |
| `county.miami_dade` | Miami-Dade | Miami-Dade |
| `county.broward` | Broward | Broward |
| `county.palm_beach` | Palm Beach | Palm Beach |
| `lang.en` | English | Inglés |
| `lang.es` | Spanish | Español |
| `lang.ht` | Haitian Creole | Criollo haitiano |
| `lang.pt` | Portuguese | Portugués |
| `lang.fr` | French | Francés |
| `svc.list.meta.description` | The cleaning services you can book on CleanConnect in South Florida, with starting prices. | Los servicios de limpieza que puede reservar en CleanConnect en el sur de Florida, con precios desde. |
| `svc.lead` | Pick the clean that fits. You'll see the full price before you send a request. | Elija la limpieza que le conviene. Verá el precio completo antes de enviar una solicitud. |
| `svc.loading` | Loading services... | Cargando servicios... |
| `svc.price.from` | From {price} | Desde {price} |
| `svc.price.soon` | Prices coming soon | Precios próximamente |
| `svc.cta` | Get a price | Ver precio |
| `svc.addons.title` | Extras | Extras |
| `svc.addons.lead` | Add these to any clean. | Agréguelos a cualquier limpieza. |
| `svc.host.title` | Hosting a vacation rental? | ¿Tiene un alquiler vacacional? |
| `svc.host.body` | Turnovers between guests are our specialty. See how it works for hosts. | Las limpiezas entre huéspedes son nuestra especialidad. Vea cómo funciona para anfitriones. |
| `svc.host.link` | How it works | Cómo funciona |
| `svc.empty.title` | Services will be listed here soon | Pronto verá los servicios aquí |
| `svc.empty.body` | You can still ask for a price. Tell us about your place and we'll show it. | Aun así puede pedir un precio. Cuéntenos sobre su propiedad y se lo mostraremos. |
| `svc.error.load` | We couldn't load the services. Try again in a moment. | No pudimos cargar los servicios. Intente de nuevo en un momento. |
| `svc.offline` | You're offline. Reconnect to see services and prices. | No tiene conexión. Vuelva a conectarse para ver servicios y precios. |
| `service.str_turnover` | Vacation rental turnover | Limpieza entre huéspedes de alquiler vacacional |
| `service.str_turnover.desc` | A quick, thorough clean between guests, ready for the next check-in. | Una limpieza rápida y a fondo entre huéspedes, lista para el próximo ingreso. |
| `book.step.progress` | Step {current} of {total} | Paso {current} de {total} |
| `book.step.details` | Details | Detalles |
| `book.step1.next` | See available pros | Ver profesionales disponibles |
| `book.step1.checking` | Checking... | Comprobando... |
| `book.when.timeHint` | Start times are every 15 minutes. | Las horas de inicio son cada 15 minutos. |
| `book.pro.title` | Choose your pro | Elija a su profesional |
| `book.pro.lead` | These pros are free at the time you picked. Choose one, or let us find one for you. | Estos profesionales están libres a la hora que eligió. Elija uno o deje que busquemos uno por usted. |
| `book.pro.any.title` | Any available pro | Cualquier profesional disponible |
| `book.pro.any.body` | We find a pro for you. You'll see who it is in My bookings. | Nosotros buscamos un profesional. Verá quién es en Mis reservas. |
| `book.pro.back` | Change details | Cambiar detalles |
| `book.pro.loading` | Finding pros who are free... | Buscando profesionales libres... |
| `book.pro.count.one` | 1 pro is free at this time. | Hay 1 profesional libre a esta hora. |
| `book.pro.count.many` | {count} pros are free at this time. | Hay {count} profesionales libres a esta hora. |
| `book.pro.empty` | No pros are free at this time. Try another time, or let us find one. | No hay profesionales libres a esta hora. Pruebe otra hora o deje que busquemos uno. |
| `book.pro.error.load` | We couldn't check which pros are free. You can still send your request and we'll find a pro. | No pudimos ver qué profesionales están libres. Aun así puede enviar su solicitud y buscaremos uno. |
| `book.pro.error.past` | That time has passed. Go back and pick a later time. | Esa hora ya pasó. Vuelva y elija una hora posterior. |
| `book.pro.preselected` | We selected {name}, as you chose on their profile. | Seleccionamos a {name}, como eligió en su perfil. |
| `book.pro.preselectGone` | {name} isn't free at this time, so we left Any available pro selected. | {name} no está libre a esta hora, así que dejamos seleccionado Cualquier profesional disponible. |
| `book.sent.pro` | Request sent to {name}. You'll see their answer in My bookings. | Solicitud enviada a {name}. Verá su respuesta en Mis reservas. |
| `book.sent.unavailable` | Your request is in, but {name} can't take it. Pick another pro or let us find one. | Su solicitud está enviada, pero {name} no puede tomarla. Elija a otro profesional o deje que busquemos uno. |
| `book.sent.assignFailed` | Your request is in, but we couldn't save your pro choice. Pick a pro now or wait while we find one. | Su solicitud está enviada, pero no pudimos guardar su elección. Elija un profesional ahora o espere mientras buscamos uno. |
| `book.error.rateLimited` | Too many tries. Wait a few minutes and try again. | Demasiados intentos. Espere unos minutos e intente de nuevo. |
| `book.error.openLimitMax` | You've reached the limit of {max} open requests. Cancel one or wait until a cleaning is done. | Llegó al límite de {max} solicitudes abiertas. Cancele una o espere a que termine una limpieza. |
| `book.error.zipNotServed` | We don't serve {zip} yet. Write to support@cleanconnect.com and we'll tell you when we do. | Todavía no damos servicio en {zip}. Escriba a support@cleanconnect.com y le avisaremos cuando lleguemos. |
| `booking.pro.declined` | Your pro can't take this request. Pick another pro, or we'll keep looking. | Su profesional no puede tomar esta solicitud. Elija a otro o seguiremos buscando. |
| `booking.pro.declined.action` | Pick another pro | Elegir a otro profesional |
| `bookings.badge.unassigned` | Finding a pro | Buscando profesional |
| `bookings.badge.pending` | Waiting for pro | Esperando al profesional |
| `bookings.state.unassigned.body` | No pro has been matched yet. Pick one now, or wait while we find one. | Todavía no hay un profesional asignado. Elija uno ahora o espere mientras buscamos uno. |
| `bookings.state.pending.body` | Waiting for {name} to accept. Sent {when}. | Esperando que {name} acepte. Enviada {when}. |
| `bookings.state.pending.slow` | {name} hasn't answered yet. You can pick another pro. | {name} todavía no responde. Puede elegir a otro profesional. |
| `bookings.state.accepted.body` | {name} accepted your booking. | {name} aceptó su reserva. |
| `bookings.state.accepted.privacy` | {name} sees your address now, and your access notes from 2 hours before the start. | {name} ve su dirección ahora y sus notas de acceso desde 2 horas antes del inicio. |
| `bookings.state.accepted.change` | Need a different pro? Write to support@cleanconnect.com. | ¿Necesita otro profesional? Escriba a support@cleanconnect.com. |
| `bookings.state.started.body` | {name} has started your clean. | {name} empezó su limpieza. |
| `bookings.state.completed.body` | Done. {name} finished your clean. | Listo. {name} terminó su limpieza. |
| `bookings.state.completed.again` | Book {name} again | Reservar otra vez con {name} |
| `bookings.state.expired.body` | The date passed before a pro was confirmed, so this request is closed. | La fecha pasó antes de que se confirmara un profesional, así que esta solicitud se cerró. |
| `bookings.pro.title` | Your pro | Su profesional |
| `bookings.action.choose` | Choose a pro | Elegir un profesional |
| `bookings.action.another` | Pick another pro | Elegir a otro profesional |
| `bookings.choose.title` | Choose a pro | Elija un profesional |
| `bookings.choose.lead` | Pros who are free: {when} | Profesionales libres: {when} |
| `bookings.choose.confirm` | Choose this pro | Elegir a este profesional |
| `bookings.choose.empty` | No pros are free at this time. We'll keep looking, or you can cancel and pick another time. | No hay profesionales libres a esta hora. Seguiremos buscando, o puede cancelar y elegir otra hora. |
| `bookings.choose.done` | Request sent to {name}. | Solicitud enviada a {name}. |
| `bookings.error.proUnavailable` | That pro can't take this one. Pick someone else. | Ese profesional no puede tomar esta reserva. Elija a otro. |
| `bookings.error.assignmentLimit` | You've changed pros on this request several times. Choose "Any available pro" and we'll find one for you. | Ya cambió de profesional varias veces en esta solicitud. Elija "Cualquier profesional disponible" y le buscaremos uno. |
| `bookings.error.changed` | This request changed. We refreshed it. | Esta solicitud cambió. La actualizamos. |
| `bookings.error.offline` | You're offline. Reconnect to see your latest bookings. | No tiene conexión. Vuelva a conectarse para ver sus reservas más recientes. |
| `bookings.live.accepted` | {name} accepted your booking. | {name} aceptó su reserva. |
| `bookings.live.started` | {name} has started your clean. | {name} empezó su limpieza. |
| `bookings.live.completed` | Your cleaning is done. | Su limpieza terminó. |
| `bookings.live.assigned` | Request sent to {name}. | Solicitud enviada a {name}. |
| `bookings.cap.title` | Request limit reached | Límite de solicitudes alcanzado |
| `bookings.cap.body` | You've reached the limit of {max} open requests. Open means waiting for a pro, or confirmed and not started yet. Cancel one to book another. | Llegó al límite de {max} solicitudes abiertas. Abierta significa que espera a un profesional, o que está confirmada y todavía no empezó. Cancele una para reservar otra. |
| `console.readonly.title` | The console is read-only | La consola está en modo de solo lectura |
| `console.readonly.body` | A connection this console needs isn't set up, so chat and Approve are off. You can still look around. The setup guide lists what to add. | Falta configurar una conexión que necesita la consola, así que el chat y Aprobar no funcionan. Aun así puede explorar. La guía de configuración indica qué agregar. |
| `apply.meta.title` | Apply to be a pro: CleanConnect | Solicite ser profesional: CleanConnect |
| `apply.title` | Apply to be a pro | Solicite ser profesional |
| `apply.lead` | Tell us about you and where you work. It takes about 3 minutes. There are no lead fees. | Cuéntenos sobre usted y dónde trabaja. Toma unos 3 minutos. No hay cargos por contactos. |
| `apply.loading` | Checking your account... | Revisando su cuenta... |
| `apply.error.load` | We couldn't load this page. Try again in a moment. | No pudimos cargar esta página. Intente de nuevo en un momento. |
| `apply.signedOut.title` | Log in to apply | Inicie sesión para solicitar |
| `apply.signedOut.body` | Your application goes with your account. Log in or sign up, and we'll bring you back here. | Su solicitud va con su cuenta. Inicie sesión o regístrese y lo traeremos de vuelta aquí. |
| `apply.blocked.title` | This account can't apply | Esta cuenta no puede solicitar |
| `apply.blocked.body` | Pro accounts are separate from other account types. Write to support@cleanconnect.com and we'll help. | Las cuentas de profesional son aparte de otros tipos de cuenta. Escriba a support@cleanconnect.com y le ayudaremos. |
| `apply.section.you` | About you | Sobre usted |
| `apply.section.work` | Your work | Su trabajo |
| `apply.section.confirm` | Before you send | Antes de enviar |
| `apply.field.legalName` | Full legal name | Nombre legal completo |
| `apply.field.legalName.hint` | We use it to check your ID. Customers only see your first name and last initial. | Lo usamos para verificar su identificación. Los clientes solo ven su nombre y la inicial del apellido. |
| `apply.field.phone` | Mobile phone | Teléfono móvil |
| `apply.field.phone.hint` | A US number. Only CleanConnect sees it. Customers never do. | Un número de EE. UU. Solo CleanConnect lo ve. Los clientes nunca. |
| `apply.field.supplies` | Do you bring your own supplies? | ¿Trae sus propios productos y materiales? |
| `apply.yes` | Yes | Sí |
| `apply.no` | No | No |
| `apply.consent.check` | I can show a photo ID and pass a background check. | Puedo mostrar una identificación con foto y pasar una verificación de antecedentes. |
| `apply.consent.check.hint` | We check your ID and run a background check before you can take jobs. | Verificamos su identificación y revisamos sus antecedentes antes de que pueda tomar trabajos. |
| `apply.consent.contractor` | I understand I work as an independent contractor, not as an employee of CleanConnect. | Entiendo que trabajo como contratista independiente, no como empleado de CleanConnect. |
| `apply.zips.max` | You can choose up to 50 ZIP codes. | Puede elegir hasta 50 códigos postales. |
| `apply.submit` | Send my application | Enviar mi solicitud |
| `apply.submitting` | Sending... | Enviando... |
| `apply.error.summary.one` | 1 thing needs fixing | Hay 1 cosa por corregir |
| `apply.error.summary.many` | {count} things need fixing | Hay {count} cosas por corregir |
| `apply.error.legalName` | Enter your full legal name. | Escriba su nombre legal completo. |
| `apply.error.phone` | Enter a 10-digit US mobile number. | Escriba un número móvil de EE. UU. de 10 dígitos. |
| `apply.error.zips` | Choose at least one ZIP code. | Elija al menos un código postal. |
| `apply.error.services` | Choose at least one service. | Elija al menos un servicio. |
| `apply.error.years` | Enter a number from 0 to 60. | Escriba un número del 0 al 60. |
| `apply.error.bio` | Keep your bio to 500 characters or fewer. | Escriba una descripción de 500 caracteres o menos. |
| `apply.error.supplies` | Choose yes or no. | Elija sí o no. |
| `apply.error.consent` | Check this box to continue. | Marque esta casilla para continuar. |
| `apply.error.duplicate` | You already have an application. We're showing its status. | Ya tiene una solicitud. Le mostramos su estado. |
| `apply.error.reapply` | You can apply again on {date}. | Podrá solicitar de nuevo el {date}. |
| `apply.error.offline` | You're offline. Your answers are kept on this page. Reconnect and send again. | No tiene conexión. Sus respuestas siguen en esta página. Vuelva a conectarse y envíe de nuevo. |
| `apply.error.generic` | We couldn't send your application. Nothing was lost. Try again in a moment. | No pudimos enviar su solicitud. No se perdió nada. Intente de nuevo en un momento. |
| `apply.status.submitted.badge` | Waiting for review | Esperando revisión |
| `apply.status.submitted.title` | We got your application | Recibimos su solicitud |
| `apply.status.submitted.body` | We'll review it and write to you. We aim to answer within 3 business days. | La revisaremos y le escribiremos. Buscamos responder en un plazo de 3 días hábiles. |
| `apply.withdraw` | Withdraw application | Retirar la solicitud |
| `apply.withdraw.title` | Withdraw your application? | ¿Retirar su solicitud? |
| `apply.withdraw.body` | We'll delete it. You can apply again right away. | La eliminaremos. Puede volver a solicitar de inmediato. |
| `apply.withdraw.confirm` | Withdraw | Retirar |
| `apply.withdraw.keep` | Keep application | Mantener solicitud |
| `apply.withdraw.done` | Application withdrawn. | Solicitud retirada. |
| `apply.status.approved.title` | You're approved | Está aprobado |
| `apply.status.approved.body` | Next, set your hours and check your profile. You'll start getting requests once your background check passes. | Ahora indique su horario y revise su perfil. Empezará a recibir solicitudes cuando pase la verificación de antecedentes. |
| `apply.status.approved.action` | Open my pro area | Abrir mi área de profesional |
| `apply.status.rejected.title` | We can't approve your application right now | No podemos aprobar su solicitud por ahora |
| `apply.status.rejected.body` | You can apply again on {date}. Questions? Write to support@cleanconnect.com. | Podrá solicitar de nuevo el {date}. ¿Preguntas? Escriba a support@cleanconnect.com. |
| `apply.status.reapply.title` | You can apply again | Ya puede solicitar de nuevo |
| `apply.status.reapply.body` | Your last application wasn't approved. We kept your answers. Check them and send again. | Su última solicitud no fue aprobada. Conservamos sus respuestas. Revíselas y envíe de nuevo. |
| `pro.field.bio` | About you | Sobre usted |
| `pro.field.bio.hint` | Up to 500 characters. Don't add phone numbers or links. | Hasta 500 caracteres. No agregue teléfonos ni enlaces. |
| `pro.field.bio.count` | {count} of 500 | {count} de 500 |
| `pro.field.languages` | Languages you speak | Idiomas que habla |
| `pro.field.years` | Years of experience | Años de experiencia |
| `pro.field.services` | Services you offer | Servicios que ofrece |
| `pro.field.zips` | ZIP codes you serve | Códigos postales donde trabaja |
| `pro.field.zips.hint` | Choose up to 50, by county. | Elija hasta 50, por condado. |
| `pro.field.zips.count` | {count} of 50 ZIP codes chosen | {count} de 50 códigos postales elegidos |
| `pro.field.zips.county` | {county}: {count} chosen | {county}: {count} elegidos |
| `pro.field.publicName` | Public name | Nombre público |
| `pro.field.publicName.hint` | First name and last initial, like Ana R. Customers see this. | Nombre y la inicial del apellido, como Ana R. Los clientes lo ven. |
| `pro.error.publicName` | Enter a name of up to 40 characters. | Escriba un nombre de hasta 40 caracteres. |
| `pro.error.publicNameReserved` | That name isn't available. Use your first name and last initial, like Ana R. | Ese nombre no está disponible. Use su nombre y la inicial del apellido, como Ana R. |
| `pro.optional` | Optional | Opcional |
| `pro.meta.title` | Pro area: CleanConnect | Área de profesional: CleanConnect |
| `pro.title` | Your pro area | Su área de profesional |
| `pro.loading` | Loading your pro area... | Cargando su área de profesional... |
| `pro.signedOut.title` | Log in to see your jobs | Inicie sesión para ver sus trabajos |
| `pro.notPro.title` | This area is for approved pros | Esta área es para profesionales aprobados |
| `pro.notPro.body` | Apply to become a pro, or go back to your bookings. | Solicite ser profesional o vuelva a sus reservas. |
| `pro.notPro.apply` | Apply to be a pro | Solicitar ser profesional |
| `pro.tabs.label` | Pro sections | Secciones del área de profesional |
| `pro.tab.jobs` | Jobs | Trabajos |
| `pro.tab.hours` | Hours | Horario |
| `pro.tab.profile` | Profile | Perfil |
| `pro.status.title` | Your status | Su estado |
| `pro.status.listed` | Listed to customers | Visible para los clientes |
| `pro.status.check` | Background check | Verificación de antecedentes |
| `pro.status.hours` | Hours | Horario |
| `pro.status.yes` | Yes | Sí |
| `pro.status.no` | No | No |
| `pro.status.set` | Set | Indicado |
| `pro.status.notSet` | Not set | Sin indicar |
| `pro.check.passed` | Passed | Aprobada |
| `pro.check.pending` | In progress | En curso |
| `pro.status.live` | You're live. Customers can pick you for the times you're free. | Está activo. Los clientes pueden elegirle en las horas en que está libre. |
| `pro.accepting.label` | Taking jobs | Aceptando trabajos |
| `pro.accepting.on` | On | Sí |
| `pro.accepting.off` | Off | No |
| `pro.accepting.hint` | Turn this off to pause. Jobs you already accepted stay on your list. | Desactívelo para pausar. Los trabajos que ya aceptó siguen en su lista. |
| `pro.accepting.error` | We couldn't change this. Nothing was changed. | No pudimos cambiarlo. No se modificó nada. |
| `pro.banner.check.title` | Background check in progress | Verificación de antecedentes en curso |
| `pro.banner.check.body` | We'll list you and send you jobs once it passes. Meanwhile, set your hours and check your profile. | Lo publicaremos y le enviaremos trabajos cuando la pase. Mientras tanto, indique su horario y revise su perfil. |
| `pro.banner.hours.title` | Set your hours | Indique su horario |
| `pro.banner.hours.body` | Customers can only pick you when you're free. Add your hours to get requests. | Los clientes solo pueden elegirle cuando está libre. Agregue su horario para recibir solicitudes. |
| `pro.banner.payout.title` | Finish payout setup | Termine de configurar sus pagos |
| `pro.banner.payout.body` | Payouts must be set up before you can take jobs. | Debe configurar sus pagos antes de poder tomar trabajos. |
| `pro.banner.payout.action` | Set up payouts | Configurar pagos |
| `pro.banner.paused.title` | You're not taking jobs | No está aceptando trabajos |
| `pro.banner.paused.body` | Customers can't pick you while this is off. Jobs you already accepted stay on your list. | Los clientes no pueden elegirle mientras esté desactivado. Los trabajos que ya aceptó siguen en su lista. |
| `pro.banner.paused.action` | Start taking jobs | Empezar a aceptar trabajos |
| `pro.live.new` | You have a new job request. | Tiene una nueva solicitud de trabajo. |
| `pro.live.removed` | A job was removed from your list. | Se quitó un trabajo de su lista. |
| `pro.live.changed` | Your jobs were updated. | Sus trabajos se actualizaron. |
| `pro.jobs.title` | Jobs | Trabajos |
| `pro.jobs.group.pending` | Needs your answer | Esperan su respuesta |
| `pro.jobs.group.upcoming` | Coming up | Próximos |
| `pro.jobs.group.active` | In progress | En curso |
| `pro.jobs.group.past` | Past 30 days | Últimos 30 días |
| `pro.jobs.empty.title` | No jobs yet | Todavía no hay trabajos |
| `pro.jobs.empty.body` | When a customer picks you, or we assign you a job, it shows up here. | Cuando un cliente elija trabajar con usted, o le asignemos un trabajo, aparecerá aquí. |
| `pro.jobs.error.load` | We couldn't load your jobs. Try again in a moment. | No pudimos cargar sus trabajos. Intente de nuevo en un momento. |
| `pro.jobs.offline` | You're offline. Your jobs load when you're back online. | No tiene conexión. Sus trabajos se cargan cuando vuelva a conectarse. |
| `pro.job.earnings` | You earn {amount} | Usted gana {amount} |
| `pro.job.size` | {beds} bedrooms, {baths} bathrooms | {beds} habitaciones, {baths} baños |
| `pro.job.size.studio` | Studio, {baths} bathrooms | Estudio, {baths} baños |
| `pro.job.accept` | Accept job | Aceptar trabajo |
| `pro.job.decline` | Decline | Rechazar |
| `pro.job.start` | Start job | Empezar trabajo |
| `pro.job.complete` | Mark complete | Marcar como terminado |
| `pro.job.release` | I can't make it | No puedo ir |
| `pro.job.open` | Open job | Abrir trabajo |
| `pro.job.back` | All jobs | Todos los trabajos |
| `pro.job.startHint` | You can start 2 hours before the booked time. | Puede empezar 2 horas antes de la hora reservada. |
| `pro.job.startLate` | The start window has ended. Write to support@cleanconnect.com. | Terminó el plazo para empezar. Escriba a support@cleanconnect.com. |
| `pro.job.detail.title` | Job details | Detalles del trabajo |
| `pro.job.address` | Address | Dirección |
| `pro.job.customer` | Customer | Cliente |
| `pro.job.notes` | Access notes | Notas de acceso |
| `pro.job.notes.later` | Access notes appear 2 hours before the start. | Las notas de acceso aparecen 2 horas antes del inicio. |
| `pro.job.notes.none` | The customer left no access notes. | El cliente no dejó notas de acceso. |
| `pro.job.access.hidden` | The address is shown after you accept. | La dirección se muestra cuando acepta. |
| `pro.job.access.ended` | Access to this job has ended. | El acceso a este trabajo terminó. |
| `pro.job.access.privacy` | Opening this job records that you viewed the address and notes. | Al abrir este trabajo se registra que vio la dirección y las notas. |
| `pro.job.privacy` | You can see the customer's name and address only around the time of the job. Each time you look, we record it. | Usted puede ver el nombre y la dirección del cliente solo durante el horario del trabajo. Cada vez que los consulta, queda registrado. |
| `pro.decline.title` | Decline this job? | ¿Rechazar este trabajo? |
| `pro.decline.body` | It goes back to the customer, who can pick someone else. You won't be offered it again. | Vuelve al cliente, que puede elegir a otra persona. No se lo ofreceremos de nuevo. |
| `pro.decline.confirm` | Decline job | Rechazar trabajo |
| `pro.decline.keep` | Go back | Volver |
| `pro.release.title` | Hand this job back? | ¿Devolver este trabajo? |
| `pro.release.body` | The customer is counting on you. We'll look for someone else, and we record every job handed back. | El cliente cuenta con usted. Buscaremos a otra persona y registramos cada trabajo devuelto. |
| `pro.release.late` | This starts in less than 24 hours. Late hand-backs are reviewed. | Empieza en menos de 24 horas. Revisamos las devoluciones de último momento. |
| `pro.release.confirm` | Hand it back | Devolverlo |
| `pro.release.keep` | Keep job | Conservar trabajo |
| `pro.complete.title` | Mark this job complete? | ¿Marcar este trabajo como terminado? |
| `pro.complete.body` | Only do this when the cleaning is finished. It can't be undone. | Hágalo solo cuando la limpieza haya terminado. No se puede deshacer. |
| `pro.complete.confirm` | Yes, it's done | Sí, ya terminé |
| `pro.complete.keep` | Not yet | Todavía no |
| `pro.toast.accepted` | Job accepted. The address is now on this page. | Trabajo aceptado. La dirección ya está en esta página. |
| `pro.toast.declined` | Job declined. | Trabajo rechazado. |
| `pro.toast.released` | Job handed back. | Trabajo devuelto. |
| `pro.toast.started` | Job started. | Trabajo empezado. |
| `pro.toast.completed` | Job marked complete. Thank you. | Trabajo marcado como terminado. Gracias. |
| `pro.err.window` | You can start 2 hours before the booked time, and up to 4 hours after. | Puede empezar 2 horas antes de la hora reservada y hasta 4 horas después. |
| `pro.err.changed` | This job changed. We refreshed it. | Este trabajo cambió. Lo actualizamos. |
| `pro.err.payment` | This request isn't paid yet, so you can't accept it. Try again later. | Esta solicitud todavía no está pagada, así que no puede aceptarla. Intente más tarde. |
| `pro.error.acceptUnavailable` | You can't accept jobs right now. Check your payout setup. | No puede aceptar trabajos en este momento. Revise la configuración de sus pagos. |
| `pro.err.forbidden` | Your profile isn't active yet, so you can't do this. | Su perfil todavía no está activo, así que no puede hacer esto. |
| `pro.err.gone` | This job is no longer on your list. | Este trabajo ya no está en su lista. |
| `pro.err.offline` | You're offline. Nothing was changed. Reconnect and try again. | No tiene conexión. No se cambió nada. Vuelva a conectarse e intente de nuevo. |
| `avail.title` | Your hours | Su horario |
| `avail.lead` | Customers can pick you only when you're free. Hours are South Florida time. | Los clientes solo pueden elegirle cuando usted está libre. Las horas son del sur de Florida. |
| `avail.setHours` | Set my hours | Indicar mi horario |
| `avail.editor.empty` | You haven't set any hours yet. Add the days and times you can work. | Todavía no indicó su horario. Agregue los días y las horas en que puede trabajar. |
| `avail.none` | Not working | No trabaja |
| `avail.range` | {start} to {end} | {start} a {end} |
| `avail.add` | Add hours | Agregar horas |
| `avail.add.for` | Add hours for {day} | Agregar horas para {day} |
| `avail.sheet.title` | Hours for {day} | Horas para {day} |
| `avail.sheet.presets` | Quick picks | Opciones rápidas |
| `avail.sheet.start` | From | Desde |
| `avail.sheet.end` | To | Hasta |
| `avail.sheet.save` | Save hours | Guardar horas |
| `avail.remove.label` | Remove {day}, {range} | Quitar {day}, {range} |
| `avail.remove` | Remove | Quitar |
| `avail.removed` | Hours removed. | Horas quitadas. |
| `avail.undo` | Undo | Deshacer |
| `avail.saving` | Saving... | Guardando... |
| `avail.saved` | Hours saved. | Horas guardadas. |
| `avail.hint.short` | A cleaning takes about 3 hours. Shorter hours can't be picked for any job. | Una limpieza toma unas 3 horas. Un horario más corto no se puede elegir para ningún trabajo. |
| `avail.error.order` | The end time must be after the start time. | La hora final debe ser posterior a la hora de inicio. |
| `avail.error.overlap` | These hours overlap other hours on {day}. Change one of them. | Estas horas se cruzan con otras del {day}. Cambie una de ellas. |
| `avail.error.limit` | You can have up to 21 blocks of hours. Remove one first. | Puede tener hasta 21 bloques de horas. Quite uno primero. |
| `avail.error.load` | We couldn't load your hours. Try again in a moment. | No pudimos cargar su horario. Intente de nuevo en un momento. |
| `avail.error.save` | We couldn't save your hours. Nothing was changed. | No pudimos guardar su horario. No se cambió nada. |
| `pro.profile.title` | Your profile | Su perfil |
| `pro.profile.lead` | This is what customers see on your public profile. | Esto es lo que ven los clientes en su perfil público. |
| `pro.profile.save` | Save profile | Guardar perfil |
| `pro.profile.saved` | Profile saved. | Perfil guardado. |
| `pro.profile.error` | We couldn't save your profile. Nothing was changed. | No pudimos guardar su perfil. No se cambió nada. |
| `pro.profile.error.zip` | One of the ZIP codes isn't in our service area. Check your list. | Uno de los códigos postales no está en nuestra zona de servicio. Revise su lista. |
| `pro.profile.error.load` | We couldn't load your profile. Try again in a moment. | No pudimos cargar su perfil. Intente de nuevo en un momento. |
| `pro.profile.notListed` | You're not listed to customers yet. We list you when your background check passes. | Todavía no está visible para los clientes. Lo publicamos cuando pase la verificación de antecedentes. |
| `pro.profile.view` | See my public profile | Ver mi perfil público |

**317 keys added in the first pass; the 2026-12-10 copy round adds 4, and a later round adds 2** (`bookings.error.assignmentLimit`, `pro.error.acceptUnavailable`) **and removes 1** (`home.nav.label`, unused, confirmed by Sable and Piper). The first four: (`pro.error.publicNameReserved`, `pro.job.privacy`, `pros.error.rateLimited`, `book.error.rateLimited`) and marks `book.error.openLimit` and `pro.job.access.privacy` superseded. Reused, not added: `auth.common.tryAgain`, `auth.common.cancel`, `auth.common.backOnline`, `auth.error.offline`, `auth.error.sessionEnded`, `common.loading`, `nav.book`, `nav.bookings`, `home.cta.signup`, `auth.login.submit`, `console.disabled.action`, `pros.title`, `pros.meta.title`, `svc.title`, `service.<code>`, `avail.block.*`, `avail.empty`, `avail.sameWeekdays`, the existing `bookings.*` and `book.*`.

## 12. Questions and hand-offs

**For Marco**
- **Q1 Cap counting.** You asked that the cap of 10 count `requested` jobs **plus accepted jobs not yet started**. Penny's `booking-expiry.md` counts only `requested`, and Argus (ADR 0003 section 10) wanted accepted-not-started counted with a cap of 3. The message `bookings.cap.body` and `book.error.openLimitMax` say "waiting for a pro, or confirmed and not started yet". If the lead keeps Penny's rule, the wording must drop the second half. Please settle it with D11.
- **Q4 Start-time range.** Is 8:00 AM to 4:00 PM (latest start) still right for customers? A 4:00 PM start with a 3-hour job ends at 7:00 PM, and pros' evening blocks go to 10:00 PM.
- **Q5 Service inclusions.** I wrote one-line "what it is for" descriptions only. Send the inclusion lists if you want them on `/services/`.
- **Q6 "Any available pro" turnaround.** The copy promises no time ("We find a pro for you"). Do you want a promise, and can the lead keep it? Same for the 3-business-day application answer.
- Confirm: notes window (2 h before to 12 h after), start window (2 h before to 4 h after), the 12-hour "pick another pro" nudge, the 30-day re-apply wait, the "from" price basis (studio or 1-bed, 1-bath, no extras), and "usted" for pros (M3).

**For Lloyd (and Rowan)**
- **Q2 Decline signal.** The customer cannot tell "any pro" from "a pro declined" after a refresh (section 0.2). If you want the persistent notice, one extra bookings column or a field in a customer RPC (for example `pro_declined_at`, set by `release_job`) is enough. Without it the notice only appears live.
- **Q3 Reapply date.** The page reads `reviewed_at` from the user's own application row (RLS allows it). `my_pro_status()` does not return it. No change is needed if Piper reads the row.
- `list_available_pros` needs a saved property, so `/book/` saves a new place at step 1 (section 5.1). Confirm that an abandoned saved place is acceptable.
- `get_job_access` returns null notes both before the window and when there are none. The page tells them apart with the clock. Fine for now.
- **Q7 Payout banner target** belongs to Penny (the onboarding screen does not exist yet).

**For Piper:** sections 0.2 and 2 (derived Expired state, 15-minute steps, network-only `/pro/*`, no address in storage), and removing the dead placeholder keys.
**For Linus:** map every server code that means "a connection is not set up" to the single banner in section 9.
**For Tessa:** section 10.
**For Argus:** the pro area never stores the address or notes; `customer_name` is shown as given; `pro.job.privacy` tells the pro the name and address show only in the job window and that each read is recorded.

## 13. Definition of done
1. Fits decisions: PWA on Netlify, no new function (every call is a direct RPC or REST call with the user's token), D12 pending.
2. Tests: `npx vitest run tests/unit/i18n` passes (7 tests). No page or E2E test exists yet; section 10 lists them for Tessa.
3. Security: no secret, no key name or variable on any customer page or in the console banner; address and notes in memory only.
4. Accessibility: headings, focus order, accessible names, live regions, targets, 200% text and 320 px are specified per screen; axe is not run (no pages built).
5. Bilingual: EN and ES for every string; ES is a draft pending Maria.
6. Performance: no new asset; lists are paginated (20) and the pro area is code-split by Piper.
7. Docs: this file; the superseded Wave 1 notes are listed in 0.1 and 0.2.
8. Small and reversible: docs and strings only.
9. Hand-off: see section 12.
