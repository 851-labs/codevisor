# tasks

## Command stop timing

| State                | Input                                  | Next state and effect                                                                                           |
| -------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Following            | Stop, caller gives up or app closes    | Stopping. Record time and signal the group once                                                                 |
| Following            | Deadline reached                       | Request stop, send the initial signal and record TimedOut at that time                                          |
| Stopping             | Deadline reached                       | TimedOut. Keep the original stop time                                                                           |
| Stopping or TimedOut | Two seconds after the original request | Force remaining group members to exit                                                                           |
| Any                  | Child exits                            | If stopping, allow remaining group members the rest of the same grace period. Return timedOut only for TimedOut |

## Command lifetime

| State             | Input                            | Next state and effect                             |
| ----------------- | -------------------------------- | ------------------------------------------------- |
| Absent            | Start                            | Running, publish the background task if requested |
| Running           | Stop, timeout or caller gives up | Stopping, still shown as running                  |
| Stopping          | Repeated stop                    | Remain Stopping                                   |
| Running           | Child finishes or launch fails   | Exited with completion time and optional code     |
| Stopping          | Child finishes or launch fails   | Stopped with completion time and optional code    |
| Exited or Stopped | Stop or duplicate completion     | Preserve the first result                         |

Both terminal states update activity, publish completion for background callers and count toward the finished task retention limit. A missing exit code is null on completion and omitted while running.
