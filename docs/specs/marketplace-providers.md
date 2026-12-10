# Marketplace supply side: finding pros, applying, profiles, matching, the pro's job

> Owner: product-strategist (Marco). Date: 2026-12-10. Status: draft for the project lead.
> Builds on D1, D6 (no secret key, writes through RLS and narrow RPCs) and D7 (roles granted by the lead in SQL only). Reads: `docs/01-business-model.md`, `docs/03-architecture.md` section 2 and 5.3, `supabase/migrations/20261210100000..200`.
> Numbers: **[A]** = assumption with no source yet. Money rules (7% fee, 13% commission, $95/$159 guides) come from `docs/01-business-model.md`. No new external numbers are used.
> Spanish copy uses **usted** everywhere, pro-facing copy included (one register, no "tú").

## 1. Goal, who it is for, and the cut line

Hosts and property managers first (STR LTV:CAC about 14x vs about 5.8x for recurring homeowners, doc 01 section 5). What a host needs from supply: **a pro accepts fast, shows up, and the same quality repeats.** So this release optimizes **fill rate** (requests accepted within 30 minutes) and **trust before the first booking**, and defers everything that is about choice.

Today: a customer can add a place, request a booking (`/book/`), list and cancel (`/bookings/`). `pros` rows exist but nobody can become a pro, and a booking never gets a pro (`accept_job` requires `pro_id` already set, and nothing sets it).

**One release = P0 plus P1 below.** P2 is named so nobody builds it by accident.

| # | Story | Pri | Moves |
|---|---|---|---|
| S1 | Public: explore services and prices | P0 | Visit to quote rate |
| S2 | Public: find pros, read a profile | P0 | Quote to booking conversion (trust) |
| S3 | Apply to be a pro | P0 | Supply: applications, approved pros |
| S4 | Pro profile, services, service area | P0 | Supply quality, public trust |
| S5 | Weekly availability | P0 | Eligibility, utilization |
| S6 | Open pool: first eligible pro claims | P0 | Fill rate, time to accept |
| S7 | Pro job board and job detail | P0 | Fill rate |
| S8 | Pro starts and completes | P0 | Completed bookings per week |
| S9 | Customer sees their pro and the status | P0 | Cancellation rate, NPS |
| S10 | Pro releases a job ("can't make it") | P1 | Fill rate protection, host reliability |
| S11 | Customer cancels while no pro has accepted | P0 | Cancellation friction, disputes |
| S12 | Pro pauses ("not taking jobs") | P1 | Late cancellations by pros |
| L1 | Preferred pro / "Book Ana again" | P2 (next release) | Repeat-GMV share |
| L2 | Check-in/out photos, checklist | P2 (next release, Penny and Rowan) | Disputes, host trust |
| L3 | In-app messages, Web Push to pros | P2 | Fill rate |
| L4 | B9: under-reported beds/baths | P2 (Penny) | Pro pay disputes, leakage |
| L5 | Plus priority, Pro Boost placement, 10% top-rated commission | P2 | Retention |

## 2. Recommendation: how a booking gets a pro

### 2.1 Options

| | A. Customer picks a pro | B. Open pool, first eligible pro accepts |
|---|---|---|
| Customer effort | Browse, compare, wait for that one pro to answer | None extra: book, then "we are finding your pro" |
| Fill rate with few pros | Poor: one pro, one answer; a no-reply fails the request | Best: every eligible pro sees it; first to tap wins |
| Host fit | Hosts want reliability and speed, not a catalogue | Matches "a turnover must be covered" |
| Leakage | Higher: the customer sees and remembers one named pro early | Lower: the name is revealed at accept, contact details never |
| Build size | Preference column, expiry and re-route when the pro does not answer, plus the pro profile as a booking funnel | One RPC (`claim_job`), one board RPC |
| Payment fit | The destination account is known at booking | Destination is not known until accept (needs Penny, see section 9) |

### 2.2 Recommendation for launch: **B, open pool.** Add A as "Book Ana again" in the next release (L1).

Reasons: (1) with 10 to 25 pros [A] the binding constraint is fill rate, which is the metric hosts feel; (2) it needs the smallest build; (3) it keeps the first booking from depending on one person's phone; (4) the public pro profile still earns trust, so S2 stays, but without a "book this pro" button; (5) after a first completed clean, a preferred pro (L1) is the strongest lever on repeat-GMV share, and by then we have ratings to rank on. Principle: **the platform picks for the first job, the customer picks for the repeat.**

Costs we accept: a customer cannot choose on job one, and the pro who answers first may not be the best. Mitigations: only active (vetted) pros appear; the board hides jobs from pros with a rating under 4.0 once they have 5 or more reviews [A]; the customer sees the pro's profile at accept and can cancel free until 24 hours before start (existing rule).

### 2.3 Pool rules (testable)
- A job is **on the board** when: `status = 'requested'`, `pro_id is null`, `payment_secured_at is not null`, `scheduled_at > now() + 2 hours` [A], and it is not older than 24 hours on the board [A]. Unpaid requests never reach pros.
- A pro is **eligible** when all hold: `profiles.role = 'pro'`; `pros.active`; `pros.payout_status = 'enabled'`; `accepting_jobs`; the property ZIP is in `pros.service_zips`; the service is in `pros.services`; `scheduled_at` (America/New_York) falls inside one of the pro's weekly windows and the job fits (start to start + planned length [A: 3 h default, fixed until per-service durations exist]) without overlapping the pro's other accepted or in-progress jobs; the pro is not the customer.
- **Claim = accept.** `claim_job(booking_id)` sets `pro_id = auth.uid()` and `status = 'accepted'` in one statement under a row lock. The second pro gets `already_claimed` (409). `accept_job` stays for direct assignment later (L1) and for a pro to confirm a job assigned by the lead.
- If nobody claims: the customer sees "Still finding your pro" after 30 minutes, and can cancel free (S11). The job leaves the board 2 hours before start. The unclaimed hold is released by the customer's cancel or by Penny's sweep (O7 needs the lead's approval); this spec does not add a scheduled job.
- The board is **pull, not push**: Realtime cannot deliver rows a pro cannot select (the `bookings` policy lists parties only, and `pro_id` is null), so the board is an RPC polled every 30 seconds while the app is open. See risk R2.

## 3. Public: explore services and find pros (no sign-in)

### S1 Explore services
**As** an STR host (or any visitor) **I want** to see what each service includes and what it costs before I sign in, **so that** I can decide in under a minute.
**Moves:** visit to quote rate; quote to booking (doc 01: "never ask for sign-up before a price").
- Given I am signed out, when I open `/services/`, then I see each active service from `service_prices` (standard, deep, move-out, add-ons) with a "from" price computed by `quote_price` and a **Get a quote** button that goes to the existing quote step. No call needs a token.
- Given a service is inactive or `is_test_value`, then it never shows with a real price (placeholder rows must not be shown as prices; the lead replaces them before launch, see risk R6).
- Given my language is Spanish, then names, inclusions and the fee note are in Spanish; money stays `$1,234.56`.
- Host entry point: the page leads with the STR turnover wording ("Turnover between guests") and links to the host plan teaser.

### S2 Find pros and read a profile
**As** a visitor **I want** to see who cleans in my area, with ratings and what they do, **so that** I trust the platform before I pay.
**Moves:** quote to booking conversion; SEO entry points (doc 01 section 5 asks for cheap channels).
- Given I am signed out, when I open `/pros/`, then I see up to 20 active pros per page, filterable by county (derived from the ZIP table), service and language, sorted by rating (pros with fewer than 3 reviews sort after rated ones and show **New**).
- Given a pro has `reviews_count < 3`, then the rating is replaced with "New" (never "0.0").
- Given I open a profile, then I see only the public fields in section 5. There is **no** phone, email, address, last name, payout or background field, and no button to book that pro (L1).
- Given the pro's `active` becomes false, then the profile returns "not found" to signed-out visitors. A **customer with a booking by that pro** still sees the profile card on that booking (see S9).
- Given there are no pros for my filter, then I see an empty state with "Get a quote anyway: we match you with a verified pro", never a dead end.
- Scraping limit: the list endpoint is the table read with column grants and `limit 20` per page; the page size is capped at 50 by the client and RLS only lets active rows through. No contact data exists in the public columns, so scraping yields nothing we do not publish.

## 4. Supply: becoming a pro

### S3 Apply to be a pro
**As** an independent cleaner or small company **I want** to apply in my language in about 3 minutes on my phone, **so that** I can start getting paid jobs with no lead fees.
**Moves:** applications, approval rate, days from application to first job.
Flow: signed-in user opens `/pros/apply/` (sign in first: it is the account the role will attach to) then submits one form, then sees "Application received" with what happens next.

Form fields (one column, labels above): full name, mobile phone, home ZIP, ZIPs they serve (multi-select from the service-area list), services they offer, languages, years of experience, a short bio (max 500 characters), "I have my own supplies" yes/no, "I can show a photo ID and pass a background check" (required checkbox, with a plain explanation), and "I work as an independent contractor" acknowledgement (required; the contractor model, doc 01 section 9).

Acceptance:
- Given I am signed in as role `user`, when I submit a valid form, then one row is inserted into `public.pro_applications` as me with `status = 'submitted'`. I cannot set `status`, `reviewed_at` or `reviewed_by`.
- Given I already have an application with status `submitted` or `approved`, then a second insert is refused (partial unique index on `applicant_id` for those statuses) and the page shows my application status.
- Given I am signed out, then the page sends me to sign in and returns here with my typed draft kept in the browser.
- Given my application is `rejected` I may re-apply after 30 days [A]; the form tells me when.
- Given any user, then they can read only their own application (RLS), and no client can update or delete it. Withdraw is done through support in this release.
- The phone number is personal data: it exists only on the application, is never in a public column, and is never returned to a customer.
- Every label, error and the confirmation page exist in EN and ES.

**Lead process (no new admin UI in this release, D7):** the lead reads new applications in the Supabase dashboard, runs the vetting steps (ID, background check, a short call [A: 15 min]), then in the SQL editor:
1. `update public.pro_applications set status = 'approved', reviewed_at = now()` for the row;
2. `update public.profiles set role = 'pro'` for the user (the only way, D7; the role audit trigger records it);
3. `insert into public.pros (id, public_name, bio, service_zips, services, languages, years_experience, background_check_status, active)` from the application, with `active = false`;
4. after the background check passes and the pro finishes payout onboarding (`payout_status = 'enabled'`, set by Penny's webhook RPC), `update public.pros set background_check_status = 'passed', active = true`.
A pro is therefore **visible and claimable only when the lead and Stripe have both said yes**. The lead keeps the SQL snippet in `docs/specs/` or the runbook (Ada or Nell to place; not in this file's scope).

Quality bar [A]: ID verified; background check passed (FCRA-compliant vendor, doc 01 section 9; vendor and cost are the lead's open item O-M1); insurance status recorded for later (general-liability proof is a P2 requirement); fluent in English or Spanish; a phone that works. Removal: the lead sets `active = false` on two no-shows, one safety report, or a rating under 4.0 across the last 10 reviews [A].

### S4 Pro profile, services and service area
**As** an approved pro **I want** to edit how customers see me and where and what I work, **so that** I get the right jobs.
**Moves:** eligible pool size per ZIP, profile completeness, rating.
- Given I am a pro, when I open `/pro/profile/`, then I can edit: public name (first name plus last initial, max 40 characters, validated by a check), bio (max 500 on screen; the column check stays 2000), languages, years of experience, services I offer (from active `service_prices` services), and ZIPs I serve (chosen from the service-area list, at most 50).
- Given I pick a ZIP that is not in `service_areas`, then the save is refused (a trigger or RPC checks every element; the CHECK on the column cannot do it).
- Given I am a pro, then I cannot write `rating`, `reviews_count`, `jobs_completed`, `active`, `background_check_status`, `payout_status`, `stripe_account_id` or `hourly_floor_cents` (no column grant).
- Given the profile has no public name, bio or ZIPs, then I see a "finish your profile" banner and I am not shown on `/pros/` until `active` (set by the lead), regardless.
- Pro pay is **not** a pro setting at launch: price comes from `service_prices` and the pro earns price minus the 13% commission (10% from L5). The pro sees the exact earning on every job (S7). This keeps the "published pay" promise (FTC-Handy case, doc 01 section 9, S21).

**Service area data.** `public.service_areas(zip text primary key, county text check in ('miami_dade','broward','palm_beach'), city text)` is reference data, public select, written by migration only. **Rowan** seeds it from a verified public source (Census ZCTA-to-county relationship file, https://www.census.gov/geographies/reference-files/time-series/geo/relationship-files.html, or USPS data); ZIP prefixes alone are not reliable across the three counties. The same table validates `properties.zip` at booking: a ZIP outside it shows "We do not serve this ZIP yet" (EN/ES) with an email-me option [A: waitlist table is P2; for now a mailto to support@cleanconnect.com].

### S5 Weekly availability
**As** a pro **I want** to set the days and hours I can work, **so that** I only see jobs I can take.
**Moves:** supply utilization (booked hours over available hours), fill rate.
- Data: `public.pro_availability(id, pro_id default auth.uid(), weekday smallint 1..7 (ISO, 1 = Monday), start_min smallint 0..1439, end_min smallint 1..1440, check end_min > start_min)`. At most 21 windows per pro [A]. All times are **America/New_York** (all three counties are Eastern), stored as local minutes, never as UTC.
- Given I am a pro, then I can insert, update and delete only my own windows (RLS on `pro_id = auth.uid()`); nobody else, including customers, can read them. They are used only inside the SQL that builds the board and checks the claim.
- Given two of my windows overlap on one weekday, then the save is refused with a field message.
- Given I have no windows, then my board is empty with the message "Set your hours to see jobs" (EN/ES) and a link to the editor.
- UI: a seven-day list with one "Add hours" sheet per day and a "Same hours every weekday" shortcut. Default empty (a pro who does nothing sees nothing, which is safe).
- Daylight-saving: a window is a local wall-clock range, so "9 to 5" stays 9 to 5 after the clock change (test: a job on the DST change date).

## 5. Public vs private pro data (exact)

`public.pros` after the supply migration. **Public** = granted to `anon` and `authenticated` for select, only while `active` (policy "public reads active pros").

| Column | Public | Pro can edit | Notes |
|---|---|---|---|
| `id` | yes | no | The pro's user id. Used in URLs. |
| `public_name` (new) | yes | yes | First name and last initial, e.g. "Ana R." |
| `bio` | yes | yes | Max 500 shown, never with links or phone numbers (client warning; moderation is the lead's). |
| `service_zips` | yes | yes | Coverage only. |
| `services` (new, `text[]` of service codes) | yes | yes | Must exist in `service_prices`. |
| `languages` (new, `text[]`, `en`/`es` first) | yes | yes | |
| `years_experience` (new, `smallint`) | yes | yes | Self-declared. |
| `rating` | yes | no | Shown as a number only when `reviews_count >= 3`. |
| `reviews_count` (new) | yes | no | Written only by the review RPC (deferred). |
| `jobs_completed` (new) | yes | no | Written only by `complete_job`. |
| `active` | yes (needed by the policy; the value is always true in a public read) | no | |
| `hourly_floor_cents` | **no (revoke the current public grant)** | no | Not used at launch: prices come from `service_prices`. Rowan removes it from the public column list; keeping it public would invite price talk off-platform. |
| `accepting_jobs` (new, `boolean default true`) | no | yes | Pause switch (S12). Own row only. |
| `background_check_status` | **never** | no | Only the derived "Verified" label is public (implied by `active`). |
| `stripe_account_id`, `payout_status`, `stripe_synced_at` | **never** | no | Written by Penny's RPCs. |
| `created_at` | no | no | |
| Phone, email, ID documents, full legal name | **never, and not in this table** | n/a | They live on the application or in Auth only. |

**`access_notes` is not a pro column.** It lives on `properties` (door codes, lockbox, parking). Rule: **never public, never on the board, never to any pro before accept.** A pro reads it only through a narrow RPC `get_job_details(booking_id)`, only when `pro_id = auth.uid()`, `status in ('accepted','in_progress')`, and `now() >= scheduled_at - interval '24 hours'` [A] (before that the pro sees address area only). After `completed` or `cancelled` it stops returning it. The customer's own `properties` grants are unchanged.

What a **pro** can see before accept (board row): service name, add-ons, bedrooms, bathrooms, ZIP and county, date and start time, **what the pro earns in dollars** (price minus commission), whether it is a host turnover or a home clean. **Not** the street address, the customer's name, phone or access notes, and not the property id. After accept: street address, the customer's first name, and the notes in the window above.

A **customer** sees about their pro: the public fields above, via a new policy "pros: a customer reads the pro on their own booking" (select, to authenticated, `exists (select 1 from bookings b where b.pro_id = pros.id and b.customer_id = auth.uid())`), still limited by the same column grant. This keeps the card visible even if the pro is later deactivated. Nothing else (no phone, no email) in this release.

## 6. Pro experience: accept, start, complete

Bottom tab bar for pros (interaction-design-hig): **Today, Jobs, Earnings, Account**. Launch builds Today, Jobs and Account; Earnings shows the per-job amount and a "Payouts are handled by Stripe" link until Penny's payout view exists.

### S6 / S7 Job board and claim
**As** an eligible pro **I want** to see open jobs that fit my area and hours and take one with one tap, **so that** I fill my week.
**Moves:** fill rate (target 80% of paid requests accepted within 30 minutes [A]), median time to accept.
- Given I am an eligible pro, when I open **Jobs**, then I see board rows in start-time order, each with: service, beds/baths, ZIP, date and time, earnings, and a **Take this job** button. The list refreshes every 30 seconds while visible and on pull-to-refresh.
- Given a job is outside my ZIPs, services or hours, or overlaps another of my jobs, then it is not shown.
- Given two eligible pros tap at the same time, then exactly one succeeds; the other sees "Someone just took this job" (409 `already_claimed`) and the row disappears.
- Given I claim a job that left the board or whose time was reached, then I get "This job is no longer available" and nothing changes.
- Given I am not role `pro`, not `active`, not `payout_status = 'enabled'`, or paused, then the RPC returns `forbidden` and the board says why in plain words (for example "Finish payout setup to take jobs", with a link).
- Given I take a job, then the booking becomes `accepted`, my id is the `pro_id`, a `private.booking_events` row `claim_job` records actor and times, and the customer's screen updates (S9).
- Limits: at most 5 open accepted jobs per pro [A] at launch to protect fill for others; the claim RPC counts them.
- The RPC rate limit is the existing guard pattern (Blobs counter per user) in the function layer; the database enforces eligibility itself, because a pro's token can call the RPC directly.

### S8 Start and complete
**As** a pro **I want** to mark On my way, Start and Complete, **so that** the customer and the platform know the state and I get paid.
**Moves:** completed bookings per week with rating 4.5 or more (north star), time from completion to payout.
- Given a job is `accepted` and now is within 2 hours before start through 4 hours after [A], when I tap **Start job**, then `start_job` moves it to `in_progress` (the RPC exists). Outside that window it returns `invalid_transition` with a clear message ("You can start 2 hours before the booked time").
- Given a job is `in_progress`, when I tap **Mark complete**, then a new `complete_job(booking_id)` RPC moves it to `completed` (only the assigned pro, only from `in_progress`), increments `jobs_completed` in the same transaction, and writes the audit row. It does **not** capture money: capture timing (24 hours with no dispute, or photos) is Penny's rule.
- "On my way" is a **client-only label in this release** (no status, no notification) so that no new status is added.
- Photos and the checklist (L2) are next release. Until then the disputed-job evidence is thin (risk R4); the release note must say so.
- Offline: the Today and job detail pages load from cache; **Start and Complete require a connection** in this release (a queued write needs idempotency work, deferred; Piper confirms).

### S10 Pro releases a job (P1)
**As** a pro **I want** to hand a job back when something changes, **so that** the host is covered and I do not no-show.
**Moves:** fill rate protection, host cancellations, no-show rate.
- Given I hold an `accepted` job not yet started, when I tap **Can't make it**, then `release_job(booking_id)` sets `pro_id = null`, `status = 'requested'`, and the job returns to the board (if it still qualifies).
- Given the job starts in more than 24 hours, then there is no consequence. Given it starts within 24 hours, then the audit row is flagged `late_release` and the lead sees it in the dashboard; two late releases in 30 days [A] triggers a review. No money penalty in this release.
- The customer gets "We are finding you a new pro" (EN/ES), not a cancellation. A job that cannot be re-filled before 2 hours out shows the S11 message.

### S12 Pause (P1)
- Given I set **Not taking jobs**, then `accepting_jobs = false`, my board is empty, my accepted jobs are unchanged, and my public profile is unchanged.

## 7. Customer experience

### S9 Customer sees their pro
**As** a customer **I want** to know who is coming and what is happening, **so that** I am not anxious about letting someone in.
**Moves:** cancellation rate, support contacts, NPS (customers).
States on `/bookings/` and the booking detail (EN/ES, `Intl.DateTimeFormat`):
| Status | Customer sees |
|---|---|
| `requested`, payment secured, no pro | "Finding your pro. Most requests are accepted within 30 minutes." (after 30 min: "Still looking. You can cancel for free.") |
| `requested`, unpaid | Existing payment flow and 30-minute hold message |
| `accepted` | Pro card: public name, rating and count (or New), jobs completed, languages, bio; "Ana R. accepted · Tue, Jan 6 · 10:00 AM" |
| `in_progress` | "Ana R. has started your clean" |
| `completed` | "Done. How was it?" (review prompt arrives with the reviews RPC; deferred) |
| `cancelled`/`expired` | Existing wording |
- Given a pro is assigned, then the booking row's `pro_id` and the S9 card are visible through the existing "parties read" policy plus the new pros policy; no other customer can see the card.
- Given status changes, then the screen updates through Realtime (customer is a party, so RLS lets it through) or a refresh at most 30 seconds later.
- The customer never sees the pro's phone or email. For access problems on the day, the page shows support@cleanconnect.com [D10.6]. In-app messaging is L3 and is a known leakage-safe path.

### S11 Customer cancels while no pro has accepted (P0, small, needs a rule change)
- Given a booking is `requested` with `pro_id is null` (secured or not), when I cancel at any time, then it is free and the hold is released, **even inside 24 hours**. The current `cancel_booking` raises `fee_applies` for any secured booking within 24 hours; that is wrong when no pro was ever promised (customer would pay for the platform's failure to match). Needs Rowan and Penny (section 9).
- Given a pro has accepted, then the existing rule stays: free until 24 hours before; inside 24 hours Penny's fee applies.

## 8. Metrics and events (hosts first)

Definitions are SQL over `bookings` and `private.booking_events`; at launch the lead reads them in the dashboard (no BI tool). Targets are **[A]** until real data.

| Metric | Definition | Launch target [A] |
|---|---|---|
| **Fill rate** (north-star input) | Paid requests (`payment_secured_at` set) with a `claim_job` event within 30 minutes of `payment_secured_at`, over all paid requests, by county and by `properties.kind` (hosts vs homes) | 80% (hosts first) |
| Median time to accept | Median of (`claim_job` time minus `payment_secured_at`) | under 20 minutes |
| Unfilled rate | Paid requests that reach 2 hours before start with no pro | under 5% |
| Pro supply | Applications; approved; active (claimable); active with 1+ job in the last 14 days | 10+ active per launch county before opening it |
| Application funnel | submitted to approved to active to first completed job; median days | 10 days or less to first job |
| Supply utilization | Booked hours over available hours (from `pro_availability`) | 25% to 60%; below means too many pros, above means a shortage |
| Pro reliability | Late releases and no-shows per 100 accepted jobs | under 3 |
| Cancellation rate | Cancelled over created, split into customer, no-match, pro release | under 10% (customer) |
| Public funnel | `/services/` and `/pros/` visits, quote starts, bookings | track only |
| Completed bookings per week with rating 4.5+ | Project north star (`knowledge/product-strategist/docs/metrics-and-requirements.md`) | set after 4 weeks of data |

Analytics events (no personal data in the payload): `pros_list_viewed`, `pro_profile_viewed`, `pro_apply_started`, `pro_apply_submitted`, `pro_profile_saved`, `availability_saved`, `job_board_viewed`, `job_claimed`, `job_claim_lost`, `job_started`, `job_completed`, `job_released`, `booking_no_pro_30m`. Where they are stored is Piper's and Nell's call (Free plan, no new service); until then the database events above are the source of truth.

## 9. Implementation contract (for the experts, one release on the Free plan)

No new service, no scheduled job, no secret key (D6). All writes are RLS-guarded grants or narrow `security definer` RPCs (`set search_path = ''`, `revoke ... from public, anon`, `auth.uid()` and role checked inside, stable error words as in migration 3).

**Rowan (schema, additive migration):**
- `pros`: add `public_name`, `services`, `languages`, `years_experience`, `reviews_count`, `jobs_completed`, `accepting_jobs`. Public column grant becomes exactly the "Public = yes" rows of section 5 (drop `hourly_floor_cents`). Pro update grant: `public_name, bio, service_zips, services, languages, years_experience, accepting_jobs`. Add the "customer reads the pro on their own booking" policy. Trigger or RPC that checks every `service_zips` element against `service_areas` and every `services` element against `service_prices`.
- New tables, RLS on, `revoke all` first: `service_areas` (public read, migration-written), `pro_applications` (insert and select own; no update or delete; partial unique index for open applications; no client write on `status`), `pro_availability` (own rows only, no public read).
- New RPCs: `claim_job(booking_id)`, `list_open_jobs()` (returns only the sanitized board columns, for an eligible pro), `get_job_details(booking_id)` (address and the `access_notes` window), `complete_job(booking_id)`, `release_job(booking_id)`. `start_job` gets the time-window check. Eligibility is one SQL function reused by `list_open_jobs` and `claim_job`, so what is shown and what is allowed cannot drift.
- `cancel_booking`: skip `fee_applies` when `pro_id is null` (S11). `booking_events` records `claim_job`, `release_job` (with a `late` flag), `complete_job`.
- Indexes: `bookings (status, scheduled_at) where pro_id is null`, `pro_availability (pro_id, weekday)`, a GIN index on `pros.service_zips` if the directory filter needs it.
- Check the Free plan storage and row budgets: these tables are small (hundreds of rows).

**Penny (payments), needs a decision before build:**
- The pool means the pro is unknown when the customer's hold is created, so the current flow (`transfer_data.destination` at create) cannot be used as written. She chooses how the destination and `application_fee_amount` are set at claim or at capture (for example a transfer at capture), within D9 and the S9 attach rules, and states what a hold can survive (about 7 days).
- Confirm S11 (no fee when no pro accepted), the 24-hour no-dispute capture, and `payment_secured_at` as the board's gate. The commission shown to the pro is computed at claim (13%, 10% for top-rated with 50+ jobs, L5).
- **L4, B9 (under-reported beds/baths): recorded as a later Penny item.** A host or customer under-states beds or baths, the price comes from the property row, and the pro finds a bigger home. Penny designs a rule: pro reports a mismatch with a photo at start; the customer is asked to approve a price delta before work or the job is completed at the original scope; limits and evidence for disputes. Not in this release; the pro job detail already shows beds and baths so the pro can see the mismatch and tell support.

**Piper and Wren (screens, copy):** pages `/services/`, `/pros/`, `/pros/profile/` (public profile by `?id=`), `/pros/apply/`, and the pro area `/pro/` with tabs Today, Jobs, Earnings, Account plus `/pro/profile/` and `/pro/hours/`. Wren writes flows and the EN/ES copy with usted. Sample keys (same keys in `en.json` and `es.json`): `pros.list.title` ("Cleaning pros near you" / "Profesionales de limpieza cerca de usted"), `pros.rating.new` ("New" / "Nuevo"), `apply.submit` ("Send my application" / "Enviar mi solicitud"), `apply.received` ("We got it. We will contact you within 3 business days." / "Lo recibimos. Nos comunicaremos con usted en 3 días hábiles."), `job.claim` ("Take this job" / "Tomar este trabajo"), `job.claim.lost` ("Someone just took this job" / "Otra persona ya tomó este trabajo"), `booking.finding` ("Finding your pro" / "Buscando a su profesional"), `booking.pro.accepted` ("{name} accepted your booking" / "{name} aceptó su reservación"). Maria reviews the Spanish before release (same gate as D10.7 for sign-in text). The "3 business days" promise is an **[A]** the lead must be able to keep.

**Argus (review):** the public column list (section 5), `list_open_jobs` leaking no address or name, `get_job_details` and the `access_notes` window, the new policy on `pros`, the application phone number as personal data, claim races, direct-RPC abuse (a pro token calling `claim_job` in a loop).

**Tessa (tests, all with mocks, no real Stripe):**
- pgTAP: anon selects only the public `pros` columns (`select *` fails with 42501; `select access_notes`-style columns of `properties` fail for anon and pros); `background_check_status`, `stripe_account_id`, `payout_status`, `hourly_floor_cents` are not selectable by anon or authenticated; a pro cannot update `rating`, `active`, `jobs_completed`; `pro_applications` insert-own, read-own, no update, no second open application, `status` not writable; `pro_availability` is private; `claim_job` race (two sessions, one winner); ineligible claim (wrong ZIP, wrong service, outside hours, overlapping job, paused, unpaid, not payout-enabled) is refused; `list_open_jobs` shows no street address, name or notes; `get_job_details` returns notes only inside the window and only to the assigned pro; `release_job` and `complete_job` transitions; `cancel_booking` with no pro is free inside 24 hours; a DST-change-date availability case.
- Playwright (iPhone, Pixel, desktop) with axe, EN and ES: public `/services/` and `/pros/` signed out; apply form (valid, invalid, duplicate); pro edits profile and hours; two pro contexts racing for one job; customer sees the pro card after claim; the empty states.
- Acceptance IDs: every Given/When/Then bullet above is one test case; QA numbers them when writing the plan (Tessa and the orchestrator agree the ids).

## 10. Open items, risks and decisions needed

**Decisions for the lead (proposals, not decided):**
- **M1.** Background-check vendor and cost per pro (not in doc 01's cost lines beyond "Checkr" in tech). Until chosen, the lead vets manually and `background_check_status` is set by SQL; this is slow and is the real limit on supply growth.
- **M2.** Approve **open pool for launch** and "Book Ana again" next (this spec's recommendation). If the lead prefers customer-picks, S6, S7 and the pool RPCs change and L1 moves into this release.
- **M3.** Approve usted in pro-facing Spanish (this spec uses it everywhere).
- **M4.** Launch supply bar: 10 active pros per county before booking opens there, and a manual WhatsApp or email broadcast to pros for new jobs until push exists [A].

**Risks:**
- **R1 Payment destination in a pool** (section 9, Penny). Highest technical risk; it blocks claim from being "accept and charge to this pro".
- **R2 Pull-only board.** Without push or email, a pro who is not in the app does not see jobs, so the 30-minute fill target is hard. Mitigation: manual broadcast at launch, then Web Push (Piper) triggered by a function when payment is secured (needs the lead's approval as a data job, O7).
- **R3 Disintermediation.** Names are public and the pro learns the address at accept. Mitigations: no contact fields anywhere, no phone shown to either side, the guarantee and invoicing as the value (doc 01 section 9), "Book again" inside the platform (L1).
- **R4 No photos in this release** (L2): disputes have weaker evidence. The release notes should say so; it is first on the next list.
- **R5 Worker classification.** Pros set availability and may pause, there is no exclusivity, and pay is a fixed published rule; these keep the contractor story consistent (counsel review open in doc 01).
- **R6 Test prices.** `service_prices` rows are still `is_test_value = true`. The public `/services/` page must not go live until the lead's migration replaces them with the doc 01 guides (standard from $159, deep from $289, move-out from $299, STR turnover from $95 + $15 per extra bedroom). The turnover service does not exist yet in `service_prices` and hosts are the priority: **Rowan adds `str_turnover` in the same migration.**
- **R7 Service-area data quality** (ZIPs that straddle counties, PO-box ZIPs): Rowan documents the source and the date.
- **R8 Application SLA.** If we promise 3 business days and miss it, supply dries up. Track the median.

**Needs (for the orchestrator to route):**
- **Rowan:** the schema, RPCs, policies and indexes in section 9; `str_turnover` service; `service_areas` seed from a cited source.
- **Penny:** pool payment destination design; S11 fee rule; B9 as a later item (L4); capture timing; the commission at claim.
- **Argus:** security review of sections 5 and 9 before release.
- **Tessa:** the test plan above and the go/no-go.
- **Wren and Piper:** the pro and public screens, flows and EN/ES copy; offline behavior for Today and job detail.
- **Nell:** confirm no new function is needed beyond what the RPCs need (the claim and board calls can be direct RPCs under the user's token); Web Push trigger options on the Free plan.
- **Ada (agent-builder):** none for this file; the lead's approval/vetting SQL snippet needs a home in the runbook.

## 11. ADR 0003 values (Marco, final, 2026-12-10)

Owner: product-strategist (Marco). These are the values the ADR marks `[A]` for product. They are assumptions, not sourced facts, and they live in one place in the migration so a change is one edit. Status: proposal for the project lead, together with ADR 0003 (option c, hybrid). Section 3 (the open pool, `claim_job`, `list_open_jobs`) is superseded if the lead approves the ADR.

| Value | Final | Why | Review when |
|---|---|---|---|
| Planned job length (availability and overlap check) | **180 min, flat** | Covers a standard clean and most STR turnovers. Deep and move-out cleans run longer, so the overlap check under-counts them. The pro can decline. A per-service length is a later change. | Median completed duration per service is known (after about 50 jobs). |
| `access_notes` window (`get_job_access`) | **2 h before to 12 h after** `scheduled_at` | I withdraw my 24 h before: Argus's stricter 2 h costs us little, because pros arrive at the start time and the lockbox is needed on site. | A pro reports not getting the code on a real job. |
| `start_job` window | **2 h before to 4 h after** `scheduled_at` | Matches the notes window and allows a late start. Later than 4 h is a lead call. | Count of `outside_job_window` refusals. |
| Wait before re-applying after a rejection | **30 days** | Long enough to stop spam, short enough for a pro who fixes the gap. | Share of re-applications approved. |
| Retention of rejected and withdrawn applications (phone, legal name) | **90 days, then delete or anonymize** | Phone is personal data and a rejected applicant is not our customer. Approved applicants' data stays with the `pros` row. Counsel confirms before launch. | Counsel review (doc 01 open item). |
| A request counts as stuck (the lead's query) | **12 h** unassigned, or assigned and unanswered | Enough for a pro to answer overnight. Sort requests that start within 24 h first, whatever their age. | Median time to accept. |
| `pros.languages` list | **en, es, ht, pt, fr** (at most 5) | Matches South Florida: Spanish, Haitian Creole, Portuguese, French. Adding a code later is a check-constraint change. | A real applicant needs another code. |
| Application page path | **`/pro/apply/`** | The apply form needs sign-in and belongs to the pro area. `/pros/` stays public (list and profiles). This replaces `/pros/apply/` in section 9. The "3 business days" reply promise stays an [A] the lead must be able to keep. | None. |

### Report: ADR 0003 option (c) hybrid versus the open pool (M2)

**I agree with (c).** Reasons:
- **Argus T6 is decisive.** My pool let any approved pro claim, read an address and release. Anti-harvest limits would be extra build and extra review for a launch with 10 to 25 pros. Choosing the pro is also the better customer promise.
- **My pool's gate does not hold at launch.** I said the board shows only jobs with secured payment. With `payments_enabled` off, nothing is ever secured, so the board is empty or shows unpaid requests to everyone.
- **Fill rate for hosts is protected.** The customer sees only pros who are free, and "Any available pro" plus the lead's assignment covers the rest. At launch volume the lead can assign within minutes, which is the same as a 30-minute fill target (a metric, not a promise).

Costs to accept, with the metric each moves:
1. **Fill rate depends on the lead's manual assignment.** Track requests accepted within 30 minutes and the stuck count daily. If stuck requests pass about 5 per day, the manual path is the supply limit and a pool (with its own ADR and Argus review) comes back.
2. **A host with several properties wants a favorite pro per property.** This is the "Book again" item (L1), now closer to the release. Recommend it as the next story, since it moves repeat-GMV share and bookings per host property.
3. **A declined or silent pick delays the host.** The customer message must say that plainly and offer "pick another pro" in one tap (copy for Wren: key `booking.pro.declined`).
4. **Pro-side cost:** pros lose the choice of jobs. Acceptable at launch, but watch pro NPS and the release rate.

### Report: the open-request cap (Argus E2 versus Penny D11)

Argus wants 3, counting `accepted` jobs that have not started. Penny wants 10, counting `requested` only, while payments are off. My recommendation:

- **Payments off: one cap of 10, counting `requested` plus `accepted` not started.** This takes Argus's point (a customer cannot pile up unpaid accepted jobs that tie up pro time) and Penny's point (3 would be a lifetime lock, since nothing is released after 30 minutes).
- **Payments on: 3 unpaid `requested`, as in 03 §5.3.** Accepted and secured jobs are paid, so they are not abuse and do not count.
- **Why not 3 while payments are off:** a host with four properties has four or more turnovers open at once. A cap of 3 that counts accepted jobs blocks my first segment (hosts, modeled LTV:CAC about 14x) within the first week. This is the largest business risk in the choice.
- **Why not 10 counting `requested` only:** Argus's abuse case stays open through accepted jobs.
- **Metric and trigger:** count `open_booking_limit` errors per week by role. If a real host hits it twice, raise the cap to 25 by editing the one value (the lead's SQL), and have Argus re-check the abuse bound (the Blobs limit of 10 creations an hour stays in front). Everything here is an [A].
- Needs: Argus and Penny confirm that the combined 10 meets their intent; Rowan puts both caps in the same single-value place as the numbers above.
