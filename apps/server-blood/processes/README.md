# processes

## Child output

| State                       | Input                  | Next state and effect                                                                 |
| --------------------------- | ---------------------- | ------------------------------------------------------------------------------------- |
| Pipes                       | Follow                 | Following owns the pipes. Watch both streams and the exit descriptor                  |
| Windows                     | Follow                 | Following owns the message channel until it closes                                    |
| Watching                    | Readable stream or EOF | Keep watching. Deliver stdout, bound stderr, close either stream independently on EOF |
| Watching                    | Exit notification      | Draining. Still consume readable data from the same poll                              |
| Draining                    | Stream activity        | Drain both pipes without waiting for another process to close an inherited descriptor |
| Draining                    | Neither stream ready   | Return the stderr tail and restore the pipe owner                                     |
| Following a Windows channel | Channel closes         | Return the stderr tail and restore the channel owner                                  |
| Pipes or Windows            | Release                | Close only the resources held by the selected case                                    |

The exclusive follow call temporarily takes ownership of the source. Only the platform poll call interprets negative descriptors and the indefinite timeout.

## Process tree tracking

| State                                       | Enter                                           | Capture or stop                                                                                                                      |
| ------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Group with optional root start time         | Track a live group, even if the leader is gone  | Keep collecting members while the group exists and the leader has not been replaced. Lose the group to Family. Stop to StoppingGroup |
| Family                                      | Track without a group or lose group ownership   | Follow known survivors and descendants. Empty family or stop goes to Inactive                                                        |
| StoppingGroup with optional root start time | Stop a group                                    | Capture remaining group members without scheduling more samples. Losing the group goes to Inactive                                   |
| Inactive                                    | Empty family or stopped without group ownership | No automatic samples. Explicit queries still refresh known members and departures                                                    |

A successful stop or explicit forget removes the tree. A failed stop leaves it unsampled. A lost group is never reclaimed, including after process number reuse.
