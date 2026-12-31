# Mac behavior for the Blood client

Baseline [cd7dff35b](../../../apps/macos/Codevisor) and [shared Swift](../../../packages/swift). Each row is an ownership boundary. Size reflects independent workflows and recovery paths. S covers one surface, M a workflow with variants, L several interacting workflows, XL a subsystem. Dependencies name contracts to agree on early. Owners can work in parallel.

| Area                                          | Size | Depends on                                  |
| --------------------------------------------- | ---- | ------------------------------------------- |
| [Sidebar, workspaces and history](sidebar.md) | L    | Navigation sync, layouts, chat status, bots |
