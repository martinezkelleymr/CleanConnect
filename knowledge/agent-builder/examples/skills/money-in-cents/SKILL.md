---
name: money-in-cents
description: "Handle CleanConnect money safely: integer cents everywhere, basis-point percentages with half-up rounding, USD formatting in EN and ES. Use when writing or reviewing any code that stores, computes or displays prices, fees or payouts."
---

# Money in cents

## Rules
- Store and compute money as **integer cents** (`17500`, never `175.00`). Postgres: `integer`/`bigint` with `check (x >= 0)`; JSON: integers.
- Percentages are **basis points** (7% = 700 bps). Compute `Math.floor((cents * bps + 5000) / 10000)` for half-up rounding without floats.
- Each line item is rounded once; totals are sums of rounded lines, so `total = payout + platform fee` always holds.
- Display with `new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)` in **both** languages (`$1,234.56`).

## Example
```js
const fee = Math.floor((17500 * 700 + 5000) / 10000); // 1225 → "$12.25"
```

## Check before you finish
- No `parseFloat`, `toFixed` or `* 0.07` in money code.
- Tests include an odd-cent case (e.g. 13050 × 7% = 913.5 → 914) and a conservation check.

Reference implementation: `knowledge/payments-engineer/examples/01-fees.mjs`.
