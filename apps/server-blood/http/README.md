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
