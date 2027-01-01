## Folder environment cache

| From                  | Event                          | To and effect                                                               |
| --------------------- | ------------------------------ | --------------------------------------------------------------------------- |
| Missing or forgotten  | Request refresh                | Loading with a fresh ticket. Serve shell fallback                           |
| Ready                 | Less than ten minutes old      | Stay Ready                                                                  |
| Ready                 | Due for refresh                | Refreshing with a fresh ticket and saved answer. Serve that answer          |
| Loading or Refreshing | Duplicate request              | Keep one worker                                                             |
| Loading or Refreshing | Matching worker returns        | Ready with its environment and resolution time                              |
| Loading               | Launch refused                 | Remove the claim                                                            |
| Refreshing            | Launch refused                 | Restore Ready with original timestamp, eligible for retry                   |
| Any                   | Stale worker result or refusal | Ignore                                                                      |
| Any                   | Generation change              | Hide prior generation immediately and discard its entries on next insertion |
| Oldest entry          | Inserting beyond 200 folders   | Evict even if work is in flight                                             |
