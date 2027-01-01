## Harness commands

| From            | Event                                           | To and effect                                                                                           |
| --------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Install method  | Select                                          | Install carrying the method ID                                                                          |
| Updater         | Self update                                     | Update with optional target and no method                                                               |
| Updater         | Reinstall or replace package                    | Update with method and optional target                                                                  |
| Removal plan    | Select                                          | Uninstall carrying the path to verify                                                                   |
| Any             | Open refused                                    | Return conflict without allocating a terminal                                                           |
| Any             | Open                                            | Register a terminal, publish phase and public fields and run directly or hand the command to the worker |
| Any             | Timeout, failed command or verification failure | Publish failed with the original phase, diagnostic, terminal and any public tags                        |
| Install         | Command succeeds                                | Refresh, check again and finish setup                                                                   |
| Update          | Command succeeds                                | Refresh, wait for a specified version if present, check again, record verified version and finish setup |
| Uninstall       | Command succeeds                                | Confirm removal before refresh and check. Skip setup                                                    |
| Any             | Verification succeeds                           | Clear the public operation                                                                              |
| Worker finishes | Release                                         | Release install gate or uninstall reservation as applicable                                             |

Only the internal worker message carries the removal path. Phase names, terminal events and method and version fields are unchanged.
