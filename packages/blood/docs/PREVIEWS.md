# Media in the client

Use one `client.media.Source` for both the tile and the large view. Pass the file name and the declared content type to `client.media.kind(name, mime)`. A declared type works even on an extensionless file. Keep the name for display and for Save As. Never use it to locate a remote file.

- `.Local(path)` is a pending file on the client.
- `.Attachment { machines, file }` is a saved file ID. The machines in the ordered list may hold replicas.
- `.Workspace { machine, path }` is an absolute path on that machine. Only the live layer can turn it into a client path.

## Copies

Ask `client.media.Library.load(source, .Small)` for a tile, or use `.Full` for the original. Small requests use the preview endpoint. A missing thumbnail must never fall through to downloading a whole video. The caller keeps the returned request ID. The window drains `Library.take_events()` once per turn and routes each event by ID. Cancel obsolete requests with `Library.cancel(id)`. A late event cannot replace another item even if its name matches.

| State | What to show |
| --- | --- |
| Waiting | Waiting for a copy from another machine. The library follows the copy. |
| Loading | Transfer progress when a fraction is known, otherwise a loading indicator. |
| Ready | The local copy. Pictures need both pixel dimensions before drawing. |
| Failed | The reason, Retry and a way to save the original where available. |

The adapter owns temporary files, retries and streaming to disk. A completed download or annotated copy is independent of that cache. Never write changes into the local original or the cache entry.
