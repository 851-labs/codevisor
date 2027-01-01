# Runner connection

| From                          | Event                           | To                                                                 |
| ----------------------------- | ------------------------------- | ------------------------------------------------------------------ |
| New or lost                   | Wait for a runner               | Connecting with an empty queue                                     |
| Connecting                    | Attach writer                   | Greeting, keeping queued frames                                    |
| Connecting or Greeting        | Request or frame                | Queue it in order                                                  |
| Greeting                      | Compatible hello                | Drain batches until the queue is empty, then Ready                 |
| Ready                         | Request or frame                | Post directly to the writer                                        |
| Connecting, Greeting or Ready | Storage move requests a hold    | Holding, finishing any writer                                      |
| Holding                       | Keeper reaches the stop point   | Held                                                               |
| Holding or Held               | Request                         | Refuse with the moving-files message                               |
| Holding or Held               | Release                         | Connecting with an empty queue                                     |
| Connecting, Greeting or Ready | Disconnect or handshake failure | Connecting, advancing the generation after settling older requests |
| Any                           | Shutdown                        | Shut, finishing the writer and settling pending requests           |

Loss during a hold leaves the hold in place. A late writer is closed during a
hold or after shutdown. Shut refuses requests permanently. The mutex covers both
request registration and posting to the unbounded writer channel. Socket writes
happen on the writer thread.

## Terminal frame delivery

| From                       | Event                 | To and effect                                                            |
| -------------------------- | --------------------- | ------------------------------------------------------------------------ |
| New listener               | Subscribe             | Current, empty buffer                                                    |
| Current or Lost            | Frame within capacity | Append in order                                                          |
| Current or Lost            | First excess frame    | Behind or LostBehind. Keep buffered prefix                               |
| Behind or LostBehind       | More frames           | Discard until taken                                                      |
| Current or Behind          | Link lost             | Lost or LostBehind, retaining frames                                     |
| Lost or LostBehind         | Link lost again       | No change                                                                |
| Any                        | Take batch            | Return frames and prior status. Clear buffer and overflow. Preserve loss |
| Behind or LostBehind batch | Draw                  | Request catch-up after the buffered prefix                               |
| Lost or LostBehind batch   | Complete draw         | Cut connection after any catch-up wake                                   |
