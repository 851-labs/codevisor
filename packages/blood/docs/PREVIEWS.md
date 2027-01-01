# Media in the client

Use one `client.media.Source` for both the tile and the large view. Pass the file name and the declared content type to `client.media.kind(name, mime)`. A declared type works even on an extensionless file. Keep the name for display and for Save As. Never use it to locate a remote file.

- `.Local(path)` is a pending file on the client.
- `.Attachment { machines, file }` is a saved file ID. The machines in the ordered list may hold replicas.
- `.Post { machines, file }` is a file of a post in the feed. The post can arrive before its files have been copied to these machines.
- `.Workspace { machine, path }` is an absolute path on that machine. Only the live layer can turn it into a client path.

## Copies

Ask `client.media.Library.load(source, .Small)` for a tile, or use `.Full` for the original. Small requests use the preview endpoint. A missing thumbnail must never fall through to downloading a whole video. The caller keeps the returned request ID. The window drains `Library.take_events()` once per turn and routes each event by ID. Cancel obsolete requests with `Library.cancel(id)`. A late event cannot replace another item even if its name matches. Four copies come at a time, and the others wait in the order they were asked for. What is already on this client is ready at once, from whichever machine it came.

| State | What to show |
| --- | --- |
| Waiting | The file isn't there yet, or the machine is busy making previews. The library asks again after 1, 2, 4 and 8 seconds and then every 15, until it has the file or you cancel. |
| Loading | Transfer progress when a fraction is known, otherwise a loading indicator. |
| Ready | The local copy. Pictures need both pixel dimensions before drawing. |
| Failed | The reason, Retry and a way to save the original where available. |

The adapter owns temporary files, retries and streaming to disk. A completed download or annotated copy is independent of that cache. Never write changes into the local original or the cache entry.

## Open in the owning window

From a window message handler, send one message. The index is zero based. Keep `from` as the focus ID of the tile that opened the group.

```blood
window.Msg.preview(move items, at, from)
```

A part such as the feed returns the three arguments in its `Out`. Its parent maps that outcome to the window message. This keeps the part independent of the window. Pass the whole group, including mixed media. The viewer requests only the selected original. It cancels an unfinished request on changing items and restores focus on close. A new selection gets its own zoom, undo history and marks.

Left and Right move through a group. A horizontal swipe moves one item when the picture fits. Pinch, drag, double-click or use the zoom bar to inspect it. Choose Mark Up for freehand strokes, arrows, rectangles and ovals. Undo and redo apply only to the current drawing. Copy Original always takes the unchanged picture. Escape or the Close command returns to the tile.

## Save a copy

Save Original As copies the selected full file on a worker. In Mark Up the same shortcut saves a PNG at the source resolution. The viewer captures the selected path and finished strokes when opening the file panel. Changing selection cannot redirect a pending save. Choose a new name. Existing files, including the original and cache entry, are never replaced.

The window provides `client.media.Exports`. The live layer calls the platform renderer on the export worker. The sample layer answers without touching disk. A source with no viewer can still offer Save Original As once a local file is ready.

## Playback

Selecting a video or sound recording requests just that file. The full local copy starts playing as soon as the library delivers it. Space pauses and resumes. Option plus an arrow seeks five seconds. In a group, the unmodified arrows wrap from the last item to the first. Paging is disabled while marking up. Escape restores focus to the opener.

The window owns one `playback.Output`. The [kit player](../kit/video/player.blood) owns the transport. Its state controls whether the window needs another tick. A paused player finishes a pending seek or first frame, then stops querying the decoder. Moving to another item releases the old player. Headless windows mute the output before playing.

Mac uses AVFoundation and passes pixel buffers to Metal. The [Mac adapter](../playback/mac/player.m) adapts Miso’s video player under the [existing notice](../THIRD_PARTY_NOTICES.md). Linux loads [GStreamer playbin](https://gstreamer.freedesktop.org/documentation/playback/playbin.html) with an app sink and the installed decoders. Windows uses [Media Foundation in frame server mode](https://learn.microsoft.com/en-us/windows/win32/api/mfmediaengine/nf-mfmediaengine-imfmediaengineclassfactory-createinstance). The latter two adapters upload BGRA frames into the kit’s external image slot. They need testing on their respective platforms.
