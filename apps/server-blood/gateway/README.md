## Execution publication

| From                | Event                                      | To and effect                                                               |
| ------------------- | ------------------------------------------ | --------------------------------------------------------------------------- |
| New                 | Start or first change                      | Running. Publish immediately and set the next deadline                      |
| Running or Pending  | Explicit start                             | Running. Publish immediately and reset the deadline. The caller starts once |
| Running or Pending  | Change before deadline                     | Pending. Keep the original deadline                                         |
| Running or Pending  | Change at or after deadline                | Running. Publish latest data and set a new deadline                         |
| Pending             | Tick at or after deadline                  | Running. Publish once and set a new deadline                                |
| Any                 | Early tick or tick without pending changes | No change                                                                   |
| Any unfinished      | Detach or succeed                          | Completed. Publish once without waiting                                     |
| Any unfinished      | Fail                                       | Failed with the summarized error. Publish once without waiting              |
| Completed or Failed | Further changes, ticks or finishes         | Ignore                                                                      |

Only Pending requests a wakeup. Calls with a client and managed calls use the same timing without emitting annotations.
