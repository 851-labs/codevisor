## Relay connection and retention

| From             | Event                                                | To and effect                                                                            |
| ---------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| New or forgotten | No connection                                        | Offline. Drop writes and report unavailable                                              |
| Any              | Fresh welcome                                        | Connected. Install the outbox and optional token, clear the queue and advance generation |
| Connected        | Data or flush                                        | Batch writes, waking on the first frame or a full queue. Flush drains in order           |
| Connected        | Control frame                                        | Send directly                                                                            |
| Connected        | Lost with token and at most 256 KiB of payload       | Suspended. Release the outbox and keep queued envelopes                                  |
| Connected        | Lost without token or over limit                     | Offline. Release the outbox and clear the queue                                          |
| Suspended        | Data within limit                                    | Append in order. Report no active transmission backlog                                   |
| Suspended        | Repeated loss or flush                               | Stay suspended and retain the queue                                                      |
| Suspended        | Overflow                                             | Offline. Forget token and queue together                                                 |
| Suspended        | Resumed welcome with matching nonempty connection ID | Connected. Replay retained frames and advance generation                                 |
| Any              | Forget                                               | Offline. Release any outbox, token and queued frames                                     |

Only Connected sends controls. Connected and Suspended both keep channels available. The pending threshold counts envelope overhead. Retention and the initial replay count payload bytes.
