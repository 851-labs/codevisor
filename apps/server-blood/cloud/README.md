# Cloud

## Relay heartbeat

| From                 | Input                    | To and effect                                                                  |
| -------------------- | ------------------------ | ------------------------------------------------------------------------------ |
| New socket           | Send hello               | AwaitingWelcome with a 15-second deadline                                      |
| AwaitingWelcome      | Pong                     | Stay until welcome or timeout                                                  |
| AwaitingWelcome      | Welcome                  | Idle, schedule a ping in 30 seconds                                            |
| Idle                 | Welcome or pong          | Keep the current schedule                                                      |
| Idle                 | Ping due                 | AwaitingPong with a 10-second deadline, send one ping                          |
| AwaitingPong         | Pong or welcome          | Idle, schedule a ping in 30 seconds                                            |
| Either waiting state | Deadline reached on tick | Expired(Handshake or Heartbeat), cut the socket and report the timeout on exit |
| Any live state       | Early tick               | No change                                                                      |
| Expired              | Any                      | No change. A replacement socket starts fresh                                   |

A normal socket close without expiry uses its close code. Shutdown takes precedence over either outcome.
