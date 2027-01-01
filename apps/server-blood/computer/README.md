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

## Waiting for a screen

| Input                                                                                   | State and transition                                                                                 |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Omitted timeout                                                                         | Default, ten seconds                                                                                 |
| Integer timeout in range                                                                | Requested(0–30000 ms). Invalid input fails before polling                                            |
| Remaining budget after reply margin is at least one second and below the requested wait | Default or Requested becomes Clamped(remaining milliseconds)                                         |
| Longer or very short remaining budget                                                   | Keep the original wait                                                                               |
| Text, role or both                                                                      | Text anywhere, Role on a line or Both on the same line. Empty or missing conditions fail             |
| Present or Absent                                                                       | Match the target or its absence. If requested, confirm the match with a screenshot                   |
| Wake                                                                                    | macOS awaits changes until the first failed request, then polls. Other systems poll from the start   |
| Match or deadline                                                                       | Return last screen. On timeout include the wait error and report a shortened budget only for Clamped |
