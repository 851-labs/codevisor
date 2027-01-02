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

A tick at least a second late gives queued input another interval to arrive. Traffic while waiting for a pong also earns one more interval. Neither can extend the original deadline by more than the relay’s 60-second resume window.

A normal socket close without expiry uses its close code. Shutdown takes precedence over either outcome.

## Role membership and leases

| From                  | Input                                                | To and effect                                                                                                                                                                                                                                |
| --------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New role              | First reference                                      | Passive, watch off, holder Unknown                                                                                                                                                                                                           |
| Any                   | Watch                                                | Same state, remember watch. Advertise watch only when Passive                                                                                                                                                                                |
| Passive               | Run                                                  | Candidate, retain view and watch                                                                                                                                                                                                             |
| Any                   | Holder announcement                                  | Update the view to Vacant(version) or Assigned(device, version). Passive stays Passive. An unchanged local assignment keeps its lease or claims. Other assignments drop outstanding requests and leases, returning participants to Candidate |
| Candidate or Claiming | Run or announcement with local holder on a live link | Claiming, send a renewal with a fresh sequence and record send time                                                                                                                                                                          |
| Claiming or Leased    | Matching grant                                       | Leased until send time plus duration less 2 seconds. Schedule renewal 10 seconds after send. Discard answered and older requests                                                                                                             |
| Any                   | Unknown, stale or mismatched grant                   | No change                                                                                                                                                                                                                                    |
| Leased                | Renewal due while attached or link reattaches        | Stay Leased and request renewal. Scheduled renewals advance the timer by 10 seconds                                                                                                                                                          |
| Leased                | Expiry                                               | Claiming if a renewal is outstanding, otherwise Candidate. Readers stop reporting held at the deadline                                                                                                                                       |
| Any                   | Denial                                               | Release that version. Matching participants return to Candidate                                                                                                                                                                              |
| Any                   | Detach                                               | Forget requests. Claiming returns to Candidate. Existing leases retain their deadlines                                                                                                                                                       |
| Any                   | Leave                                                | Passive, restore any watch and release a held version                                                                                                                                                                                        |

## Membership and relay connection

| From                    | Input                             | To and effect                                                       |
| ----------------------- | --------------------------------- | ------------------------------------------------------------------- |
| Away, Joining or Member | Begin join                        | Joining(new generation). Close any old socket and drop its channels |
| Joining                 | Matching setup completes          | Member with identity, relay resources and Dialing(Initial)          |
| Any                     | Stale completion or worker update | Reject and release incoming resources                               |
| Any                     | Leave or shutdown                 | Away(new generation), close any socket and drop channels            |
| Dialing                 | Open socket                       | Greeting with the socket and the same visible standing              |
| Greeting                | Welcome                           | Connected, allow control messages and publish the machine list      |
| Connected               | Further welcome or presence       | Stay Connected and refresh the list                                 |
| Any attempt             | Loss                              | Dialing(Retry), release the socket and back off                     |
| Any attempt             | Credential refused                | Dialing(Recheck), report revoked and retry after five minutes       |
| Any attempt             | Unsupported protocol              | Unsupported, release the socket and stop                            |
| Any attempt             | Stop                              | End worker. Leave owns socket cleanup                               |

Initial, Retry and Recheck display connecting, reconnecting and revoked respectively, including during the greeting. Only a member owns a machine list, retained across retries.

## Two computers with one identity

A copy of the data folder on another computer has the same device, the same key and the same server ID. The relay lets in whoever connects last and closes the other connection with 4003.

| From      | Input                                                     | To and effect                                                                     |
| --------- | --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Alone     | Closed with 4003                                          | Alone, try again as after any loss. From the second time within a minute in doubt |
| Alone     | Closed with 4003 for the third time within a minute       | Contested. Wait 30 seconds, and tell the apps                                     |
| Contested | Closed with 4003                                          | Contested. Wait twice as long as before, up to ten minutes                        |
| Contested | Connected for 15 minutes, longer than the other one waits | Alone, and tell the apps                                                          |
| Contested | A machine joins the account that this one has added       | Alone, and tell the apps. The other one has become a computer of its own          |

While contested or in doubt, what comes from outside and changes something gets 503, as from a server that starts. It can be meant for the other computer, and whoever asks tries again. Reading goes on. `/v1/info` has the feature `shared-identity-v1`, and `/v1/cloud` says `sharedIdentity` then.

## Data from another computer

A Mac and a Windows PC have an ID of their own, and a mark made from it is kept with the data (`boot/identity.blood`). When the server opens its data and the mark is of another computer, the data was copied. Linux has no such ID, so nothing happens there.

| Found at the start                    | What the server does                                                                                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No ID of the computer                 | Nothing                                                                                                                                                               |
| No mark yet                           | Write it. Nobody can say whether the data was copied before                                                                                                           |
| The mark of this computer             | Nothing                                                                                                                                                               |
| The mark of another computer          | Put `cloud.json` aside as `cloud-brought.json`, remove the key for direct connections, and give the data a new server ID and mark in one transaction. Then join again |
| The same, but `cloud.json` can't move | Keep everything as it is until the next start                                                                                                                         |

| `cloud-brought.json` | Input                                  | Next                                                                                       |
| -------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------ |
| Usable               | The cloud gives an invite and takes it | Gone. This computer is a machine of its own, and the other one keeps its entry and its key |
| Usable               | No answer, or any other trouble        | Usable, try again after 5 seconds, then less and less often, up to every 5 minutes         |
| Usable               | The cloud refuses the sign-in          | Refused. `/v1/cloud` says `needsSignIn: "copied"`                                          |
| Usable or Refused    | Somebody signs in on this computer     | Gone                                                                                       |
