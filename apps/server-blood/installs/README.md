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

## Harness installation lifecycle

| From                        | Event                                       | To and effect                                                                    |
| --------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| Idle or Failed              | Plan removal                                | PlanningRemoval. Keep previous failure visible and hold prompts                  |
| PlanningRemoval             | Plan unavailable                            | Restore prior failure or Idle. Release prompts                                   |
| PlanningRemoval             | Discovery fails                             | Failed with removal diagnostic                                                   |
| Idle or Failed              | Prepare update                              | Prepared with time and optional version. Announce updating                       |
| Prepared                    | Cancel                                      | Idle                                                                             |
| Prepared                    | Apply                                       | Applying. Announce idle while retaining the reservation and target               |
| Applying                    | Source unavailable                          | Failed with update diagnostic and prepared target                                |
| Idle or Failed, or Applying | Direct or prepared bundle swap respectively | Swapping with time and optional target                                           |
| Idle or Failed              | Start install                               | Starting with install method and previous failure if any. Hold prompts           |
| Applying                    | Start update                                | Starting with update command metadata                                            |
| PlanningRemoval             | Start removal                               | Starting with verified removal path and any previous failure                     |
| Starting                    | Terminal registered                         | Running with action, time and terminal                                           |
| Running or Swapping         | Finish                                      | Idle on success or Failed with action-specific details. Release applicable gates |
| Idle or Failed              | Pending setup requires display              | SettingUp. Remember any prior failure                                            |
| SettingUp                   | Finish                                      | Restore prior state on success or report update failure                          |
| Failed                      | Dismiss                                     | Idle                                                                             |
| Idle                        | Recall a failed install of an earlier run   | Failed with its diagnostic                                                       |
| Any                         | Inapplicable event                          | Leave state unchanged                                                            |

The board holds one lifecycle per harness. Claims, failure dismissal and completion each check and change it under the same mutex. Terminal registration and public announcements happen outside the mutex. A per-harness lane keeps published transitions in order.

### An install that failed

The setting `failed-installs` of the machine keeps each one with its diagnostic, so it outlives the process. Node's server reads and writes the same. Without a reason the sync doesn't start it again, as an installer can be a large download that fails the same way each time.

| Event                                    | Effect                                                                                         |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Somebody installs it or sends a message  | Starts. A success forgets the failure                                                          |
| The wish for it goes, or it is installed | Forgotten                                                                                      |
| A newer version than at the failure      | Forgotten, and the sync installs it. Once for each version, as the next failure keeps that one |
| No connection was the reason             | The sync tries again after 5, 15, 60 and 180 minutes, and then every 6 hours                   |
| Check for updates                        | Clears failed updates and removals, and leaves this one                                        |

## Chats waiting on harness operations

| From                         | Event                           | To and effect                                  |
| ---------------------------- | ------------------------------- | ---------------------------------------------- |
| Free                         | Hold                            | Held with harness. Publish waiting             |
| SkipOnce                     | Hold                            | HeldAfterFailure with harness. Publish waiting |
| Either held state            | Repeated hold                   | Unchanged. Republish queue only                |
| Held                         | Matching release                | Free. Publish released and schedule drain      |
| HeldAfterFailure             | Matching release                | SkipOnce. Publish released and schedule drain  |
| Either held state            | Matching failed install         | SkipOnce. Publish released and schedule drain  |
| SkipOnce or HeldAfterFailure | Check for automatic install     | Free or Held respectively. Skip this attempt   |
| Free or Held                 | Check for automatic install     | Unchanged. Check if installation is needed     |
| Any                          | Release without matching holder | Unchanged                                      |

## Background installation work

| From                 | Event                       | To and effect                                                                     |
| -------------------- | --------------------------- | --------------------------------------------------------------------------------- |
| Registered terminal  | Submit                      | Command carrying operation and terminal                                           |
| Direct bundle update | Submit                      | Bundle carrying swap                                                              |
| Command              | Launch succeeds             | Run, verify and finish the operation. Release applicable gates                    |
| Bundle               | Launch succeeds             | Swap, verify and finish                                                           |
| Command              | Launch refused              | Close the terminal without an exit code, publish failed and release waiting chats |
| Bundle               | Launch refused              | Publish failed with the target version                                            |
| Either               | Worker ends or launch fails | Release its app reference once                                                    |

The worker now receives its typed payload directly. The old internal JSON packers, their decoders and the two generic dispatch cases are gone. Public lifecycle and terminal fields remain unchanged.
