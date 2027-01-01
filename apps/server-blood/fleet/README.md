## Machine call failures

| From              | Event                                         | Result                                                          |
| ----------------- | --------------------------------------------- | --------------------------------------------------------------- |
| Lookup            | Current machine                               | Current, with a local diagnostic                                |
| Lookup or opening | Unknown, offline or unsupported peer          | Unavailable before send                                         |
| Open call         | Cancelled                                     | Stopped, without peer status                                    |
| Open call         | Connection lost after delivery may have begun | Unavailable in flight                                           |
| Peer reply        | Successful status with result                 | Return result                                                   |
| Peer reply        | Error, missing result or malformed body       | Answered with peer status and structured or fallback diagnostic |
| Answered          | Forwarded machine unavailable error           | Decode the original phase for retry, retaining the peer status  |

Sandbox retries accept before-send failures and in-flight failures only for repeatable operations. Only answered calls carry HTTP status. The existing HTTP, gateway, and outbox boundaries keep their own fallback policies.
