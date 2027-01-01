## Grok prompt and goal ownership

| From                               | Event                     | To and effect                                                                     |
| ---------------------------------- | ------------------------- | --------------------------------------------------------------------------------- |
| Idle                               | Prompt or goal starts     | Prompt with turn ID or Goal with its stop gate and turn ID                        |
| Prompt or StoppingPrompt           | Goal starts               | Both. Keep the prompt ID                                                          |
| Goal or StoppingGoal               | Prompt starts             | Both. Keep the goal gate                                                          |
| Any with a prompt                  | Replacement prompt starts | Replace its ID and allow steering. Retain any goal                                |
| Any with a goal                    | Replacement goal starts   | Wake old stop waiters, install the new gate and allow steering. Retain any prompt |
| Idle                               | Cancel                    | Idle                                                                              |
| Prompt, Goal or Both               | Cancel                    | StoppingPrompt, StoppingGoal or StoppingBoth. Drop stream and stop steering       |
| Any with a goal                    | Stop goal                 | Cancel the session and wait on the current goal gate                              |
| Any stopping                       | Repeat cancel             | Same stopping state                                                               |
| Prompt or Goal, including stopping | Matching reply            | Idle. For a goal, also wake its waiters                                           |
| Both or StoppingBoth               | Matching prompt reply     | Goal or StoppingGoal                                                              |
| Both or StoppingBoth               | Matching goal reply       | Prompt or StoppingPrompt. Wake goal waiters                                       |
| Any                                | Displaced reply           | Keep current work, failure and stream. Report the displaced turn's own outcome    |
| Any with a goal                    | Worker launch refused     | Finish that goal as a refusal                                                     |
| Any                                | Release                   | Settle any remaining gate                                                         |

Only Prompt, Goal and Both allow steering. A new request clears the prior failure. Stored goal metadata and interjection fallback notifications have separate lifetimes.
