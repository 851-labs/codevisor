# Runner event journal

## Journal delivery

| From                     | Event                                | To and effect                                            |
| ------------------------ | ------------------------------------ | -------------------------------------------------------- |
| New or recovered journal | Open keeper                          | AwaitingGreeting. Save updates but send none             |
| AwaitingGreeting         | Welcome and ready queued             | Sending. Wake keeper for durable backlog                 |
| Sending                  | Durable records and window available | Sending. Send in sequence, then release passed fences    |
| AwaitingGreeting         | Close                                | Closed. Wake for final save only                         |
| Sending                  | Close                                | Draining. Wake and let any current pass finish sending   |
| Closed or Draining       | Keeper exits loop                    | Final save of records and confirmation, no new send pass |
| Any                      | Repeated start or close              | No change                                                |
