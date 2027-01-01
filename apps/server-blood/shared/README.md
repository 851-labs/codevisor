# shared

## Shared account probe

| Input                            | Standing                         | Effect                                      |
| -------------------------------- | -------------------------------- | ------------------------------------------- |
| Login pending                    | Checking                         | Keep method, clear detail, allow login only |
| Successful lookup                | Authenticated with method        | Clear detail, allow login and logout        |
| Failed lookup with credential    | Expired with explanation         | Show OAuth and allow login only             |
| Failed lookup without credential | Unauthenticated with explanation | Show OAuth and allow login only             |

Any new probe can replace the prior standing. Disabled sharing, capture in progress or an unrelated account skips the probe. The public sharing view omits empty detail. Persisting a probe clears stale detail explicitly. The row update supplies the check time for a pending login.
