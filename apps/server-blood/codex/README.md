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
