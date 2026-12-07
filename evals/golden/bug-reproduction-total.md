# Bug Analysis: discount ignored in the invoice total

## Observed vs Expected
- Observed: an item priced 100 with a 10% discount contributes 100 to the invoice total
- Expected: 90

## Cause
- `src/orders/line.js:1` — `lineTotal` multiplies price by qty and never applies `discount`; `orderTotal` in `src/orders/total.js` does apply it, so the two disagree (read)

## Reproduction Test
- File: `test/line.test.js`
- Test: `lineTotal applies the discount`
- Input: `lineTotal({ price: 100, qty: 1, discount: 0.1 })`
- Expected: 90
- Fails today because: `lineTotal` returns 100, since it ignores `discount`

## Fix Scope
- `src/orders/line.js` — apply `(1 - (it.discount ?? 0))` in `lineTotal`

## Same Fault Elsewhere
- `src/orders/invoice.js:2` — `invoiceTotal` sums `lineTotal`, so it is fixed by the same change
