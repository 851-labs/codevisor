# Pictures of the Swift Mac app

What the new client is compared with. `apps/client/docs/REFERENCE.md` says how to compare, this file how the pictures are made.

```sh
bun run build:macos
bun scripts/reference/capture.mjs chat-done --appearance light   # pictures go to tmp/reference/pictures
bun scripts/reference/publish.mjs                                # adds them to the branch swift-reference
```

- `world.mjs`, `records.mjs` and `transcripts.mjs` are the made-up machines, projects and chats, the same as in `apps/client/samples`. `server.mjs` answers the app from them, and the script prints each request it has no answer for. Use made-up names only: the pictures are public.
- `scenes.mjs` lists the pictures as tours. One start of the app goes through a tour and takes a picture at each stop.
- The app is a debug build with `CODEVISOR_REFERENCE` set (`apps/macos/Codevisor/PreviewContent/Reference`). It has its own home folder and stores nothing. Its window stays behind all others, never takes the keyboard, and looks as if it were in front.
- `stage.swift` presses controls through Accessibility and takes the picture with ScreenCaptureKit, over a plain grey wallpaper. Windows take no tint from the real one. The terminal needs both permissions.
- Take them on macOS 27. Glass looks different on 26. An app that another Mac built works too: `--app PATH`.

The branch `swift-reference` has no history in common with main. Never merge it.
