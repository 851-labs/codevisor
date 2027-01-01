# Claude sessions

## Session transitions

| From                                                 | Event                                                                    | To                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Opening                                              | Greeting finishes or model listing times out                             | Ready                                                                   |
| Opening, Ready or StartupFailed                      | Zero-turn error with no user command                                     | StartupFailed(reason), retaining the diagnostic for startup or exit     |
| Opening, Ready or StartupFailed                      | Prompt, command, steer that starts a turn, or unsolicited activity       | Active(turn)                                                            |
| Active                                               | Ordinary result finishes the turn                                        | Ready, then Active if a prompt is queued                                |
| Active                                               | Turn finishes with a stop decision outstanding                           | Settling                                                                |
| Settling                                             | Interrupt succeeds and the process is usable                             | Ready, then run the next queued prompt                                  |
| Settling                                             | Activity arrives before the stop decision                                | Active with the previous stop still pending                             |
| Active                                               | Process dies without a stop in progress and has retries left             | Active with the same turn and a reviving connection                     |
| Active                                               | Process dies during interruption or exhausts revivals                    | Exited(failure), ending the turn as cancelled or retryable respectively |
| Opening, Ready, StartupFailed or Settling            | Process dies                                                             | Exited(failure)                                                         |
| Any live session                                     | Close, abandon, end for restart, or interrupt without a reusable process | Retiring, rejecting queued prompts and ending any turn                  |
| Retiring                                             | Process exits                                                            | Retired                                                                 |
| Exited, Retired or Active with a reviving connection | Retire while the process is already gone                                 | Retired                                                                 |

Active and Settling queue prompts. Exited refuses them with its failure. Retiring and Retired refuse them with the stopped-session error. A late greeting cannot reopen a session.

## Within Active

- **Origin** is Prompt(answer), Command or Agent for the turn's lifetime. Prompts, commands and absorbed steers report user initiation. Unsolicited activity reports agent initiation.
- **Connection** starts Live(0). Process loss or failed reconnect advances to Reviving(1), then Reviving(2), waiting one then two seconds. Reconnection returns to Live with the attempt count preserved. A third loss ends the turn.
- **Stop** starts Open, or Previous when activity arrives in Settling. A stop moves either to Waiting(watchers). More callers join Waiting. Finishing signals every watcher. Reuse releases Previous to Open. Only Open with a live connection accepts steers.
- **Request** starts Pending. A top-level message start moves to Answering. A top-level tool result returns to Pending. A steer skips the first message start only while a request is pending.
- **Step** starts Working. Withdrawing queued steers for this turn moves to Interrupting. The next ordinary result is consumed or a new message starts, returning to Working.
- **Reply** starts Reading(Partial). A final reply moves to Complete. A failure, nonfinal stop or message start resets it to Partial. A user turn holds the latest task notification until idle. Errors can settle immediately on idle, successes require Complete. A new message drops the held result. Agent turns process notifications directly. Idle sessions ignore them.
- **Recovery** moves Reading to Recovering(Partial) on continuation or retry. Completion still tracks replies, but notifications cannot settle recovery. An ordinary result restores Reading, clears held data and either recovers again, asks for a skill answer or ends. Continue at most 12 times for output or turn limits. Retry transient errors at most three times.
- **Fault** starts Clear. Assistant errors select SignedOut, Organization, InvalidRequest, MissingModel, Overloaded, RateLimit, Billing, Server, OutputLimit, Unknown or Other. A sign-in retry sets SignedOut and interrupts once. Limit prose sets RateLimit and API error prose sets Overloaded. Each result clears the fault and limit evidence, preserving the last explanation for retries. The literal unknown code is transient, unrecognized codes are Other.
- **Runtime** starts Idle. Session state events select Idle or Busy and forward the original spelling. Process loss returns Busy to Idle.

## Claude session choices

| From                | Input                                                     | To and effect                                                                            |
| ------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| New model           | Start with no specific model or a saved model             | Default or Picked(value) respectively                                                    |
| Default or Resolved | Greeting, model list, normalization or reported fallback  | Resolved(value) or Default if empty. Learn effort under this model and the default key   |
| Picked model        | Same updates                                              | Picked(updated value). Only learn under this model                                       |
| Any model           | Successful model request                                  | Picked(requested model), reconcile effort then speed                                     |
| New effort          | Open session                                              | Picked(valid saved level), otherwise Learned(cached level) or Default                    |
| Default or Learned  | Main agent reports known effort                           | Cache and adopt Learned(level). Ignore subagents and unknown levels                      |
| Picked effort       | Reported level or model change                            | Ignore reports. Keep a supported pick when changing model, otherwise reset to Default    |
| Default or Learned  | Model change                                              | Follow its Learned level or Default. Apply settings only if the level changes            |
| Any effort          | Successful effort request                                 | Picked(level) or Default on reset                                                        |
| Standard or Fast    | Saved speed, reported speed or successful speed request   | Fast when enabled, otherwise Standard. Request Standard if the new model lacks fast mode |
| Any permission      | Open, restore interrupted turn or successful mode request | Start in Bypass. Restore or select Ask, AcceptEdits, Bypass, Plan, DontAsk or Auto       |

A rejected request leaves that choice alone. Earlier successful requests still stand.

## Fork transcript delivery

| From                          | Input                                    | To and effect                                                                                              |
| ----------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| No row                        | Fork command starts                      | Searching(serial). Ignore duplicate starts                                                                 |
| No row                        | Direct thread arrives first              | Direct, accept this and later messages                                                                     |
| Searching                     | Transcript absent                        | Stay Searching                                                                                             |
| Searching or Reading          | Poll without a complete thread message   | Reading(cursor), advance over complete lines only                                                          |
| Searching, Reading or Showing | Read a user or assistant message         | Showing(cursor), deliver the messages                                                                      |
| Showing                       | Empty poll                               | Stay Showing with the updated cursor                                                                       |
| Any polling state             | Direct thread, task finish or settlement | Poll once more. Showing becomes Mirrored and suppresses direct copies. Searching and Reading become Direct |
| Direct or Mirrored            | Further task finishes                    | Stay stopped                                                                                               |
| Any                           | Settlement or turn cleanup               | Remove row. Retired sessions and stale serials stop polling                                                |

Failure, kill and stop mark the fork failed independently of how its messages arrived.
