# Antigravity process and turn

| State                     | Event                  | Next                                             |
| ------------------------- | ---------------------- | ------------------------------------------------ |
| Dormant                   | Open or renew          | Starting with launch number and current options  |
| Starting                  | Option change          | Starting with changed options                    |
| Starting                  | Matching introduction  | Live with the launch's options status and client |
| Starting                  | Failure or forced stop | Dormant                                          |
| Live                      | Option change          | Live with changed options                        |
| Live with changed options | Next prompt            | Stop old client, Dormant, launch again           |
| Live                      | Exit or forced stop    | Dormant                                          |
| Live                      | Shutdown               | Closing with client retained for cleanup         |
| Closing                   | Exit                   | Closed                                           |
| Dormant or Starting       | Shutdown               | Closed                                           |
| Closing or Closed         | Queued prompt          | Return cancelled without starting a turn         |

Late introductions are closed. Events from another launch number are ignored.

| Turn                 | Event                                    | Next                                                         |
| -------------------- | ---------------------------------------- | ------------------------------------------------------------ |
| Idle                 | Admitted prompt                          | Active with a fresh ID, completion gate and reply channel    |
| Active or Cancelling | Cancel                                   | Interrupt if connected, Cancelling with a new attempt number |
| Cancelling           | Latest matching timeout                  | Stop process and complete as cancelled                       |
| Active or Cancelling | Result, launch failure, exit or shutdown | Idle, signal once and return the reason                      |

A cancellation overrides a later result. Shutdown cancels active work.
Only a matching turn ID and cancellation attempt can force a stop.
