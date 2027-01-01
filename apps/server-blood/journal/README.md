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

## Saving journal events

| From     | Event                         | To and effect                                                     |
| -------- | ----------------------------- | ----------------------------------------------------------------- |
| Ready    | Gather and append succeeds    | Ready. Advance durability and stored size                         |
| Ready    | Append fails                  | Retrying with batch and one-second deadline. Report failure once  |
| Retrying | Events arrive before deadline | Append to the held batch. Preserve original deadline              |
| Retrying | Due and still failing         | Retrying with the combined batch and a fresh deadline             |
| Retrying | Append succeeds               | Ready. Report recovery and advance durability                     |
| Either   | Shutdown                      | Attempt one final append immediately, then save the mark and exit |

The keeper waits for the earliest pending mark or retry with the previous one-hour idle cap.

## Saving the journal confirmation

| From      | Event                                | To and effect                                                    |
| --------- | ------------------------------------ | ---------------------------------------------------------------- |
| Recovery  | Read confirmed and dropped sequences | Watching with the greater sequence                               |
| Watching  | Confirmation unchanged               | Keep watching                                                    |
| Watching  | Confirmation changed                 | Scheduled with the saved sequence and a deadline 200 ms away     |
| Scheduled | Another confirmation before deadline | Keep deadline and saved sequence                                 |
| Scheduled | Deadline reached                     | Write latest confirmation                                        |
| Either    | Shutdown                             | Write latest confirmation immediately                            |
| Either    | Write succeeds                       | Watching with new sequence. Drop confirmed files and update size |
| Either    | Write fails                          | Watching with previous sequence. No files dropped                |
