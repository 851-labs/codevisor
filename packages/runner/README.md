# Standalone Linux runner

The Linux builds produce `codevisor-runner-linux-<arch>` artifacts for x64 and arm64.

## Managed provisioning

The alpha release publishes the runner archives and checksums alongside the server. Stable promotion publishes the same bytes at the stable version's URL. Cloud requires a matching `runnerArchiveBaseURL` and `runnerProtocol: 1` in the requested channel's server manifest. Both Linux core archives must declare protocol 1, which includes the native client's info and health checks. Older releases use the full server. Cloud pins the download URL for recovery and advances it after a successful update.

Updates groups running sandboxes by provider. Cloud stages and verifies a compatible release before stopping the runner. Active Codex chats resume their interrupted turns on the same device, and queued prompts stay in Cloud. Older runners without pause support can update when idle. If the replacement fails to connect, the sandbox restarts the previous runner.

Codevisor Cloud uses the same runner across Linux sandbox providers, including those that can't preinstall the full server. Start a new sandbox from the native composer with Codex selected, a synced Codex sign-in, and a GitHub HTTPS repository or scratch project. Other starts keep their existing setup. No app setting is needed.

Cloud passes a single-use invite over standard input. After redemption, the joining machine receives its project, the sandbox chat key, a reference to the selected Codex account, and a GitHub token for cloning if one is available. The runner fetches Codex tokens on demand. Cloud keeps the chat key encrypted with the other sandbox secrets.

During an active chat the managed runner checks the Git branch, commit and working tree. It waits 10 seconds between checks and checks again when the last turn ends. Changes trigger an encrypted checkpoint in Cloud. The checks use a temporary Git index and leave staged files alone. Cloud also checks for completed chat activity on its maintenance cycle and saves a fresh copy before explicit destruction.

After machine loss, a trusted device shares the latest archive with the replacement. Unpushed work is limited to a 32 MiB Git bundle. Ignored files, edits after the last successful checkpoint and the distinction between staged and unstaged changes do not survive machine loss. If no checkpoint exists, a replacement can recover chat history and a fresh checkout.

Extract the core archive into a clean directory. Use a single build and architecture for all archives. Check each archive against its adjacent SHA-256 file before extracting.

| Archive                                      | When to extract it into the same directory                                   |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| `codevisor-runner-linux-<arch>.tar.gz`       | Always. Includes the chat runner, file and Git routes, and terminal support. |
| `codevisor-runner-node-linux-<arch>.tar.gz`  | Unless the image already has Node 24 on PATH.                                |
| `codevisor-runner-net-linux-<arch>.tar.gz`   | For connections from macOS and iOS over the native tunnel.                   |
| `codevisor-runner-media-linux-<arch>.tar.gz` | For image, video and PDF previews.                                           |

Use a glibc Linux image. Install the chosen agent CLI separately. Start `bin/codevisor-runner --data-dir "$data"` with the CLI on PATH and a private, writable data directory. Provision `runner.json` there at launch using [StandaloneConfig](src/standalone/standalone-config.ts). Keep credentials and chat keys out of the image.

## Native chat

With the network archive installed, the Swift client can open a session, send text, stream and replay events, page through history, mark messages read, cancel and answer questions. Open a new session with a project whose folder is already on the sandbox. The first prompt launches the agent. Cloud stores the session metadata and transcript encrypted with the chat key.

This path is experimental. The managed runner exposes one project and Codex. Attachments and full app navigation still need the server. A steering request queues the message if a turn is active.

To reopen a native chat on a replacement, provision the same chat key and checkout path with fresh machine credentials. Cloud verifies the managed replacement and retirement of the previous machine on open. A new chat key cannot read the old transcript.

## Recovering a chat

Cloud stores the encrypted transcript and launch settings for chats created through `POST /api/chats`. A restart reuses the local agent session when available. After disk loss, the next prompt starts a new session with a recap of the most recent user and assistant messages. The recap stays out of the visible transcript. It uses up to 50 messages and a 24,000-character text budget.

When Cloud replaces a managed sandbox, send the next prompt to the same chat ID. Cloud checks the old machine's credential has been revoked and wraps the chat key for the replacement. The replacement keeps only the wrapped key on disk. Its checkout must be available at the original path.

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
