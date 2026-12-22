# Standalone Linux runner

The Linux builds produce an internal `codevisor-runner-linux-<arch>` artifact for x64 and arm64. Managed sandbox installation still uses the full server.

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

This path is experimental. Managed project setup, harness sign-in, attachments and the full app navigation flow still need the server. A steering request queues the message if a turn is active.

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
