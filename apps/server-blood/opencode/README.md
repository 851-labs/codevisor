# opencode

## OpenCode turn lifecycle

| State                                  | Input                                                        | Next state and effect                                                                                      |
| -------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Idle                                   | New prompt                                                   | Submitted with its ID, an empty steering queue and a completion channel                                    |
| Submitted                              | Input delivered or command dispatched                        | Running. Only now accept execution events                                                                  |
| Submitted                              | Cancel                                                       | CancellingSubmission. Try interrupt, then remove the input if it is still pending and the interrupt failed |
| Running                                | Success with unread steers                                   | Waking. Resubmit the pending messages in order                                                             |
| Waking                                 | Pending steer delivered                                      | Running. The provider has resumed execution                                                                |
| Waking                                 | Last pending steer rejected                                  | Idle with success                                                                                          |
| Submitted, Running or Waking           | Steer submitted or withdrawn                                 | Add or remove its ID and body together. Remain in the current phase unless the last wake failed            |
| Running                                | Cancel                                                       | Interrupting. Withdraw pending steers and interrupt execution                                              |
| Waking                                 | Cancel                                                       | CancellingWake. Withdraw pending steers and finish locally while the provider is idle                      |
| CancellingSubmission or CancellingWake | Delivery arrives                                             | Interrupting. Keep cancellation in effect                                                                  |
| Any cancelling phase                   | Steer or repeated cancellation                               | Refuse steering. Keep the cancellation phase                                                               |
| Running or Waking                      | Terminal event without work to wake, interruption or failure | Idle. Resolve the matching channel and discard its queue                                                   |
| Any cancelling phase                   | Completion or local interruption                             | Idle. Preserve the existing precedence of provider errors over cancellation                                |
| Any live phase                         | Submission failure, stream loss or close                     | Idle with a broken completion channel. Session availability governs subsequent submissions                 |

| Steering receipt | Event                                               | Next state and result                                                                 |
| ---------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| None             | Accept a steer for a live input                     | Posting with the originating input ID                                                 |
| Posting          | Delivery for that input while the POST is in flight | Delivered                                                                             |
| Posting          | POST returns                                        | Remove the receipt. Accept only if the POST succeeded and the same turn can still run |
| Delivered        | Turn ends before POST returns                       | Delivered                                                                             |
| Delivered        | POST returns                                        | Remove the receipt and report acceptance                                              |

A terminal event carries the input ID observed when it arrived. Ignore it if that turn has since been replaced. Each turn owns its pending messages, including their bodies.

## OpenCode stream lifetime

| State           | Stream ends                                                   | Session closes                                                | New prompt                   |
| --------------- | ------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------- |
| Open            | Lost with the diagnostic. Cancel questions and break the turn | Closed. Release the session once                              | Apply the normal turn checks |
| Lost            | Retain the latest diagnostic                                  | ClosedAfterLoss with the diagnostic. Release the session once | Report the failure           |
| Closed          | Ignore                                                        | Ignore                                                        | Report closure               |
| ClosedAfterLoss | Ignore                                                        | Ignore                                                        | Report the failure           |

Only Lost and ClosedAfterLoss count as an unexpected exit.

## OpenCode child routing

| State      | Creation or first matching child event | Explicit resume input        | Result with session ID       |
| ---------- | -------------------------------------- | ---------------------------- | ---------------------------- |
| Unassigned | Created with the child ID              | Resumed with the supplied ID | Created with the reported ID |
| Created    | Route by existing child mapping        | Resumed with the supplied ID | Created with the reported ID |
| Resumed    | Route by existing child mapping        | Resumed with the supplied ID | Resumed with the reported ID |

An agent tool starts Unassigned. Ordinary input can supply a description in any state. Adoption prefers a title match among unassigned calls from the parent and otherwise takes the first. Status updates keep the link. Only Resumed emits continues. Replacing a link removes its old route only if the call still owns it.
