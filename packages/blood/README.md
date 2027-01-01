# Packages in Blood

What the client in `apps/client` and other programs in Blood share. All of it is one workspace with the client, `workspace.blood` at the root of the repository, so a change here and what uses it are checked and shipped together.

| Folder | What it is |
| --- | --- |
| `ui`, `abi` | The engine: layout, text, input, motion, accessibility, and the window of each platform |
| `kit` | Our controls, colors, sizes and icons |
| `text`, `text_rules`, `terminal`, `charts` | Markdown and highlighting, small rules about text, the screen of a terminal, charts |
| `api` | The server's API: a type for each schema, a function for each call, and a server for tests in `api/testing` |
| `core`, `worker`, `window_wake` | Work in the background, and how its answers get to the window |
| `codevisor_mark` | Codevisor’s mark as a symbol |
| `login_item` | Whether the system opens the app when the person logs in |
| `dev_tools` | Runs, drives, captures and measures an app without a window |
| `random_tests`, `appkit` | Only for tests |
| `tools`, `scripts` | What `./b` does |
| `docs` | [STRUCTURE](docs/STRUCTURE.md), [SERVICES](docs/SERVICES.md), [DESIGN](docs/DESIGN.md), [TOOLS](docs/TOOLS.md), [ENGINE](docs/ENGINE.md) |

## Sharing a package

A folder here with a `package.blood` is a package, and its name is its path: `packages/blood/api` is `api`, and `packages/blood/api/live` is `api.live`. The client names it in its `deps`, and nothing else needs a line. What client and server both need, such as the messages between them, goes here. What only one of them needs stays with that one.

The Blood server in `apps/server-blood` belongs to the same workspace. It uses `relay_wire` for the binary messages over the relay and direct paths. Run its checks through `node apps/server-blood/dev.mjs check .` so its own rules are checked too.

## Following Miso and Blood

The packages that `upstream.json` names come from [Miso](https://github.com/851-labs/miso), and `ui` and `abi` from [Blood](https://github.com/anomalyco/blood) before that. We take their newer versions, so:

- Keep changes there small, and make them where both would want them. What is only about Codevisor goes into the client, or into a package of our own.
- `./b upstream status` lists what we changed. `./b upstream merge COMMIT` brings in a newer Miso. See [ENGINE](docs/ENGINE.md).
- Nothing here is ever pushed to Miso.

Their licenses are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The app has to show them too.
