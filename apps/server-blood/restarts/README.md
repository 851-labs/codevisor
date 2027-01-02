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

| State                                           | Input                                                    | Next state and effect                                                                                                                                                                       |
| ----------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle or Continuing                              | Claim prepared agents                                    | Pausing with a fresh queue ID, original start time, pending harnesses, scope and ending                                                                                                     |
| Idle, Continuing or Holding                     | Claim an update of a server that runs by itself          | Fetching with the same queue. No chat pauses for it. Show updating and how much has arrived                                                                                                 |
| Idle, Continuing or Holding                     | Claim only an update of a server beside an app           | Finishing, because the app fetches it                                                                                                                                                       |
| Fetching                                        | The download for the wanted channel ends                 | Pausing when agents wait, otherwise Finishing. Keep the release, or why there is none                                                                                                       |
| Fetching                                        | The download for another channel ends                    | Fetching for the channel that a join asked for meanwhile                                                                                                                                    |
| Pausing                                         | Initial drain succeeds                                   | Updating with no current harness                                                                                                                                                            |
| Fetching, Pausing or Updating                   | Join for the same open queue                             | Append prepared harnesses, widen scope and promote the ending. Server restart takes precedence over app hold, then normal continuation. A fetched release stays when the same one is wanted |
| Updating                                        | Select next harness                                      | Remove it from the pending list. After draining its scope, publish the current harness and apply it                                                                                         |
| Updating                                        | Queue empty or server closing                            | Finishing. Reject joins and clear the current harness. Keep showing updating                                                                                                                |
| Finishing                                       | A joined server update was never fetched                 | Fetching with a fresh queue ID. Release the drain first                                                                                                                                     |
| Finishing                                       | No restart requested, or the server could not be fetched | Continuing. Release the drain and resume chats. Say why the server stays                                                                                                                    |
| Finishing                                       | Restart or app hold needs a wider drain                  | PausingForApp or PausingForServer. Pause all chats without reopening the queue. Show pausing                                                                                                |
| Finishing                                       | The app replaces its server                              | WithApp. Release the drain and ask the app. It fetches, pauses all chats itself and ends this server. Show updating                                                                         |
| PausingForApp or PausingForServer after success | Server restart or app hold                               | Restarting with the fetched release or Holding until app restart                                                                                                                            |
| Pausing or PausingForApp or PausingForServer    | Drain fails                                              | Abandon pending preparations and return to Idle                                                                                                                                             |
| Holding or Restarting                           | Drain released                                           | Continuing                                                                                                                                                                                  |
| Restarting                                      | The guard can't take over                                | Continuing and release the drain                                                                                                                                                            |
| WithApp                                         | The app says that it failed, or nothing any more         | Continuing and release the drain                                                                                                                                                            |
| Continuing                                      | No paused chats remain                                   | Idle with the new timestamp                                                                                                                                                                 |

Matching server requests reuse the existing acceptance. Other joins to closed or replaced queues are declined. Cancellation is available while pausing is visible.

## Paused chat continuation

Three chats wake at once (`waking.blood`). The next one follows as soon as one of them speaks, and after 3 seconds at the latest, so a slow agent holds nobody up.

| State                        | Input                    | Next state and effect                                                             |
| ---------------------------- | ------------------------ | --------------------------------------------------------------------------------- |
| Absent                       | Pause or load saved turn | Saved with turn data                                                              |
| Saved                        | Resume request           | Waiting in the line                                                               |
| Waiting                      | A place is free          | Dispatched with a fresh ticket                                                    |
| Dispatched                   | Worker refused           | Waiting again, and its place is free                                              |
| Dispatched                   | Worker claims its ticket | Running with the claimed turn. Stale claims do nothing                            |
| Saved, Waiting or Dispatched | Cancel                   | Remove the pause. A queued worker can no longer claim it                          |
| Running                      | Cancel                   | Detached. Remove the saved turn but let the worker finish                         |
| Running or Detached          | Matching worker finishes | Remove the entry and drain queued prompts. The place is free when the chat speaks |
| Waiting or Dispatched        | Refresh pause            | Keep the place or ticket with the new turn data                                   |
| Saved, Running or Detached   | Replace pause            | Saved with the new turn. An earlier worker cannot remove it                       |

Shutdown keeps saved turns for the next startup. Only turn data is written to the existing JSON file. Detached workers have no saved turn.
