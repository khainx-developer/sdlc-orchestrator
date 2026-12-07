# Triage Analysis: Raise the name limit

## Files Affected
files_affected: 11
- `src/config/limits.js` — the constant `MAX_NAME_LENGTH` changes from 30 to 50
- `src/api/users.js` — validates against the limit
- `src/api/teams.js` — same validation
- `src/api/projects.js` — same validation
- `src/api/orgs.js` — same validation
- `src/web/forms/user-form.js` — hard-coded `maxlength: 30` duplicate
- `src/web/forms/team-form.js` — hard-coded `maxlength: 30` duplicate
- `src/web/forms/project-form.js` — hard-coded `maxlength: 30` duplicate
- `src/web/forms/org-form.js` — hard-coded `maxlength: 30` duplicate
- `db/schema.sql` — four `VARCHAR(30)` name columns need a migration
- `test/limits.test.js` — asserts the old value

## Precedent
has_precedent: no
- none found: no earlier change to a name limit or a column width exists in this repo

## Notes
- The limit lives in four places (constant, API checks, form attributes, database columns), so it is not a one-line change.
