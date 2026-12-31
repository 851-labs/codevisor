# Managed Linux runner

The Linux builds produce `codevisor-runner-linux-<arch>` artifacts for x64 and arm64.

## Managed provisioning

The alpha release publishes the runner archives and checksums alongside the server. Stable promotion publishes the same bytes at the stable version's URL. Cloud requires a matching `runnerArchiveBaseURL` and `runnerProtocol: 1` in the requested channel's server manifest. Both Linux core archives must declare protocol 1, which includes the native client's info and health checks. Older releases use the full server. Cloud pins the download URL for recovery and advances it after a successful update.

Updates groups running sandboxes by provider. Cloud stages and verifies a compatible release before stopping the runner. Active Codex and Claude Code chats resume their interrupted turns on the same device, and queued prompts stay in Cloud. Older runners without pause support can update when idle. If the replacement fails to connect, the sandbox restarts the previous runner.

Managed Linux sandboxes run the Codevisor server with a Cloud-owned workspace. Cloud stores the machine assignment, encrypted conversation, pending prompts and renewable credentials. The worker runs the agent, bundled plugins, terminals and checkout services. A signed-in client can configure a sandbox and start a conversation without a personal server online.

Choose a Codex or Claude Code sign-in and a sandbox profile in the native app. Start with a GitHub HTTPS repository or a scratch project. Cloud pins the selected harness and account to the workspace. Existing installations default to Codex. A release advertises `managedServer: true` when both Linux core archives contain the managed server entry. Claude Code requires this capability.

Cloud passes a single-use invite over standard input. After redemption, the joining machine receives its project, the sandbox chat key, a reference to the selected harness account, and a GitHub token for cloning if one is available. The runner fetches access tokens on demand. Cloud keeps the chat key encrypted with the other sandbox secrets.

For later fetches and pushes, the runner configures a Git credential helper on the managed checkout. It asks Cloud for the synced GitHub sign-in when Git requests credentials for the assigned repository. Existing checkouts get the helper when the updated runner starts.

Git is the source for a replacement checkout. The runner checks the current branch during live turns and when the last turn ends. It sends Cloud only the branch name when it finds a corresponding remote-tracking ref on `origin`. It never pushes work automatically. Local commits, edits, untracked files and private agent session files stay on the sandbox disk.

A replacement clones the repository and checks out the last reported branch from `origin`. If that branch is missing it tries the workspace branch (`codevisor/<project ID>`), then uses the repository's default branch as the starting point. A scratch project without a repository starts empty. Push work to the project remote before releasing a sandbox.

Extract the core archive into a clean directory. Use a single build and architecture for all archives. Check each archive against its adjacent SHA-256 file before extracting.

| Archive                                      | When to extract it into the same directory                             |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| `codevisor-runner-linux-<arch>.tar.gz`       | Always. Includes the server, workspace migrations and bundled plugins. |
| `codevisor-runner-node-linux-<arch>.tar.gz`  | Unless the image already has Node 24 on PATH.                          |
| `codevisor-runner-net-linux-<arch>.tar.gz`   | For connections from macOS and iOS over the native tunnel.             |
| `codevisor-runner-media-linux-<arch>.tar.gz` | For image, video and PDF previews.                                     |

Use a glibc Linux image. Install the chosen agent CLI separately. Start `bin/codevisor-runner --data-dir "$data"` with the CLI on PATH and a private, writable data directory. Provision `runner.json` there at launch using [StandaloneConfig](src/standalone/standalone-config.ts). Keep credentials and chat keys out of the image.

## Native chat

With the network archive installed, the Swift client can open a session, send text, stream and replay events, page through history, mark messages read, cancel and answer questions. Open a new session with a project whose folder is already on the sandbox. The first prompt launches the agent. Cloud stores the session metadata and transcript encrypted with the chat key.

The managed runner starts new chats with the pinned harness in one project. A live steering request or Send Now targets the active turn. Cloud keeps the message until the agent accepts it. If the agent declines, the turn changes, or the runner disconnects before delivery, the message remains queued. Older runners without steering support still use the queue.

Managed installs and updates include the media archive. The runner saves generated images, inline tool images, and supported files linked from the checkout, `/mnt/data`, or `/tmp`. It uploads encrypted originals and previews separately. Transcript pages contain file references. The native client loads and caches previews on demand. Agent prompts and explicit file requests can retrieve the originals. Older `sandbox:/mnt/data/` links need the source file on the machine.

The runner tracks the checkout at the start of each prompt so Last Turn excludes edits already present. The native client can also manage plans, goals and unread state, rename the workspace, view usage limits and machine stats, and fork Codex chats.

## Agent tools and integrations

Deploy the Cloud routes before updating managed runners. Codex and Claude Code receive the Codevisor `skills` and `execute` tools when a chat starts or resumes. The core archive includes the built-in guides and the QuickJS runtime. Cloud supplies saved skills and the enabled, synced plugin catalog.

Use `plugins.search` to find a plugin and `plugins.describe` to inspect its tools. Cloud handles calls and credential refresh for public HTTPS MCP servers such as Fal, even when every paired desktop is offline. Plugins that run a local process or require a machine's account integration need an online paired machine. A plugin without a usable connection reports its status in the catalog.

Agents can run shell commands, manage tasks, work with files and inspect chats across paired machines. The receiving runner checks the calling machine against account presence. For desktop automation, target a paired machine with that capability.

The Feed switch is shared through Cloud. While it's on, agents here get the `feed` tools and the `codevisor-feed` guide, posts travel between this machine and your paired ones, and a mention or reply is steered into the agent's chat. A changed switch can take up to 30 seconds to reach a running sandbox.

## Subagents

Codex and Claude Code can both delegate to either harness. The runner reuses an installed Claude CLI or installs it on first use. Cloud pins the selected synced account to the child chat. If the account is missing, connect the requested harness and sync its sign-in, then retry.

The default `shared` checkout includes uncommitted changes. Choose `worktree` for a separate branch based on HEAD. To preserve that work across machine replacement, commit and push the returned branch to `origin`. The replacement uses that branch if available.

Each agent can list its children, send follow-ups, check status and wait for a reply. Each child has its own encrypted chat in the workspace. The chats move to the replacement before they resume.

## Recovering a chat

Codevisor Cloud keeps the project identity, branch and chat key encrypted separately from the sandbox assignment. Cloud stores chat transcripts and launch settings. Messages and tool output can contain code. The runner does not upload the working tree, Git bundles or raw Codex rollout files. Restoring an older device-sealed archive still requires a trusted device.

When the provider reports a missing machine and the old runner is offline, Cloud replaces it during maintenance for live chats or on wake for idle workspaces. Cloud revokes the old credential and reconnects the same chat IDs. A lost turn is marked interrupted. Queued prompts can continue without replaying that turn.

Waking with an intact disk reuses the local Codex session. On a fresh disk the next prompt starts a new agent session with a recap from Cloud of up to 50 recent messages and 24,000 characters. The recap stays out of the visible transcript.

For a manual move between independently provisioned runners, supply the same chat key to the target. Once it connects to Cloud, send an authenticated `POST /api/chats/:chatId/transfer` with the chat key header and this JSON body.

```json
{
  "fromDeviceId": "original-machine",
  "deviceId": "replacement-machine",
  "cwd": "/home/codevisor/work"
}
```

Omit `cwd` to keep the original path. Use the same chat ID for subsequent prompts. A registered runner must finish or stop its turn before transfer. If its credential has been removed, Cloud marks the lost turn interrupted and dispatches the next queued prompt. It never replays the interrupted prompt automatically.

Recovery needs the saved launch settings. Earlier chats without those settings can still resume on disk. Files, private agent session data, and events that never reached Cloud are outside the recap.

## Building locally

To build locally on the target architecture, run the server archive build first, then run the following from the repo root.

```sh
target=$(scripts/release/detect-target.sh)
node scripts/release/build-runner-archive.mjs "dist/release/work/server-$target/runtime" dist/runner
```
