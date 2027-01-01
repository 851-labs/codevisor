# Chat attention

The database keeps the existing session_attention columns. The turn state maps to
(turn_active, pending_finish, settle_due_at) as follows.

| State             | Stored         | Event                             | Next                                                                            |
| ----------------- | -------------- | --------------------------------- | ------------------------------------------------------------------------------- |
| Idle              | 0, 0, null     | Start                             | Active                                                                          |
| Active            | 1, 0, null     | Start again or pause for update   | Active or Idle respectively                                                     |
| Continuing        | 1, 1, null     | Start again or pause for update   | Continuing or Held respectively                                                 |
| Held              | 0, 1, null     | No hold or queue remains          | Scheduled for 12 seconds later                                                  |
| Scheduled         | 0, 1, deadline | Active goal                       | Held                                                                            |
| Scheduled         | 0, 1, deadline | Queue empty, no hold              | Return the deadline until due, then finish                                      |
| Held or Scheduled |                | Start                             | Continuing, clearing the deadline                                               |
| Held or Scheduled |                | Queue remains without a hold      | Keep state without scheduling a wakeup                                          |
| Any               |                | Turn fails                        | Mark error unread and finish                                                    |
| Any               |                | Eligible Codex plan ends          | Idle with approval pending                                                      |
| Any               |                | Other normal end                  | Held for active goal, Scheduled at event time for queued work, otherwise finish |
| Any               |                | Bot turn ends                     | Idle without advancing revision                                                 |
| Any               |                | Bot or notice message in bot chat | Advance revision without changing turn                                          |
| Any               |                | Archive or retire turn            | Idle and reset runtime to idle                                                  |

Finishing means returning to Idle, advancing the attention revision and announcing the recorded end.
An update pause retains an existing pending finish. Settlement returns Unchanged, Due or Finished.
Active and Continuing cannot settle.

| State                          | Event                                         | Next                                                      |
| ------------------------------ | --------------------------------------------- | --------------------------------------------------------- |
| Runtime unreported or reported | Runtime update                                | Reported idle, running or requires action                 |
| Approval clear or pending      | Eligible plan                                 | Pending with current mode                                 |
| Pending                        | Leave plan mode, user message or dismissal    | Clear                                                     |
| Error clear or unread          | Non-paused end                                | Remember error, usage limit or no failure                 |
| Error clear or unread          | Turn starts                                   | Clear failure detail, retain unread only for agent starts |
| Unread                         | User message or read through current revision | Clear while retaining last failure                        |

Runtime reports, approval and error acknowledgement have separate lifetimes.
For example, a follow-up agent turn can run while an earlier error remains unread.

## Chat item placement and lifetime

| From                 | Input                                                   | To and effect                                                                                                   |
| -------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| New                  | Append a message or event                               | Allocate ID and next position, revision 1                                                                       |
| New                  | Import history                                          | Keep ID, position, plan, details and revision. Both paths advance the next position without moving it backwards |
| Created or read      | Generating, with no prior stop data                     | Streaming. A new streaming assistant becomes current                                                            |
| Created or read      | Generating, with previous stop data                     | Resumed, retaining that data under the same streaming status                                                    |
| Created or read      | Finished message or stored complete / failed status     | Complete or Failed, retaining available timestamps and stop data                                                |
| Any                  | Extend matching message                                 | Streaming or Resumed if generating, otherwise Complete. Existing timestamps and stop data stay in place         |
| Any                  | Start turn                                              | Same phase, fill the start time only once                                                                       |
| Any routed assistant | Session error                                           | Failed                                                                                                          |
| Any routed assistant | Normal finish, stale stream cleanup or other completion | Complete                                                                                                        |

A finish keeps an existing Complete timestamp, otherwise records the event time. Missing reason, detail and kind inherit previous values. The incoming retry policy always wins. Turn end clears the current pointer. Stale cleanup clears it only for the matching item.

## Transcript pagination

| Cursor     | Input                                 | Rows read                        |
| ---------- | ------------------------------------- | -------------------------------- |
| Newest     | No bound                              | Descending from the end          |
| Oldest     | Forward database call without a bound | Ascending from the beginning     |
| Before     | Nonnegative whole position            | Descending below the position    |
| After      | after: followed by a position         | Ascending above the position     |
| BeforeItem | before-id: followed by an item ID     | Resolve the ID and read below it |
| AfterItem  | after-id: followed by an item ID      | Resolve the ID and read above it |

Each request selects one cursor. Pages are returned in chronological order. Recaps and reports use the next earlier bound until they reach their stop condition. Search always goes backward from the resolved bound, even for an after cursor. Malformed bounds still return 400 and a missing item still raises the existing lookup error.
