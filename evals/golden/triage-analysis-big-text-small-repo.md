# Triage Analysis: Slack notification channel

## Files Affected
files_affected: 3
- `src/notify/channels/slack.js` — new channel, same shape as the others
- `src/notify/index.js` — register `slack` in the `channels` map
- `test/notify.test.js` — extend the channel check

## Precedent
has_precedent: yes
- `src/notify/channels/push.js` — a channel exporting `{ send(user, msg) }`, registered in `src/notify/index.js`; email and sms follow the same pattern
