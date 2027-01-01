# Codex turn lifecycle

The chat sees one turn even when Codex starts a second turn to answer a question.
The prompt channel belongs to the caller. It can arrive before a start notice,
survive a held question or be released on a rejected request.

| From                  | Event                                                      | To                                                                                      |
| --------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Opening               | Thread opened                                              | Listing with the session key and thread ID                                              |
| Listing               | Models and skills checked                                  | Attached, accepting notices                                                             |
| Idle                  | Turn starts                                                | Running with the first ID, answering                                                    |
| Running               | Another start                                              | Replace the current ID and clear the error, preserving any continuation and stop action |
| Running               | Error                                                      | Record the error. A retry only announces progress. Sign-out requests interruption once  |
| Running               | Successful completion with a pending asynchronous question | Held with the visible ID                                                                |
| Held                  | Answer or steer starts another turn                        | Running with the original visible ID and new steering ID                                |
| Held                  | Dismiss or cancel                                          | Idle, ending the visible turn                                                           |
| Running               | Cancel                                                     | Cancelling until completion                                                             |
| Running or cancelling | Pause for restart                                          | Pausing, suppressing connection loss                                                    |
| Pausing               | Codex completion or synthetic completion after shutdown    | Paused, ignoring any second completion                                                  |
| Running or cancelling | Other completion                                           | Idle, answering the prompt and clearing questions                                       |

A failed result can supply a more specific error. Sign-out takes precedence over
an automatic interruption. Explicit cancellation still wins. A rejected reasoning
summary disables summaries for later turns.

## Codex collaboration

| From                      | Input                         | To and effect                                                                                   |
| ------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------- |
| New                       | Open                          | Solo(Full)                                                                                      |
| Solo or PlanSelected      | Select or restore a work mode | Solo(ReadOnly, Agent or Full)                                                                   |
| Solo or PlanSelected      | Select or restore plan        | PlanSelected                                                                                    |
| PlanSelected              | Prepare a turn                | Planning, send plan collaboration when a model is present                                       |
| Planning or Working       | Select plan                   | Planning                                                                                        |
| Planning or Working       | Select a work mode            | Working(access), send default collaboration on subsequent turns with a model                    |
| Solo, Planning or Working | Prepare a turn                | Same state. Solo omits collaboration. Every mode still supplies its approval and sandbox policy |

Unknown modes fail without a change. Selecting plan then switching away before the first plan turn keeps collaboration off. Preparing that first turn enables it even if the model is still unspecified.

| Model or speed          | Input                                  | Result                                                                                                   |
| ----------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Unspecified or Selected | Open or normalize without a catalog    | Keep sanitized name, empty becomes Unspecified                                                           |
| Either                  | Catalog resolves the selection         | Selected with canonical value, adopt missing default effort on listing                                   |
| Either                  | Selection absent from nonempty catalog | Choose first, use highest available effort or default and clear speed override                           |
| Either                  | Pick a model                           | Resolve as above, reset unsupported effort to default and clear speed override                           |
| Any                     | Choose effort or speed                 | Store effort or Fast / Standard. StandardOnly omits tier. Selectable uses override or advertised default |
