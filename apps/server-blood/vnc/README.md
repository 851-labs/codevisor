# Clipboard sharing

| State             | Event                      | Next state                                                   |
| ----------------- | -------------------------- | ------------------------------------------------------------ |
| Unsupported       | Clipboard frame            | Leave it for other handlers                                  |
| Supported         | Watcher starts or fails    | Starting or Closed                                           |
| Starting          | Ready or stopped           | Open or Closed                                               |
| Open              | Watcher stops              | Closed on Windows, otherwise Open                            |
| Starting or Open  | Shutdown                   | Cancel transfer, clear timer, end watcher input, Closed      |
| Closed            | Clipboard frame            | Consume and ignore                                           |
| Off               | Viewer enables sharing     | Ready without a remembered copy                              |
| Ready             | New copy and idle transfer | Offering with new digest and previous confirmed digest       |
| Ready             | Viewer disables sharing    | Off                                                          |
| Offering          | Viewer disables sharing    | Paused with pending digest                                   |
| Paused            | Viewer enables sharing     | Offering without previous confirmed digest                   |
| Paused            | Transfer ends              | Off                                                          |
| Offering          | Delivered or interrupted   | Ready with the new or previous confirmed digest respectively |
| Ready or Offering | Successful desktop write   | Remember the written digest                                  |

Duplicate settings and already shared copies have no effect. Desktop changes settle independently.

| State                | Event                          | Next state                                                     |
| -------------------- | ------------------------------ | -------------------------------------------------------------- |
| Quiet or Settling    | Change                         | Settling for 150 ms                                            |
| Deferred             | Change                         | Deferred with a fresh 150 ms deadline                          |
| Settling or Deferred | Deadline                       | Clear deadline and try to inspect if sharing and control allow |
| Any                  | Inspection blocked by transfer | Deferred, retaining any newer deadline                         |
| Deferred             | Transfer finishes              | Retry inspection, preserving any later deadline                |
| Any                  | Shutdown                       | Quiet                                                          |
