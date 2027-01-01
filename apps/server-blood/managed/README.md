# Pushed branch checks

| State        | Event              | Next state                                                |
| ------------ | ------------------ | --------------------------------------------------------- |
| Idle         | Busy               | Scheduled busy in 10 s                                    |
| Scheduled    | Goes quiet         | Scheduled quiet in 500 ms                                 |
| Scheduled    | Becomes busy       | Scheduled busy with the same deadline                     |
| Scheduled    | Deadline reached   | Saving with current activity                              |
| Saving quiet | Becomes busy       | Saving busy                                               |
| Saving busy  | Goes quiet         | SavingAgain quiet                                         |
| SavingAgain  | Activity changes   | SavingAgain with new activity                             |
| SavingAgain  | Success or failure | Scheduled in 500 ms with current activity                 |
| Saving       | Success            | Idle if quiet, otherwise scheduled busy in 10 s           |
| Saving       | Failure            | Scheduled with backoff, or idle after three quiet retries |

Repeated activity and early polls leave deadlines alone. Only scheduled checks can start.
Every failure increments the streak. Retries wait 10, 20, 40, then at most 60 seconds.
Success clears the streak and updates the remembered branch only when a push was saved.

## Managed account requests

| From            | Event                           | To and effect                                                                |
| --------------- | ------------------------------- | ---------------------------------------------------------------------------- |
| New link        | Ordinary account                | Unspecified. No managed answer                                               |
| New link        | Project launch                  | Project. Keep first answer in project slot                                   |
| New link        | Chat launch                     | Chat with ID. Keep first answer for that chat                                |
| Any             | Worker starts                   | Carry the typed runner request, preserving its ID and purpose                |
| Any             | Worker refused                  | Reply with failure and release worker                                        |
| Managed         | Before turn                     | Return the existing empty success                                            |
| Project or Chat | First request without rejection | Consume and return the matching first answer                                 |
| Project         | Rejection or no first answer    | Discard any first answer and ask project provider                            |
| Chat            | Rejection or no first answer    | Discard any first answer and verify the binding and account before answering |
| Unspecified     | Managed OAuth request           | Reject with existing moved error                                             |
| Ordinary server | Either callback                 | Use existing shared account handler                                          |

## Managed startup

| State                | Require commit | Connect        | Commit    | Announce connection | Ready for earlier-event check |
| -------------------- | -------------- | -------------- | --------- | ------------------- | ----------------------------- |
| Connecting (initial) | AwaitingBoth   | Connected      | Committed | No                  | No                            |
| AwaitingBoth         | AwaitingBoth   | AwaitingCommit | Committed | No                  | No                            |
| Committed            | Committed      | Ready          | Committed | No                  | No                            |
| Connected            | AwaitingCommit | Connected      | Ready     | Yes                 | Yes                           |
| AwaitingCommit       | AwaitingCommit | AwaitingCommit | Ready     | Yes                 | No                            |
| Ready                | Ready          | Ready          | Ready     | Yes                 | Yes                           |

Shutdown stops waiting. Command draining and lost-turn settlement are separate from the connection handshake.

## Managed command admission

| From     | Event                | To and effect                                            |
| -------- | -------------------- | -------------------------------------------------------- |
| New gate | Start                | Open with no active commands                             |
| Open     | Enter                | Open. Count and admit the command                        |
| Open     | Update starts        | Holding with the active count and empty queue            |
| Holding  | Enter                | Append to the queue without increasing active count      |
| Either   | Command acknowledged | Decrement active count down to zero                      |
| Holding  | Quiet or closing     | Attempt to pause for the update                          |
| Holding  | Pause succeeds       | Remain held for handoff                                  |
| Holding  | Pause fails          | Open. Return deferred commands for resubmission in order |
| Open     | Resume               | Return an empty batch                                    |
| Holding  | Repeated hold        | Preserve the queue                                       |

## Navigation listeners

| From                 | Event                  | To and effect                                      |
| -------------------- | ---------------------- | -------------------------------------------------- |
| Idle or Unserved     | Join                   | Watching. Count listener and request one navigator |
| Watching             | Join                   | Watching. Increment subscribers                    |
| Watching or Unserved | Nonfinal leave         | Same state with one fewer subscriber               |
| Watching             | Last leave             | Retiring. Existing worker still owns the claim     |
| Retiring             | Join before next check | Watching. Reuse the worker                         |
| Retiring             | Worker checks          | Idle. Exit                                         |
| Watching             | Worker checks          | Continue                                           |
| Watching             | Launch refused         | Unserved with all current listeners                |
| Unserved             | Last leave             | Idle                                               |
| Retiring             | Launch refused         | Idle                                               |
| Idle or Retiring     | Extra leave            | No change                                          |

## Navigation cache

| From                 | Event                                            | To and effect                                                 |
| -------------------- | ------------------------------------------------ | ------------------------------------------------------------- |
| New navigation       | Initialize                                       | Empty                                                         |
| Empty or Requested   | Invalidate                                       | Requested. Poll sooner                                        |
| Current or Changed   | Invalidate                                       | Changed. Keep the last snapshot for listeners and poll sooner |
| Current              | Request joined no later than the last read began | Reuse that snapshot                                           |
| Empty or Requested   | Begin read                                       | Empty                                                         |
| Current or Changed   | Begin read without reuse                         | Current with previous version                                 |
| Any                  | Read fails                                       | Leave state as it stands, including intervening invalidations |
| Empty or Current     | Successful read                                  | Current with updated read time                                |
| Requested or Changed | Successful read                                  | Changed with updated read time. Keep intervening invalidation |

An unchanged result keeps its event cursor. A new result advances the cursor even when the clock moves backwards and wakes listeners.

## Managed navigation socket

| From               | Event                             | To and effect                                                            |
| ------------------ | --------------------------------- | ------------------------------------------------------------------------ |
| Open               | Failed read                       | Rejected. Close with 1011 without subscribing                            |
| Open               | Old cursor                        | Rejected. Send snapshot_required then close normally without subscribing |
| Open               | Latest or matching cursor         | Live with snapshot and initial counters. Send keepalive and subscribe    |
| Live               | Wake with newer cursor            | Live. Send navigation.changed with deletions and replace the snapshot    |
| Live               | Wake with increased failure count | Failed after any change frame. Close with 1011                           |
| Live               | Wake with successful new round    | Live. Send keepalive and advance round count                             |
| Live               | No snapshot or no changes         | Unchanged                                                                |
| Rejected or Failed | Wake                              | Ignore                                                                   |
| Live or Failed     | Connection ends                   | Unsubscribe once                                                         |
| Rejected           | Connection ends                   | No subscription to release                                               |

## Managed live turns

| From                                         | Event                        | To and effect                                                                 |
| -------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------- |
| Idle or Running                              | Start                        | Running. Forward the start                                                    |
| Running                                      | Claim pause                  | Pausing. Remain active                                                        |
| Reloading                                    | Claim pause                  | PausingReload. Still expect a duplicate start                                 |
| PausingReload                                | Start or load failure        | Pausing. Suppress the resumed start                                           |
| PausingReload                                | Pause returns first          | Reloading                                                                     |
| EndedDuringPause or Pausing                  | Start                        | Pausing. Forward                                                              |
| CancelledDuringPause or RestartedDuringPause | Start                        | RestartedDuringPause. Retain the prior cancellation and forward the new start |
| RestartedDuringPause                         | Pause returns                | Running. Return the prior cancellation                                        |
| RestartedDuringPause                         | Finish                       | CancelledDuringPause. Keep the prior cancellation                             |
| Idle or already pausing                      | Claim pause                  | Reject without contacting an agent                                            |
| Any pause state                              | Cancelled end                | CancelledDuringPause. Keep the end and stop counting activity                 |
| Pausing or PausingReload                     | Other end                    | EndedDuringPause. Forward and clear the recorded prompt                       |
| Pausing                                      | Pause returns without an end | Running                                                                       |
| EndedDuringPause                             | Pause returns                | Idle                                                                          |
| CancelledDuringPause                         | Pause returns                | Idle. Swallow the end on success or forward it on failure                     |
| Idle or Running                              | Request resume               | Resuming or Reloading. Preserve whether a turn already counted as active      |
| Resuming or Reloading                        | Start                        | Running. Swallow exactly one duplicate start                                  |
| Resuming or Reloading                        | Load fails before start      | Restore Idle or Running respectively                                          |
| Any other state                              | Load failure                 | Keep state                                                                    |
| Outside pause                                | End                          | Idle. Finish the turn                                                         |
| Any                                          | Unrelated event              | Forward unchanged                                                             |
