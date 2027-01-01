## Grok goal status

| From        | Event                                                         | To and effect                                                                      |
| ----------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| New session | Initialize                                                    | Absent                                                                             |
| Any         | Valid new objective                                           | Active with new timestamps, optional budget and zero usage                         |
| Any present | Pause or resume                                               | Paused or Active. Preserve current progress and creation time, refresh update time |
| Absent      | Pause or resume                                               | Refuse without creating a goal                                                     |
| Any         | Clear command succeeds or cleared report arrives              | Absent. A report emits goalCleared                                                 |
| Any         | Active report                                                 | Active                                                                             |
| Any         | User, back-off, no-progress or doom-loop pause report         | Paused                                                                             |
| Any         | Infrastructure pause or blocked report                        | Blocked                                                                            |
| Any         | Budget limit report                                           | BudgetLimited                                                                      |
| Any         | Complete report                                               | Complete                                                                           |
| Any         | Unrecognized report or missing objective on a progress report | Ignore                                                                             |

A progress report replaces usage, objective, budget and activity, preserving creation time when known. Verification takes precedence over planning. Reports expose elapsed milliseconds in seconds. Goal status survives the end of the command that started it.
