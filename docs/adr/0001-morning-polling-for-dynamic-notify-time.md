---
status: accepted
---

# Use 15-Minute Morning-Window Polling for Dynamic Daily Summary Timing

Notion does not push webhooks to Google Apps Script when work items are created or edited, so a chained one-time trigger scheduled the previous day misses same-morning schedule additions and edits. We therefore replace the chained one-time `checkAndSendNotification` trigger with a 15-minute time-driven trigger that only queries Notion when today's **Daily Summary** has not yet been sent and the current time (Asia/Bangkok) is inside the morning send window (`Earliest Notify Time` through `Default Notify Time` + 60-minute grace period).

## Considered Options

- **Pre-dawn single check (02:00–03:00) + one-time `at(runAt)` trigger**: Minimizes Notion API calls (1/day), but misses any task added or rescheduled after 03:00 on the same morning and keeps the fragility of a chained one-time trigger.
- **15-minute polling gated to the unsent morning window (chosen)**: Catches same-morning Notion changes automatically, fires immediately if a late addition pushes **Effective Notify Time** into the past, simplifies retry handling, and is self-healing without chained trigger recreation.

## Consequences

- Outside the morning window or after `LAST_CHECKED_DATE === today`, each trigger tick exits immediately with zero Notion API calls.
- Inside an unsent morning window (e.g. 04:00–08:00), Apps Script makes up to ~16 Notion queries per morning until the summary sends or skips.
- Exact send timing has up to ~15 minutes of polling granularity (comparable to Google Apps Script's documented ±15-minute jitter on one-time `at()` triggers).
