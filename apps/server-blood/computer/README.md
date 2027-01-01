## Computer Use helper and connection ownership

| From                                     | Input                                     | To and effect                                                          |
| ---------------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------- |
| Unchecked                                | Linux probe fails                         | Unchecked, retry on demand                                             |
| Unchecked                                | Linux probe succeeds                      | LinuxHelper, reuse the positive result                                 |
| Unchecked or expired Windows observation | Enabled Windows probe                     | Windows(display), cache success or failure for five seconds            |
| Any                                      | Disabled Windows desktop or Mac app check | No change                                                              |
| No line or closed line                   | Request a line                            | Open Shared on Linux or Chat(id) elsewhere, release a stale line first |
| Open                                     | Request                                   | Reuse the matching line                                                |
| Open                                     | End turn                                  | Keep the line, send finishTurn for a chat line                         |
| Open                                     | Close chat                                | Send closeSession, keep Shared or remove and close Chat after cleanup  |
| Open                                     | Explicit close or shutdown                | Remove and close the line                                              |
