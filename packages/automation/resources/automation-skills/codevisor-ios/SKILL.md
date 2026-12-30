---
name: codevisor-ios
description: Use when the user wants to install or update a native iOS app on their own iPhone from a Codevisor chat using over-the-air distribution.
---

# Install on iPhone

Run these tools in a Codevisor project chat on the Mac with Xcode. Use the simulator tab for previews. Use `timeout_ms: 600000` for a build. If it continues as an execute job, wait for it and avoid starting a duplicate.

1. Check `await ios.status()` and `await ios.devices()`. The user needs a paid Apple Developer team in Xcode and an iPhone paired once. An offline phone must already be registered on the team. Never ask for credentials, certificates or a UDID.
2. Identify the shared scheme and relative .xcworkspace or .xcodeproj path in this checkout. Reuse a matching target. Otherwise call `await ios.request_setup({ project, scheme, teamId, deviceId })` with the identifiers from the status and devices calls. This validates the selection automatically. Resolve genuine ambiguity or missing setup before building.
3. For a requested install or update, run `const app = await ios.build(); return await ios.distribute({ buildId: app.buildId })` in the same execute call. For build-only requests stop after `ios.build()`. Keep the signing team and bundle ID for updates and increment the build number.
4. Tell the user to tap **Download** on the build card in Codevisor on their iPhone and confirm in iOS. In Codevisor on a Mac the card only points to the iPhone. The card appears automatically. Do not ask for approval or wait for an answer. The package stays on the Mac until Download is tapped. A card does not confirm installation.

## Builds from an agent you started

An agent's card appears only in its own chat, which the user may never open. Its `session.turn_ended` event lists each build that is ready to download. When the user is waiting for the build, show the card in your chat with the `buildId` from the event:

```js
;async () => ios.distribute({ buildId, machine })
```

Pass `machine` as the event's `machineId` when it has one, and leave it out otherwise. Then tell the user the build is ready in your chat.
