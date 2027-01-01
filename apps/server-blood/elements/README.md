## Browser snapshot references

| From                        | Event                       | To and effect                                                    |
| --------------------------- | --------------------------- | ---------------------------------------------------------------- |
| New tab or dropped snapshot | Lookup                      | NoSnapshot. Preserve the operation's missing snapshot diagnostic |
| Any                         | Capture or replace          | Replace all references for the snapshot key at once              |
| Current snapshot            | Lookup of absent name       | Stale. Use the existing stale target diagnostic                  |
| Current snapshot            | Registered in page session  | Found with PageNode. Use the page session and stored node        |
| Current snapshot            | Registered in child session | Found with FrameNode. Use the recorded session and node          |
| Any                         | Drop matching snapshots     | NoSnapshot                                                       |

Routing leaves the page unchanged without a snapshot and uses the page session for a stale name until resolution. Mixed sessions still fail before acting.
