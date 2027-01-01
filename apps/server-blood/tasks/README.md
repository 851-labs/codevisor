# tasks

## Command stop timing

| State                | Input                                  | Next state and effect                                                                                           |
| -------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Following            | Stop, caller gives up or app closes    | Stopping. Record time and signal the group once                                                                 |
| Following            | Deadline reached                       | Request stop, send the initial signal and record TimedOut at that time                                          |
| Stopping             | Deadline reached                       | TimedOut. Keep the original stop time                                                                           |
| Stopping or TimedOut | Two seconds after the original request | Force remaining group members to exit                                                                           |
| Any                  | Child exits                            | If stopping, allow remaining group members the rest of the same grace period. Return timedOut only for TimedOut |
