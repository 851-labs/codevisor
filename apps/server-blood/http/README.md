## HTTP request input

| From             | Event                                               | To and effect                                        |
| ---------------- | --------------------------------------------------- | ---------------------------------------------------- |
| New socket       | Wait for first head                                 | First. Allow five minutes                            |
| First or Ready   | Partial head                                        | Continue reading with the five-minute body timeout   |
| First or Ready   | Empty request                                       | Ready. No interim response                           |
| First or Ready   | Body with 100-continue expectation                  | Expecting with declared length or chunked framing    |
| First or Ready   | Other body                                          | Known with remaining bytes or Chunked with decoder   |
| Expecting        | First body read                                     | Enter Known or Chunked and send one interim response |
| Expecting        | Final response before read                          | End connection without draining                      |
| Known            | Consume bytes                                       | Decrease count. Move to Ready at the last byte       |
| Chunked          | Feed data                                           | Retain decoder until trailers finish, then Ready     |
| Known or Chunked | Keep-alive after partial read                       | Drain within the existing limit or close             |
| Ready            | Keep-alive                                          | Wait up to one minute for the next request           |
| Any              | Invalid framing, failed I/O, timeout or final close | Leave serving loop                                   |

## Outbox wake requests

| From                                                 | Event                | To and effect                             |
| ---------------------------------------------------- | -------------------- | ----------------------------------------- |
| Idle or Immediate                                    | Request a wake       | Immediate                                 |
| Scheduled or Both                                    | Request a wake       | Both, retaining the deadline              |
| Idle or Scheduled                                    | Schedule             | Scheduled with the latest deadline        |
| Immediate or Both                                    | Schedule             | Both with the latest deadline             |
| Idle                                                 | Take                 | Stay idle without a callback              |
| Scheduled                                            | Take before deadline | Keep the timer without a callback         |
| Both                                                 | Take before deadline | Scheduled. Deliver the immediate callback |
| Immediate, or either timed state at or past deadline | Take                 | Idle. Deliver one callback                |

Input backpressure can pause or resume independently of timers and sends. A caller may ask for an immediate wake without consuming its future deadline.

## Outbox delivery

| From              | Event                   | To and effect                                                 |
| ----------------- | ----------------------- | ------------------------------------------------------------- |
| New               | Create                  | Open, empty queue                                             |
| Open              | Data or control frame   | Append and account for bytes                                  |
| Open              | Close frame             | Append once and enter Closing under the same lock             |
| Closing or Closed | Further sends or closes | Ignore                                                        |
| Any               | Take                    | Return the queued frames and stage together. Reset byte count |
| Any               | Shut or cut             | Closed. Drop queued frames. Cut also wakes the poller         |
| Closing           | Conversation drains     | Linger, then shut down                                        |

## Tunnel direction

| From                   | Event                                   | To and effect                                         |
| ---------------------- | --------------------------------------- | ----------------------------------------------------- |
| New direction          | No bytes queued                         | Reading with reusable buffer                          |
| New direction          | Bytes already received with the upgrade | Writing from offset zero                              |
| Reading                | No event or would block                 | Stay Reading                                          |
| Reading                | Receive data                            | Attempt to write immediately                          |
| Reading                | End of file                             | Shut. Half-close destination once                     |
| Writing                | Would block or partial send             | Writing with buffer and updated offset. Suspend reads |
| Writing                | Send complete                           | Reading with emptied buffer                           |
| Shut                   | Opposite direction still active         | No poll interest. Leave peer alone                    |
| Both shut or I/O error | Exit                                    | End tunnel                                            |
