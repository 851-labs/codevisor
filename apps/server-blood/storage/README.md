# storage

## Storage move

| State                 | Input                                  | Next state and effect                                       |
| --------------------- | -------------------------------------- | ----------------------------------------------------------- |
| Idle or Failed        | Claim move                             | Copying with record and zero progress                       |
| Idle or Failed        | Resume after destination was installed | Cleaning                                                    |
| Copying               | Measure or copy                        | Update total or copied bytes                                |
| Copying               | Cancel                                 | Cancelling with progress and a ticket. Keep showing copying |
| Cancelling            | Cancel again                           | Wait on the same ticket                                     |
| Cancelling            | Attempt to switch                      | Reject switch, discard the incoming copy and return to Idle |
| Copying               | Ready to pause chats                   | Switching. Hold chats until cleanup or failure              |
| Switching             | Destination installed                  | Cleaning                                                    |
| Switching or Cleaning | Cancel                                 | Reject with 409                                             |
| Cleaning              | Finish                                 | Idle on success or Failed with cleanup error                |
| Copying or Switching  | Failure before arrival                 | Discard incoming copy and report Failed                     |
| Claimed               | Worker launch refused                  | Failed unless cancellation already won                      |
| Idle or Failed        | Cancel                                 | No change                                                   |

Concurrent claims fail while moving. Shutdown preserves the existing recovery journal for interrupted work. An old cancellation waiter only follows its own ticket.
