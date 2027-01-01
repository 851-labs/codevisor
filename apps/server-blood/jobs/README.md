# Execution job lifecycle

| From                     | Event                                   | To                                                                |
| ------------------------ | --------------------------------------- | ----------------------------------------------------------------- |
| New execution            | Start                                   | Foreground, using the requested timeout                           |
| Foreground               | Timeout with capacity                   | Background, using the original start plus 30 minutes              |
| Foreground               | Timeout at capacity or caller withdraws | Stopping with TooMany or Withdrawn, returning inline              |
| Background               | Deadline reached                        | Stopping with Expired, awaiting notification                      |
| Foreground or Background | Cancel job or chat                      | Stopping with Cancelled, suppressing a background notification    |
| Stopping                 | Another stop                            | Keep the first cause. Cancellation also collects a background job |
| Foreground or Background | Execution settles                       | Finished with a value, undefined or a failure                     |
| Stopping                 | Execution settles                       | Finished with the first stop cause, discarding any late value     |
| Finished inline          | Return outcome                          | Remove immediately                                                |
| Finished in background   | Get, completed wait or cancel           | Collected, retaining the original result                          |
| Finished in background   | More than an hour since completion      | Remove on pruning                                                 |

A stopping job still reports running. Only explicit cancellation reports cancelled.
Other stops report failed. Listing jobs and timing out a wait leave notifications pending.
