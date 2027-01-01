## Socket poll outcomes

| From     | Event                                    | Result                                                                           |
| -------- | ---------------------------------------- | -------------------------------------------------------------------------------- |
| Poll     | Interrupted Unix call                    | Repeat with the same timeout                                                     |
| Poll     | Other Unix error or Windows wait failure | Failed                                                                           |
| Poll     | No descriptors ready                     | TimedOut                                                                         |
| Poll     | One or more ready descriptors            | Ready with count, preserving per-descriptor events                               |
| TimedOut | Windows tunnel still connected           | Poll again for the next stop check                                               |
| Failed   | Windows tunnel                           | End the tunnel                                                                   |
| Any      | Other callers                            | Continue a transfer only on Ready. Listening loops retry when no socket is ready |

## Socket wait limits

| From               | Event                                     | Result                                                                                                   |
| ------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| HTTP tunnel        | Either direction open                     | Indefinite. A watched Windows tunnel continues checking for a stop                                       |
| HTTP tunnel        | Neither side open in the timeout selector | Timed for two seconds. Unreachable in the current loop, which half-closes an empty direction immediately |
| HTTP tunnel        | Both directions shut                      | Exit without polling                                                                                     |
| Managed activation | Wait for pause response                   | Indefinite                                                                                               |
| VNC                | Wait for input                            | Indefinite                                                                                               |
| VNC                | Wait for output                           | Timed for ten seconds                                                                                    |
| Other finite call  | Start                                     | Timed with the supplied milliseconds                                                                     |
| Indefinite         | Platform adapter                          | Pass no deadline on Windows and the native indefinite timeout to Unix poll                               |
| Timed              | Platform adapter                          | Convert to nanoseconds on Windows and retain milliseconds on Unix                                        |
| Either             | Ready, failure or finite timeout          | Return the existing poll outcome                                                                         |
