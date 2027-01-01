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
