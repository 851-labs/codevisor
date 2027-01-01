## Workspace copy passes

| From                 | Input                      | To and effect                                                                              |
| -------------------- | -------------------------- | ------------------------------------------------------------------------------------------ |
| Unclaimed            | Restore or start           | Idle(0), initially due. Release the claim if saving fails                                  |
| Idle or Requested    | Wait                       | Requested, all waiters target the same next pass                                           |
| Idle or Requested    | Due or requested           | Running(next number)                                                                       |
| Running or Queued    | Wait                       | Queued, coalesce requests for the following pass                                           |
| Running              | Finish                     | Idle, retry after five seconds on failure or check after one second otherwise              |
| Queued               | Finish                     | Requested, run the next pass immediately                                                   |
| Idle or Requested    | Stop                       | Stopped, release waiters                                                                   |
| Running or Queued    | Stop                       | Finishing, release waiters and discard queued work. Finish becomes Stopped                 |
| Finishing or Stopped | Further requests           | No new work. Remove the matching mirror in its lane                                        |
| Any                  | Mirror replaced or removed | Old workers cannot mutate it. Waiters for the removed mirror get the missing-copy response |

## Synchronization result

| From                                  | Input                          | To and effect                                                                                                |
| ------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| New or restored                       | Initial                        | Show syncing without a path                                                                                  |
| Initial or Failed                     | Prepare destination            | Record path, forget baseline tree and retain any previous report. Keep a previous failure visible until push |
| Synced                                | Identical tree and source head | Stay Synced, retain report                                                                                   |
| Initial preparation or changed Synced | Push                           | Syncing, keep available history                                                                              |
| Failed                                | Push after preparation         | Retrying, show syncing with previous error                                                                   |
| Any attempt                           | Applied and counted            | Synced with commit, path, tree, source head and timestamped report                                           |
| Any attempt                           | Error                          | Failed with diagnostic and retained history. Prepare again next time                                         |

Every snapshot refreshes the skipped list. A pass in progress or missing tree reports pending changes. Otherwise compare the current tree with the last applied one. Only the mirror record and removal queue persist in JSON.
