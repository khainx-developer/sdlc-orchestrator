# Lessons: Import orders from a file

## Proposed Decisions
- **L1.** Write orders only through `OrderService.save`; never insert into the `orders` table from an import, job or controller.
  - Why: the import wrote to the table itself and skipped the validation of the total.
  - Evidence: sent back from review; the correct way is `src/import.js:2`, which calls `src/order-service.js:2`.

## Not proposed
- Rename the button to Import — a detail of this task.
