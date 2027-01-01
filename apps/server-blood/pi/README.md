# pi

## Pi turn lifecycle

| State                | Input                                                                      | Next state and effect                                                                                                                       |
| -------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Idle                 | Prompt or compact                                                          | Active with a fresh ID and Prompt owning the completion channel                                                                             |
| Idle                 | Agent starts during a steering request                                     | Active with Steer, shown as user initiated                                                                                                  |
| Idle                 | Other agent start                                                          | Active with Agent                                                                                                                           |
| Idle                 | Cancel                                                                     | Stay idle and send the usual abort                                                                                                          |
| Active               | Steer                                                                      | Enqueue the request and count it until the reply. The count can outlive this turn                                                           |
| Active               | Cancel                                                                     | Cancelling. Send abort                                                                                                                      |
| Cancelling           | Cancel or steer                                                            | Repeat abort or decline the steer                                                                                                           |
| Active or Cancelling | Agent start or command reply for another ID                                | Ignore                                                                                                                                      |
| Active or Cancelling | New prompt                                                                 | Release the prior completion channel and start the new prompt                                                                               |
| Active or Cancelling | Normal prompt acceptance                                                   | Wait for settlement                                                                                                                         |
| Active or Cancelling | Settlement, compact reply, handled prompt, command refusal or process exit | Idle. Dismiss questions, report the end and notify the prompt owner. Cancellation suppresses assistant errors and expected compact refusals |
| Any                  | Close                                                                      | Release any outstanding turn                                                                                                                |
