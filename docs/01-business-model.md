# 01 — Business Model: A South Florida Cleaning Marketplace

> Research date: 2026-12-08. Figures marked **[S#]** come from the sources at the bottom of this file. Figures marked **[A]** are planning assumptions made for this model. Change them as real data comes in. This is planning material, not financial, legal or tax advice.

## 1. The use case

CleanConnect is a two-sided marketplace for Miami-Dade, Broward and Palm Beach counties.

| Side | Who | Main job to be done |
|---|---|---|
| Demand | Homeowners | A recurring (weekly or every two weeks) standard clean from a trusted, vetted pro |
| Demand | Airbnb / short-term-rental (STR) hosts and co-hosts | Same-day **turnovers** between guests, with a photo checklist, linen reset and a backup cleaner if someone cancels |
| Demand | Landlords and property managers | Move-in/move-out cleans, cleans between tenants, common areas |
| Demand | Real estate investors (flips, BRRRR) | Post-construction and pre-listing deep cleans, often on short notice |
| Supply | Independent cleaners and small cleaning companies | Steady, nearby, well-paid jobs without paying for leads |

**Why South Florida:** the STR market is very large. AirDNA counts about **20,100 active STR listings in Miami** [S1], **18,700 in Miami Beach** [S2], **13,700 in Fort Lauderdale** (+24% YoY) [S3] and **5,300 in West Palm Beach** [S4] as of Nov 2026, with ~61–62% occupancy. Market boundaries can overlap, so treat the sum (~58k) as a rough upper bound. Each occupied listing needs a turnover after every stay. At 62% occupancy and stays of about 3–4 nights [A], each listing needs **~4–6 turnovers a month**. That is several hundred thousand cleans a month in the region. These jobs are urgent and repeat often, which makes them the best wedge for a marketplace.

**Bilingual from day one:** Miami-Dade is majority Hispanic [S15], and a large share of cleaners and customers prefer Spanish. The UI, notifications and support must be in English and Spanish. Add Portuguese and Haitian Creole later.

## 2. Services and local pricing

| Service | South Florida market price | CleanConnect launch price (guide) |
|---|---|---|
| Standard clean, 2–3 bed / ~1,500 sq ft | $150–$200 [S5][S6]; Miami 3-bed standard $180–$250 [S7] | from $159 |
| Deep clean | $275–$420 for a 3/2 [S8]; $420–$650 for larger homes [S5] | from $289 |
| Move-in / move-out | ~$43/hr in Miami, about the same as a deep clean [S9] | from $299 |
| STR turnover (1–2 bed condo) | Typical host cleaning fee ~$100–$150; Turno example bid $150 [S12] | from $95 + $15 per extra bedroom |
| Post-construction / investor | Quote-based | Quote; 15% deposit |
| Hourly rates (reference) | Independent cleaners $21–$30/hr on national platforms; Miami marketplace pros ~$46/hr [S6]; solo cleaners $40–$60/hr [S7] | Pro earns ~$45–$55/hr net of fees |
| Add-ons | Inside oven/fridge, windows, laundry, linen swap | $25–$45 each |

Pricing rules: price by **beds/baths/sq ft plus condition**, not by the hour, so customers know the cost up front. Offer **10–15% off recurring plans** (an industry norm [S7]). Add a **same-day fee** (+$25) and a **holiday or peak-season fee** in snowbird season (Nov–Apr).

## 3. Revenue streams

1. **Customer booking (service) fee: 7%** of the job, minimum $5 [A]. Shown openly at checkout.
2. **Pro commission: 13%** of the job [A]. Drops to 10% for top-rated pros with 50+ jobs, as a supply-retention tool.
3. **Memberships and subscriptions** [A]:
   - **CleanConnect Plus (homeowners), $12/mo:** booking fee drops from 7% to 3%, priority booking, re-clean guarantee within 24 h. This plan is meant to **retain** customers and cut leakage, not to make money on its own (see the math below).
   - **Host / PM plan, $10 per property per month:** iCal sync with Airbnb and Vrbo, automatic turnover scheduling, photo checklists, a backup-cleaner guarantee, and monthly invoicing by ACH. Benchmark: Turno charges $10 per property per month for its paid tier [S10].
   - **Pro Boost, $29/mo:** featured placement, instant payouts at no fee, and a lower commission for the first 3 months.
4. **Add-ons and pass-through margin:** supplies, linen service (later) and same-day fees.
5. **Later:** B2B contracts with property-management firms (net-30 invoicing), and referral fees from partners (insurance, restoration, handyman).

**Why not pay-per-lead (the Thumbtack model)?** Pros strongly dislike paying for leads that may never book (pros report $8–$100+ per lead [S13][S14]). A **"no lead fees, you only pay when you get paid"** promise is a strong way to recruit supply.

### Membership math (biweekly homeowner, $175 job, 2.17 jobs/mo)
- Without Plus: booking fee 7% × $175 × 2.17 = **$26.58/mo** to CleanConnect.
- With Plus: 3% × $175 × 2.17 + $12 = $11.39 + $12 = **$23.39/mo**. The customer saves $3.19/mo plus perks. CleanConnect gives up ~$3/mo in exchange for much stickier, on-platform revenue.

## 4. Unit economics per booking [A, using S6, S11]

Base case: a blended average booking value (AOV) of **$175**.

| Line | $ per booking | Notes |
|---|---|---|
| Customer pays | 187.25 | $175 + 7% booking fee |
| Booking fee (7%) | **12.25** | revenue |
| Pro commission (13%) | **22.75** | revenue |
| **Net revenue (20% take rate)** | **35.00** | |
| Card processing | (5.73) | 2.9% + 30¢ on $187.25 [S11] |
| Connect payout and account fees | (0.50) | budget figure [A] |
| Damage/claims reserve and insurance | (1.75) | 1% of GMV [A] |
| Support | (2.00) | [A] |
| Satisfaction guarantee / re-cleans | (1.00) | [A] |
| **Contribution margin** | **≈ 24.00** | **~13.7% of GMV, ~69% of net revenue** |
| Pro take-home | 152.25 | 87% of $175. For a ~3 h job that is ~$50/hr, competitive with Miami marketplace rates [S6] |

**STR turnover ($130 AOV):** net revenue $26.00, variable costs ~$9.13, **contribution ≈ $16.87**.
**One-off deep clean ($380 AOV):** net revenue $76.00, variable costs ~$21.40, **contribution ≈ $55**.

## 5. Customer lifetime value (LTV) vs. customer acquisition cost (CAC)

Benchmarks: a residential cleaning business typically aims for a **CAC of $20–$30**, a common target is an **LTV:CAC ratio of 3:1**, and customers that come from referrals or organic channels have a much higher LTV than customers from pay-per-lead marketplaces [S16][S17]. A marketplace CAC is higher than a single company's CAC, because the marketplace must also win supply.

| Segment | Usage assumption [A] | Contribution LTV | Target CAC [A] | LTV:CAC |
|---|---|---|---|---|
| STR host, 2 properties | 10 turnovers/mo × $16.87 + $20 plan ≈ $189/mo; 18-month life | **≈ $3,400** | $250 (outbound sales, host meetups, co-host partners) | **~14x** |
| Recurring homeowner (biweekly) | 2.17 jobs/mo × $24; 10-month average life | **≈ $520** | $90 (paid social, Google LSA, referrals) | **~5.8x** |
| Blended homeowner (mix of one-off and recurring) | ~6 jobs in 24 months × $24 | **≈ $144** | $60 | **~2.4x** |
| One-off deep clean | 1.3 jobs × $55 | **≈ $72** | $60 | **~1.2x** |

**Implications:**
1. **Lead with hosts and property managers.** They have very high LTV, recurring demand they cannot skip, and B2B billing.
2. Acquire one-off deep-clean customers **only through cheap channels**: realtor and property-manager referrals, SEO pages ("move-out cleaning Fort Lauderdale"), and the referral program.
3. **Convert one-off customers to recurring plans** at checkout and again after a 5-star review.
4. A **referral program** (give $25, get $25) is the most efficient channel to scale.

## 6. Three-year projection [A]

Key drivers: Miami-Dade launch in month 3 of year 1, Broward in year 2, Palm Beach in year 3. AOV is $175, then $180, then $185 (inflation plus more deep cleans in the mix). Take rate stays at 20%. Variable costs are ~6.3% of GMV, plus 3.5% of subscription revenue.

| ($ thousands) | Year 1 | Year 2 | Year 3 |
|---|---|---|---|
| Completed bookings | 6,000 | 30,000 | 80,000 |
| Average booking value | $175 | $180 | $185 |
| **GMV** | **1,050** | **5,400** | **14,800** |
| Take revenue (20%) | 210 | 1,080 | 2,960 |
| Subscriptions (Plus / Host / Boost)¹ | 39 | 229 | 603 |
| **Net revenue** | **249** | **1,309** | **3,563** |
| Variable costs | (67) | (348) | (953) |
| **Gross profit** | **182** | **961** | **2,610** |
| Marketing: customers + pros (incl. background checks) | (100) | (312) | (530) |
| Team (salaries + payroll tax) | (200) | (600) | (1,200) |
| Tech and tools (Supabase, Netlify, Claude API, SMS, Checkr) | (15) | (40) | (80) |
| Insurance, legal, accounting | (40) | (80) | (140) |
| G&A | (20) | (50) | (90) |
| **Operating expenses** | **(375)** | **(1,082)** | **(2,040)** |
| **EBITDA** | **(193)** | **(121)** | **+570** |
| Cumulative EBITDA | (193) | (314) | +256 |

¹ Average active subscribers: Plus 100 / 600 / 1,500 members; Host plan 150 / 900 / 2,500 properties; Boost 20 / 100 / 250 pros.

**Sanity check:** 80,000 bookings in year 3 is ~6,700 a month. That is only a low-single-digit share of the region's STR turnovers alone, before any homeowner demand.

**Sensitivity:**
- If the take rate falls to 15% (pressure from competitors), year-3 EBITDA drops by ~$740k, to about –$170k.
- If bookings grow only half as fast, break-even moves into year 4.
- Leakage of hosts off the platform is the biggest swing factor (see Risks).

## 7. Sample investment ask [A, benchmarks S18, S19]

- **Raise: $750,000 pre-seed** on a **post-money SAFE with a $6.0M valuation cap** (≈12.5% dilution).
  - Benchmarks: 2026 pre-seed rounds typically raise ~$750k–$1.5M at a $4–6M post-money [S19]; 93% of pre-seed rounds are SAFEs [S18]; median SAFE caps keep rising [S18].
- **Runway:** ~24 months. That covers the modeled cumulative burn of ~$314k, plus working capital, payout float and a buffer for slower growth.
- **Use of funds:** 40% customer and pro acquisition, 35% team (ops lead, bilingual support, a growth hire), 10% product and tech, 10% insurance and legal (contractor agreements, background-check compliance, terms of service), 5% reserve.
- **Milestones for a seed round:** $400k+ monthly GMV run-rate, 500+ host properties on the Host plan, 60%+ of GMV from repeat customers, a contribution margin of 13%+, and a second county live.

## 8. Competitors

| Competitor | Model | Pricing / take | Where CleanConnect can win |
|---|---|---|---|
| **Turno** | STR turnover scheduling + cleaner marketplace | Free for hosts who use only marketplace cleaners; $10 per property per month otherwise [S10]; marketplace payment fee **8% card / 5% ACH**, $1.50 minimum [S12]. **Airbnb is piloting sending hosts to a cleaner marketplace from its listing editor** [S12] | Local density and vetting, bilingual support, a backup-cleaner guarantee, and service across all segments (not only STR) |
| **Handy (now Angi)** | National on-demand cleaning, being folded into Angi quotes | Handy now routes to Angi pros [S20]. **The FTC is refunding $2.7M to ~63,000 Handy workers over misleading earnings claims** [S21] | Clear, published pro pay; local trust |
| **Thumbtack** | Lead marketplace | Pros pay per lead (varies; often $8–$100+) [S13][S14] | No lead fees: pros pay only when they get paid |
| **Homeaglow** | Membership cleaning | $19 first month, then **$59/mo** membership; first clean free [S22]; many complaints about the terms [S23] | Plain pricing with no forced membership |
| Care.com, Angi, Google Local Services, Facebook groups, local maid companies | Directories, ads, word of mouth | — | Instant booking, verified reviews, insurance-backed guarantee |

## 9. Key risks and mitigations

| Risk | Why it matters | Mitigation |
|---|---|---|
| **Disintermediation (leakage)** | After a good first clean, hosts and pros may deal directly and skip the fee | Value only the platform gives: guarantee, insurance, backup cleaner, calendar automation, invoicing and 1099s, payout speed. Lower the commission for loyal pros. Contact details hidden until a booking is made |
| **Worker classification** | Treating independent cleaners as employees can create tax and labor liability | Contractor model with pro-set availability, no exclusivity, and documented agreements. Get Florida employment-law counsel. Keep pay claims accurate (see the FTC–Handy case [S21]) |
| **Trust and safety, damage, theft** | One incident can hurt the brand | Background checks (FCRA-compliant, e.g. Checkr), ID check, general-liability coverage, a claims reserve, check-in/out photos |
| **Seasonality and hurricanes** | Snowbird peak Nov–Apr; hurricane season Jun–Nov disrupts jobs | Off-season promotions, hurricane prep and post-storm cleanup packages, flexible rescheduling |
| **STR regulation** | Local STR rules (e.g., in Miami Beach) can shrink host supply | Spread demand across homeowners and property managers; watch city ordinances |
| **Competition from Turno + Airbnb** | Airbnb is sending hosts into a cleaner marketplace [S12] | Win on local density, response time and bilingual support. Integrate with hosts' calendars |
| **Sales tax** | Florida taxes **nonresidential cleaning services** (Fla. Stat. §212.05(1)(i)) [S24] | Get a tax advisor's opinion on commercial and STR jobs; collect tax where it applies |
| **Payments and chargebacks** | Disputes after a clean | Photo evidence, clear cancellation policy, Stripe Radar |
| **Free-tier infrastructure** | Supabase Free pauses a project after 1 week of inactivity and caps the database at 500 MB [S25] | A daily keep-alive job, lean tables, and an upgrade to Pro ($25/mo) before launch with paying customers |

## Sources

- [S1] AirDNA — Miami STR supply, Nov 2026: https://www.airdna.co/vacation-rental-data/app/us/florida/miami/overview
- [S2] AirDNA — Miami Beach: https://www.airdna.co/vacation-rental-data/app/us/florida/miami-beach/overview
- [S3] AirDNA — Fort Lauderdale: https://www.airdna.co/vacation-rental-data/app/us/florida/fort-lauderdale/overview
- [S4] AirDNA — West Palm Beach: https://www.airdna.co/vacation-rental-data/app/us/florida/west-palm-beach/overview
- [S5] The Prime Cleaner — Miami house cleaning cost 2026: https://www.theprimecleaner.com/blog/how-much-does-house-cleaning-cost-in-miami-in-2026
- [S6] Clean My Mess Miami — 2026 guide: https://cleanmymess.miami/blog/house-cleaning-cost-miami/
- [S7] LeadDuo — 2026 pricing guide incl. Miami: https://www.leadduo.io/en/blog/house-cleaning-pricing-guide-2026
- [S8] Limpieza Tropical — deep cleaning cost (Miami): https://www.limpiezatropical.com/blog/deep-cleaning-cost
- [S9] Ezi Services — Dallas and Miami pricing: https://ezi.services/blog/house-cleaning-cost-dallas-miami-pricing-guide-2026/
- [S10] Turno pricing: https://turno.com/pricing/
- [S11] Stripe Connect pricing: https://stripe.com/connect/pricing
- [S12] Haven — Airbnb/Turno cleaner pilot and Turno payment fees: https://www.bookwithhaven.com/blog/airbnb-turno-find-a-cleaner
- [S13] Samanova — Is Thumbtack worth it (2026): https://samanova.io/is-thumbtack-worth-it/
- [S14] Thumbtack community — lead prices: https://community.thumbtack.com/discussion/1039/expensive-leads-for-cheap-jobs
- [S15] U.S. Census QuickFacts — Miami-Dade County: https://www.census.gov/quickfacts/miamidadecountyflorida
- [S16] HomePro Badge — home-service CAC benchmarks: https://www.homeprobadge.com/blog/customer-acquisition-costs
- [S17] ZyraTalk — calculating CAC for home services: https://www.zyratalk.com/blog/calculating-cac-for-a-home-service-business/
- [S18] Carta — SAFE valuation caps Q2 2026: https://carta.com/data/safe-valuation-caps-q2-2026/ and https://carta.com/learn/startups/fundraising/convertible-securities/pre-money-vs-post-money-safes/
- [S19] Flowjam — 2026 seed/pre-seed valuation benchmarks (Carta data): https://www.flowjam.com/blog/seed-round-valuation-2025-complete-founders-guide
- [S20] Handy: https://www.handy.com/
- [S21] FTC refunds to Handy workers (ABC10): https://www.abc10.com/article/news/nation-world/ftc-refunds-gig-workers-handy-angi-services/507-1ef2be74-35d1-472c-99bc-453a866888f9
- [S22] Homeaglow pricing: https://www.homeaglow.com/pricing
- [S23] Reddit r/CleaningTips — Homeaglow complaints: https://www.reddit.com/r/CleaningTips/comments/1il4eb4/homeaglow_inc_is_scam/
- [S24] Fla. Stat. §212.05: https://law.justia.com/codes/florida/title-xiv/chapter-212/section-212-05/
- [S25] Supabase pricing: https://supabase.com/pricing
