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

## Update run

| State                                                                              | Input                                   | Next state and effect                                                                                                                  |
| ---------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Idle or Continuing                                                                 | Claim prepared work                     | Pausing with a fresh queue ID, original start time, pending harnesses, scope and ending                                                |
| Pausing                                                                            | Initial drain succeeds                  | Updating with no current harness                                                                                                       |
| Pausing or Updating                                                                | Join for the same open queue            | Append prepared harnesses, widen scope and promote the ending. Server restart takes precedence over app hold, then normal continuation |
| Updating                                                                           | Select next harness                     | Remove it from the pending list. After draining its scope, publish the current harness and apply it                                    |
| Updating                                                                           | Queue empty or server closing           | Finishing. Reject joins and clear the current harness. Keep showing updating                                                           |
| Finishing                                                                          | No restart requested                    | Continuing. Release the drain and resume chats                                                                                         |
| Finishing                                                                          | Restart or app hold needs a wider drain | PausingForApp or PausingForServer. Pause all chats without reopening the queue. Show pausing                                           |
| Finishing with all chats paused or PausingForApp or PausingForServer after success | Server restart or app hold              | Restarting with channel and release data or Holding until app restart                                                                  |
| Pausing or PausingForApp or PausingForServer                                       | Drain fails                             | Abandon pending preparations and return to Idle                                                                                        |
| Holding                                                                            | Server-only update claims the hold      | Pausing for that server release                                                                                                        |
| Holding or Restarting                                                              | Drain released                          | Continuing                                                                                                                             |
| Restarting                                                                         | Server installation fails               | Continuing and release the drain                                                                                                       |
| Continuing                                                                         | No paused chats remain                  | Idle with the new timestamp                                                                                                            |

Matching server requests reuse the existing acceptance. Other joins to closed or replaced queues are declined. Cancellation is available while pausing is visible.

## Paused chat continuation

| State                          | Input                    | Next state and effect                                       |
| ------------------------------ | ------------------------ | ----------------------------------------------------------- |
| Absent                         | Pause or load saved turn | Saved with turn data                                        |
| Saved                          | Resume request           | Scheduled at the next staggered slot                        |
| Scheduled                      | Due                      | Dispatched with a fresh ticket                              |
| Dispatched                     | Worker refused           | Scheduled for the next tick                                 |
| Dispatched                     | Worker claims its ticket | Running with the claimed turn. Stale claims do nothing      |
| Saved, Scheduled or Dispatched | Cancel                   | Remove the pause. A queued worker can no longer claim it    |
| Running                        | Cancel                   | Detached. Remove the saved turn but let the worker finish   |
| Running or Detached            | Matching worker finishes | Remove the entry and drain queued prompts                   |
| Scheduled or Dispatched        | Refresh pause            | Keep the slot or ticket with the new turn data              |
| Saved, Running or Detached     | Replace pause            | Saved with the new turn. An earlier worker cannot remove it |

Shutdown keeps saved turns for the next startup. Only turn data is written to the existing JSON file. Detached workers have no saved turn.
