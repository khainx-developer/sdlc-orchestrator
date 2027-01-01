# Plan: Expire unpaid orders

## Steps
1. `src/jobs/expire-orders.js` — load orders with `OrderService.unpaid()`, set `status` to `expired` on those older than 30 days and write each with `OrderService.save` — meets the expiry criteria and keeps the validation in one place
2. `test/expire-orders.test.js` — cover both sides of the 30-day limit — proves the criteria

## Files touched
- `src/jobs/expire-orders.js`
- `test/expire-orders.test.js`

## Test Plan
- `expires an old order`: given an unpaid order of 31 days, expect `save` to be called with status `expired` (`test/expire-orders.test.js`)
- `keeps a recent order`: given an unpaid order of 29 days, expect no call to `save` (`test/expire-orders.test.js`)

## Decision Check
- **D1** — follows — step 1 writes through `OrderService.save`, the job never touches the table
- **D2** — not applicable — no schema change
