# Terminal lifecycle

| From                          | Event                                                 | To                                                                               |
| ----------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------- |
| New                           | Spawn a shell or register an owner                    | Shell or External(Open)                                                          |
| Saved                         | Restore an open local launch                          | Queued with saved resume information                                             |
| Saved                         | Restore an external or non-restartable local terminal | Archived or Closed, retaining the exit code if known                             |
| Queued                        | Input, prepare or discard a resume file               | Queued with buffered input and current launch data                               |
| Queued                        | Restart succeeds                                      | Shell, replaying buffered input after sizing                                     |
| Queued                        | Restart fails                                         | Closed with unknown exit code                                                    |
| Shell                         | Close requested                                       | Stopping with the same shell key                                                 |
| Stopping                      | Stop fails                                            | Shell, failing the pending close requests                                        |
| Shell or Stopping             | Shell exits and cleanup finishes                      | Closed until the last viewer leaves, or remove immediately for a requested close |
| External(Open)                | Owner reports exit                                    | External(Exited), still available for replay                                     |
| External(Open or Exited)      | Request a supported stop                              | External(Stopping or ClosingExited) until the owner replies                      |
| External(Stopping)            | Owner reports exit before replying                    | External(ClosingExited), retaining the exit and waiting for the reply            |
| External                      | Stop reply, removal or replacement                    | Removed                                                                          |
| External without stop support | Close                                                 | Kill if open, then remove                                                        |
| Queued, Closed or Archived    | Close                                                 | Removed                                                                          |

The runner writes the existing version 4 terminal buffer format. A saved external
has no live owner after restore. Its archived screen remains readable.

## Terminal saving

| State                 | Input                 | Next state and effect                                                                       |
| --------------------- | --------------------- | ------------------------------------------------------------------------------------------- |
| New                   | Initialize            | Dirty, schedule the periodic check                                                          |
| Clean or Resume       | Change                | Dirty or DirtyResume                                                                        |
| Clean or Dirty        | Request early save    | Resume or DirtyResume, due in one second                                                    |
| Resume or DirtyResume | Further early request | Keep the first deadline                                                                     |
| Resume or DirtyResume | Early deadline        | Save and become Clean or Dirty                                                              |
| Any active state      | Periodic check        | Write if dirty, clear dirty state, retain any pending early save and schedule another check |
| Any active state      | Final save            | Write once and become Finished                                                              |
| Finished              | Any event             | No further writes                                                                           |

An early save runs first if both deadlines coincide. The terminal service keeps its periodic wake while finishing.

## Shell exit and output

| State                    | Input                     | Next state and effect                                         |
| ------------------------ | ------------------------- | ------------------------------------------------------------- |
| Running                  | Reader ends first         | OutputEnded. Keep watching the child                          |
| Running                  | Child exits first         | Draining with exit code and a 200 ms deadline                 |
| Draining                 | Deadline reached          | EndingReader. Request a stop once                             |
| Draining or EndingReader | Reader ends               | Exited with the original code                                 |
| OutputEnded              | Child exits               | Exited with the code                                          |
| Running or OutputEnded   | Waiter launch refused     | Poll for exit without blocking until the child exits          |
| Running                  | Reader launch refused     | Publish end of output and begin tree shutdown                 |
| Any                      | Close, drop or child exit | Start tree shutdown if not yet requested or previously failed |
| Stopping tree            | Stopper launch refused    | Run the same shutdown synchronously                           |
| Stopping tree            | Completion                | Stopped or Failed. Notify waiting close requests on failure   |
| Exited                   | Tree shutdown finished    | Retire the shell, release resources and report the code       |

Tree shutdown can finish before either child exit or end of output. Repeated exit and reader notifications preserve the first result.

## Shell integration

| State              | Input                                            | Next state and effect                                            |
| ------------------ | ------------------------------------------------ | ---------------------------------------------------------------- |
| Plain              | No hook, administrator or token generation fails | Remain Plain                                                     |
| Plain              | Eligible shell with a fresh token                | Reporting. Supply the token to the shell and report reader       |
| Reporting          | Resume file supplied                             | Resuming. Install the hook and file location and keep the token  |
| Plain or Reporting | Program restoration requested but unavailable    | Discard the temporary resume file and prepare the fallback shell |
| Resuming           | Program restoration requested                    | Launch the integrated shell                                      |

A Windows cursor position controls the terminal display independently. The stored resume format stays unchanged.

## Watching shell resumes

| State                       | Input                                             | Next state and effect                                                                 |
| --------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------- |
| New terminal or shell ended | Initialize without integration or discard reports | Disabled. Ignore output and return no record                                          |
| Either                      | Start an integrated shell                         | Watching with a fresh scanner and empty history                                       |
| Watching                    | Shell output                                      | Decode reports. Ignore older messages and keep the existing process membership checks |
| Watching                    | Valid record                                      | Replace that owner's record and retain up to 16 records                               |
| Watching                    | Clear, rejection or invalid owner                 | Remove that owner's record under the existing ordering rules                          |
| Watching                    | Save                                              | Select the latest live or recently exited owner without consuming its record          |

## Folder for resuming a program

| State         | Source                                          | On restart                                             |
| ------------- | ----------------------------------------------- | ------------------------------------------------------ |
| Reported      | Shell supplied a path                           | Use it if present. Otherwise skip program restoration  |
| Inferred      | Process lookup supplied a path                  | Use it if present. Otherwise try the last shell folder |
| Unknown       | No report or observed path                      | Try the last shell folder                              |
| MissingReport | Saved record marked reported but without a path | Skip program restoration as before                     |

New reports replace older records for the same owner. Only the snapshot reader and writer translate between these cases and the existing cwd and cwdFromReport fields.
