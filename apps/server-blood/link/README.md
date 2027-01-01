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
