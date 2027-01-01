# restarts

## Restart drain

| State                             | Input                                                    | Next state and effect                                                                       |
| --------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Idle                              | Begin                                                    | Draining with a new ID, scope and start time                                                |
| Draining                          | Same or narrower request                                 | Follow the pending ID                                                                       |
| Draining, Interrupted or Drained  | Wider scope                                              | Draining with the union of scopes and a new ID. Keep the start time and serialize workers   |
| Draining                          | Live count from the current generation                   | Update progress                                                                             |
| Draining                          | Matching worker marks complete                           | Drained with its ID until the worker returns. Start a deadline only for a full restart      |
| Draining                          | Matching worker exits early on shutdown                  | Interrupted. Still show draining, with no pending worker                                    |
| Drained                           | Worker returns                                           | Clear the finishing ID. Same-scope requests follow until then and settle afterward          |
| Interrupted                       | Same-scope request                                       | Settle without reporting success                                                            |
| Drained                           | Extend, reach or consume deadline                        | Extend an active deadline only. Expiry queues cancellation once. Scoped drains never expire |
| Draining or Interrupted           | Cancel or current generation fails                       | CancellingDrain. Invalidate the generation and wait for destructive operations to finish    |
| Drained                           | Cancel, current generation fails or expired timeout runs | CancellingDrained. Retain the visible drained state during cleanup                          |
| Either cancelling state           | Destructive work ends                                    | Releasing. Publish idle, resume paused turns and release held prompts                       |
| Releasing                         | Cleanup finishes                                         | Idle                                                                                        |
| Any cancelling or releasing state | Join or repeated cancellation                            | Defer joins and let the existing cancellation finish                                        |

Every worker advances the completion counter on return. Only the matching ID can change the pending drain. Idle cancellation and stale completions have no effect.
