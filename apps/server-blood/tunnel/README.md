# tunnel

## Tunnel path policy

| State or input                               | Next state                                                             |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| New gate                                     | Automatic                                                              |
| Prepare with no recognized override          | RelayOnly for app-managed machines, Automatic otherwise                |
| Prepare with auto, relay-only or direct-only | FixedAutomatic, FixedRelayOnly or FixedDirectOnly respectively         |
| Automatic or RelayOnly                       | Allow direct connections selects Automatic. Disallow selects RelayOnly |
| Any fixed policy                             | Ignore both requests. Only preparation changes the policy              |
