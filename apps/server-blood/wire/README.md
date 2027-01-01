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
