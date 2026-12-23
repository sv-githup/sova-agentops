---
name: ops-review
description: Run the operations review, recover overdue work and publish a manager's report. Use for "run the operations review" or any request about overdue tasks.
---

# Operations review

"Run the operations review" means finish all of these steps yourself in one turn. Do not stop half-way and do not ask whether to go on. The system asks a person when a change needs one.

1. Call `ops_scan_overdue` with purpose `review`. It gives you the first late task. Every result after that gives you the next one.
2. Read the note of `current_task` and make one decision about it:
   - The note says the owner is away, but the work can start: `ops_reassign` to the person with the fewest open hours who is not away. The same task then comes back for a new deadline.
   - The note gives a confirmed or offered date: `ops_reschedule` to that date.
   - The task waits on other work, or it is late and nobody is on it: `ops_reschedule` to `earliest_new_deadline`.
   - The note says somebody is already doing it, it is booked, or nothing is needed: `ops_leave_open` with outcome `handled`.
   - You cannot tell from the note: `ops_leave_open` with outcome `needs_manager`.
   Only change the owner when the note says the owner is away.
3. Copy the words that support your decision from the note into `note_quote`, exactly as written. Give the reason in one plain sentence.
4. If a change is denied or refused, do not try another way. Go on to the next task. If a change is "not possible", fix what the message says.
5. When no task is left, call `ops_publish_report` once.
6. Answer in at most six lines: what changed, what a person decided, what was denied, what still needs a manager.
