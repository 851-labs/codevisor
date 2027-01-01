# muse

## Muse child sessions

| From                 | Event                                       | To and effect                                           |
| -------------------- | ------------------------------------------- | ------------------------------------------------------- |
| New or Settled       | Running observation                         | Following. Append to poll order                         |
| New                  | First observation already complete          | OneShot. Queue a read without joining periodic polling  |
| Following            | Parent drains                               | Queued. Request one read                                |
| Following            | Completion                                  | Finishing. Queue final read                             |
| Queued               | Completion                                  | Finishing. Reuse queued read                            |
| OneShot or Finishing | Running again                               | Queued. Keep the read and follow the child              |
| FinalRead            | Running again                               | Following. Retain position                              |
| Queued               | Read starts                                 | Following                                               |
| Finishing            | Read starts                                 | FinalRead. Keep parent waiting                          |
| OneShot              | Read starts                                 | Settled. Remain outside polling                         |
| Following            | Periodic read starts or succeeds            | Following                                               |
| Following            | Read fails                                  | Settled                                                 |
| Queued               | Older read fails                            | Finishing. Honor the outstanding read                   |
| Finishing            | Older read returns                          | Finishing. Keep final read outstanding                  |
| FinalRead            | Read returns or fails                       | Settled                                                 |
| Any observed child   | Page supplies cursor                        | Advance the current state's cursor                      |
| Any                  | Repeated observation or already queued read | Keep state and update parent attribution on observation |
| Any                  | Session closes                              | Forget children and close errand channel                |

Only Following, Queued, Finishing and FinalRead hold up the parent. The reader processes drain requests before the matching turn's finish errand.

## Muse turn lifecycle

| From                                          | Event                                     | To and effect                                                                         |
| --------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------- |
| Idle                                          | User prompt                               | Open with Starting target. Reserve the request and use its command ID until the reply |
| Any running phase                             | Replacement prompt                        | End previous turn and start a fresh user turn                                         |
| Idle                                          | Agent start                               | Open with Known or Anonymous target                                                   |
| Anonymous target                              | Start with ID                             | Known, retaining phase                                                                |
| Known or Starting target                      | Start notice                              | Retain target                                                                         |
| Starting target                               | Matching reply                            | Known using returned ID or provisional command                                        |
| Any other target or mismatched request        | Reply                                     | Ignore                                                                                |
| Open with ID                                  | Steer                                     | Send the expected ID. Leave phase unchanged                                           |
| Open without ID, Answered, Cancelling or Idle | Steer                                     | Decline                                                                               |
| Open                                          | Matching foreground completion            | Answered                                                                              |
| Answered or Cancelling                        | Foreground completion                     | Unchanged                                                                             |
| Any running phase                             | Cancel                                    | Cancelling. Enqueue interrupt against the current target before releasing the lock    |
| Idle                                          | Cancel                                    | No request                                                                            |
| Running phase                                 | Matching end or unqueue                   | Drain children then end if this is still the same local turn                          |
| Running phase                                 | Start refused, transport failure or close | End the affected turn                                                                 |
| Any turn ending                               | Settle questions and emit stop            | Idle. User turns notify the waiting prompt. Agent turns have no waiter                |

## Attaching Muse sessions

| From                   | Event                                       | To and effect                                                |
| ---------------------- | ------------------------------------------- | ------------------------------------------------------------ |
| New or resumed session | Begin                                       | Preparing with optional resume key and initial change number |
| Preparing or Refreshed | Start or resume returns                     | Record the actual session key                                |
| Any                    | Skills changed                              | Advance change number. Read skills asynchronously            |
| Any                    | Stale refresh or failed refresh             | Keep current list                                            |
| Preparing or Refreshed | Latest refresh succeeds                     | Refreshed with published revision and list. Emit update      |
| Preparing              | Opening skill read ends                     | Attached with the initial result, including absence          |
| Refreshed              | Opening read ends after a newer publication | Attached with newer published skills                         |
| Refreshed              | Opening read started after publication      | Attached with opening result                                 |
| Attached               | Latest refresh succeeds                     | Replace list and emit update                                 |
| Attached               | Incoming notice, request or process exit    | Wait for adoption before handling                            |
| Preparing or Refreshed | Same incoming events                        | Handle immediately                                           |
| Any                    | Session released                            | Release associated resources                                 |

## Muse terminal outcomes

| Input                                                        | Outcome                              | Wire effect                                     |
| ------------------------------------------------------------ | ------------------------------------ | ----------------------------------------------- |
| Replacement or non-failure end                               | Completed                            | No extra fields                                 |
| Cancelled terminal or shutdown                               | Cancelled                            | Cancelled reason                                |
| Failed terminal or refused request with authentication error | SignedOut                            | Authentication kind and existing sign-in detail |
| Other failure with quota                                     | Quota with detail and optional reset | Existing usage-limit fields                     |
| Other retryable failure                                      | Retryable with detail                | Include retryable flag                          |
| Other failure, refusal or process exit                       | Failed with detail                   | Include detail only                             |

Outcomes are fixed when received. A local cancellation still overrides the stop reason without removing accompanying details.
