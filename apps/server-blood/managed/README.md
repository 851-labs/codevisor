# Pushed branch checks

| State        | Event              | Next state                                                |
| ------------ | ------------------ | --------------------------------------------------------- |
| Idle         | Busy               | Scheduled busy in 10 s                                    |
| Scheduled    | Goes quiet         | Scheduled quiet in 500 ms                                 |
| Scheduled    | Becomes busy       | Scheduled busy with the same deadline                     |
| Scheduled    | Deadline reached   | Saving with current activity                              |
| Saving quiet | Becomes busy       | Saving busy                                               |
| Saving busy  | Goes quiet         | SavingAgain quiet                                         |
| SavingAgain  | Activity changes   | SavingAgain with new activity                             |
| SavingAgain  | Success or failure | Scheduled in 500 ms with current activity                 |
| Saving       | Success            | Idle if quiet, otherwise scheduled busy in 10 s           |
| Saving       | Failure            | Scheduled with backoff, or idle after three quiet retries |

Repeated activity and early polls leave deadlines alone. Only scheduled checks can start.
Every failure increments the streak. Retries wait 10, 20, 40, then at most 60 seconds.
Success clears the streak and updates the remembered branch only when a push was saved.
