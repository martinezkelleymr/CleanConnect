# Investor pitch notes (pre-seed and seed, marketplace)

Sources:
- Y Combinator, How to build your seed round pitch deck (Aaron Harris): https://www.ycombinator.com/library/2u-how-to-build-your-seed-round-pitch-deck
- Y Combinator, How to design a better pitch deck: https://www.ycombinator.com/library/4T-how-to-design-a-better-pitch-deck
- a16z, 13 metrics for marketplace companies (link as cited in `knowledge/product-strategist/docs/metrics-and-requirements.md`): https://a16z.com/13-metrics-for-marketplace-companies/
- Carta SAFE caps and pre-seed benchmarks, as used in `docs/01-business-model.md` section 7 (S18, S19): https://carta.com/data/safe-valuation-caps-q2-2026/ and https://www.flowjam.com/blog/seed-round-valuation-2025-complete-founders-guide
- Our facts: `docs/01-business-model.md` (market S1 to S4, economics, projection, ask) and `.claude/skills/marketplace-business/SKILL.md`.
- Securities limits: see `marketing-compliance-notes.md` section 7.

## 1. The deck (YC seed template, in order)
1. **Title:** company name and a one-line description of what we do.
2. **Problem:** clear, with real people or businesses affected. (For us: STR hosts cannot find a reliable, same-day cleaner; pros pay for leads that may not book.)
3. **Solution:** what we do in as few words as possible, with the concrete benefit.
4. **Traction (if you have it):** clear, meaningful numbers, with context. Pre-launch: say so and show what is real (build status, pilot conversations, pros signed, waitlist) as **[F]** figures only.
5. **Insight / why us:** what makes it work, what you understand that others do not.
6. **Business model:** the 7% booking fee plus 13% commission, memberships, unit economics. Use Marco's numbers.
7. **Market:** how big, and how we get there (we start with STR hosts in Miami-Dade, sourced from AirDNA in doc 01 section 1).
8. **Team:** why these founders fit this problem. Investors back people at seed.
9. **The ask:** how much, what it buys, where we are in a year (doc 01 section 7 shows a sample ask, an **[A]** assumption).

YC's advice: clarity and concision, narrative over detail, usually one slide per idea (never more than about three per topic at seed). Design simply (second YC link).

## 2. The story in 60 seconds (shape)
Who hurts (a host with a guest arriving at 4 pm and no cleaner) -> why today's options fail (leads, ratings of unknown value, no backup) -> what CleanConnect does (vetted local pros, photo checklist, backup cleaner, no lead fees) -> why we win in South Florida (density, bilingual, hosts first) -> the model (20% take rate [A], ~$24 contribution on a $175 booking [A]) -> where we are (honest status) -> the ask.

## 3. Traction investors ask about, and what to say when you have none yet
Marketplace investors look at both sides and at repeat behavior (a16z list): GMV, take rate, **liquidity** (how many requests get matched, and how fast), repeat rate and cohort retention, contribution margin, CAC by channel, LTV:CAC, supply utilization, ratings, disputes and refunds.
- **Pre-launch (no revenue):** show the proof of demand and supply that is real: number of host and property-manager conversations, pros who applied or were vetted, pilot jobs, a waitlist, letters of intent. Say "n = ..." and how it was collected. Never round up. If a number is 0, say 0 and what you will do about it.
- **First pilots:** repeat rate (hosts who rebook), fill rate (requests accepted in 30 minutes), time to match, average booking value, contribution per booking.
- **Seed targets** from doc 01 section 7 are **[A] milestones to aim at** (monthly GMV run-rate, host properties on the Host plan, repeat share of GMV, contribution margin, second county live), not results. State them as "our plan for the next 18 to 24 months".
- Do not quote benchmark ranges from memory. If asked, say which source (Carta data in doc 01) or say "we will bring you the source".

## 4. Unit economics in plain words (for a non-finance listener)
- GMV = the total value of cleanings booked through the platform.
- Take rate = the share of GMV that CleanConnect keeps (7% from the customer + 13% from the pro = 20% [A]).
- On a $175 job [A]: the customer pays $187.25, CleanConnect keeps $35.00, the pro keeps $152.25, and after card fees, support, claims and re-cleans about $24 is left [A, doc 01 section 4].
- Contribution margin = what is left after the costs that grow with each booking, before salaries and rent.
- LTV:CAC = what a customer is worth over their life vs. what it cost to win them. Doc 01 section 5 shows modeled ratios by segment [A]: hosts highest, one-off deep cleans lowest. These are **modeled, not measured**; say so.
- SAFE, post-money valuation cap, runway: a SAFE is a simple agreement to get shares in a future round; the post-money cap is the maximum valuation used to convert it; runway is how many months the money lasts at the planned spending. The sample ask is $750,000 on a $6.0M post-money cap, about 24 months of runway [A, doc 01 section 7].

## 5. Hard questions: how to answer
Pattern: **acknowledge -> evidence we have -> mitigation -> what we will measure.** Never bluff; "we do not know yet, here is how we will find out" is a good answer.

| Question | Honest answer shape | Our facts |
|---|---|---|
| Won't hosts and pros go around you after the first job (leakage)? | Real risk. We give value only the platform has: guarantee, insurance, backup cleaner, calendar sync, invoices, payout speed; lower commission for loyal pros; contact details after booking only. Measure repeat bookings on-platform. | doc 01 risk table |
| Turno plus Airbnb will crush you | They are strong in STR scheduling. We win on local density, response time, bilingual support, and serving all segments. Measure fill rate and time to match. | doc 01 section 8 [S10, S12] |
| Is this a legal problem (worker classification)? | Contractor model with pro-set availability, documented agreements, counsel engaged on Florida law; accurate pay claims (FTC-Handy lesson). | doc 01 risk table [S21] |
| Why will customers pay a 7% fee? | Shown openly; Plus lowers it; customers get a vetted pro, a guarantee, and one place to book. Test it in the pilot and report the conversion. | doc 01 section 3 |
| What if STR rules shrink supply? | Spread across homeowners and property managers; watch local ordinances. | doc 01 risk table |
| How big can this get? | Start from sourced listings (AirDNA), state that the sum is an upper bound, and show the bottom-up plan [A]. | doc 01 sections 1 and 6 |
| What are your numbers today? | The real ones, even if zero, then the plan. | [F] only |
| What will you do with the money? | The use-of-funds split and the milestones, labeled as plan. | doc 01 section 7 [A] |
| Why you? | Specific founder-problem fit, no invented credentials. | the lead provides |
| What if Supabase or Netlify Free limits hit? | Known and listed: keep-alive, lean tables, upgrade before launch with paying customers. | doc 01 risk table [S25] |

## 6. Rules for the pitch
- Every number tagged [S#], [A] or [F]; no invented investors, advisors, logos, partners, press or customers.
- One-to-one outreach to people we have a relationship with or a warm intro to; no public round terms (compliance note section 7).
- The deck says "pre-launch" if it is pre-launch.
