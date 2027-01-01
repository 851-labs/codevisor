# tunnel

## Tunnel path policy

| State or input                               | Next state                                                             |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| New gate                                     | Automatic                                                              |
| Prepare with no recognized override          | RelayOnly for app-managed machines, Automatic otherwise                |
| Prepare with auto, relay-only or direct-only | FixedAutomatic, FixedRelayOnly or FixedDirectOnly respectively         |
| Automatic or RelayOnly                       | Allow direct connections selects Automatic. Disallow selects RelayOnly |
| Any fixed policy                             | Ignore both requests. Only preparation changes the policy              |

## Tunnel listener

| State  | Input                           | Next state and effect                                          |
| ------ | ------------------------------- | -------------------------------------------------------------- |
| Closed | Bind succeeds                   | Open with endpoint, binding and Pending address                |
| Open   | Same binding requested          | Keep the listener. Republish only a Known address              |
| Open   | Replacement binds               | Close the old endpoint. Start the new one with Pending address |
| Either | Bind fails                      | Preserve the current listener                                  |
| Open   | Prepare                         | Clear the address and remembered home relay                    |
| Open   | Address from current endpoint   | Known. Remember the most recent nonempty relay and log changes |
| Either | Address from retired endpoint   | Discard and end that watcher                                   |
| Either | Shut down or no listener wanted | Closed. Forget the address and close any open endpoint         |
