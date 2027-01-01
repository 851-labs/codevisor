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
