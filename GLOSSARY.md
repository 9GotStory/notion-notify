# Notion Notify

Daily LINE group schedule briefing, Notion work calendar, and staff leave management for an office team.

## Language

### Daily Notification

**Scheduled Task**:
A confirmed work item in the Notion work calendar, spanning either a single calendar day or a multi-day range.
_Avoid_: Event, job, calendar entry

**Timed Task**:
A **Scheduled Task** with an explicit, non-midnight start clock time (24-hour Thailand time) rather than an all-day entry. Only a **Timed Task** whose start date falls on the current day can pull that day's **Effective Notify Time** earlier.
_Avoid_: Early task, timed event

**Daily Summary**:
The single daily LINE group message combining that day's **Scheduled Tasks**, staff birthdays, approved leaves, assignee-leave conflicts, and optional **Advance Notice** or monthly leave totals.
_Avoid_: Daily alert, morning blast, reminder

**Default Notify Time**:
The standard, latest time of day a **Daily Summary** is sent when no early **Timed Task** pulls it forward.
_Avoid_: Fixed time, scheduled time

**Lead Time**:
The buffer duration before the earliest qualifying **Timed Task** used to pull a **Daily Summary** earlier than the **Default Notify Time**.
_Avoid_: Advance notice, offset, reminder window

**Earliest Notify Time**:
The same-day time floor preventing a pulled-forward **Daily Summary** from firing overnight or crossing into the previous calendar day.
_Avoid_: Quiet hours, cutoff

**Effective Notify Time**:
The actual send time resolved for a specific calendar day, bounded between the **Earliest Notify Time** and the **Default Notify Time**.
_Avoid_: Trigger time, run time

**Advance Notice**:
The optional preview section appended to today's **Daily Summary** showing **Scheduled Tasks** and approved leaves for a future day.
_Avoid_: Lead time, early alert

### Schedule Viewer

**Public View**:
The unauthenticated schedule view showing **Scheduled Tasks** (time, title, multi-day range, and location) within a narrower month window, excluding internal staff details.
_Avoid_: Guest mode, general view, public mode

**Staff View**:
The authenticated schedule view for a registered staff member, adding assignees, task details, notes, **Approved Leaves**, staff birthdays, **Assignee-Leave Conflicts**, and a wider month window.
_Avoid_: Full mode, internal view, logged-in mode

**Approved Leave**:
A staff leave entry that has been approved and appears on each covered working day in **Staff View** and the **Daily Summary**.
_Avoid_: Leave request, absence, off-day

**Assignee-Leave Conflict**:
A condition where one or more staff members assigned to a **Scheduled Task** also have an **Approved Leave** on the same calendar day.
_Avoid_: Schedule clash, leave overlap, warning
