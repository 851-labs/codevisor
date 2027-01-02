# Lightbox, media, markup and downloads

## Left

- [x] (S) Check the Mac save panel and Show in Finder on Mac.
- [x] (M) Check on a Mac that Share… in the lightbox opens the system sheet at the pointer, also for a file of another machine.
- [ ] (S) Say when a chosen destination of Share… fails. None on a test Mac fails by itself: they say why, or open their own setup.
- [ ] (M) Show documents of Word and other apps with Quick Look on a Mac, as Swift does. From the viewer it opens, also for a PDF of another machine. But a Word file in Files goes to the editor, which only says “Binary file”.

## Inspect and annotate

- Click an attachment, generated asset, inspector media item or file preview. Use Previous/Next or ←/→ within a set, Escape or ⌘W to leave. Keep the overlay in the owning window. Distinguish pending local, saved attachment and live machine file. Wait for image geometry. Preserve zoom and pan interactions.
- Switch source and rendered Markdown or HTML. Resolve relative resources and byte ranges against the source location. Support native documents, PDF page selection, images, video loading/playback/scrubbing and frame stepping, interactive 3D model loading and motion. Offer download when no preview exists, too large, missing, offline or unsupported. Report unavailable PDF, video, frame, model and retryable capture errors.
- Mark Up an image, selected PDF page, video frame or model view. Wait for a rendered source. Draw freehand, arrow, rectangle or oval, choose color, move model, undo ⌘Z, redo ⌘⇧Z, cancel or Add to Chat. Attach a rendered copy and leave the original unchanged. Preserve pending/failed capture feedback.
- More actions include Share, Download, Save As, Show in Finder, Add to Chat and copy where available. Show progress, completed Downloads location, and unable-to-save/share errors. Remote files require materialization before native share.

The window opens the selected item in a mixed set. Pending files use local paths until upload finishes. Sent files use attachment IDs, and workspace files take a fresh snapshot because their paths can be reused. A feed post tries the original machine and other holders. While waiting it checks again, and paging away invalidates that check. Horizontal swipes pan a magnified picture before paging the gallery.

Large remote recordings start playing from byte ranges. Seeking asks the machine for the new position. Leaving the item closes the stream, including when you leave while marking a frame. Download, Save As, Share and Add to Chat fetch the complete original separately. A cached recording plays offline. Short clips and machines without range support still use a complete local copy.

Use Space for playback, Option and the arrow keys to skip five seconds, or comma and period to step backward and forward. Stepping pauses the player. On Linux, steps follow the timestamps and durations of the decoded pictures. After a seek into the middle of a frame, a backward step first finds its start. The reported rate is a fallback when timing information or reverse seeking is unavailable. The native players on Mac and Windows use their frame step operations. The two frame controls are part of the existing transport bar so the recording stays the same size while paused.

Download chooses an unused name and leaves existing files alone. Save As is also in More and on ⌘S. The worker keeps the selected source and representation through a save or retry even if the viewer changes pages. Copy Path copies the full saved location. Save As stages a complete copy in the chosen folder before replacing a destination confirmed in the native chooser. The original itself is protected. If a folder refuses a save, Try Again keeps the folder and proposed filename so the person can change either without starting over.

The document viewer uses Page Up and Page Down within a PDF so the arrow keys keep changing attachments. On Mac, Core Graphics renders the selected page from the PDF, including its crop and rotation. On Windows, the reader that comes with the system does the same. On Linux, PDFium comes with the app and draws in a process of its own, because a PDF can come from anybody. Each bitmap is at most 2048 pixels on its longest side. Download and Save As keep the original PDF. Copy Page and Mark Up use the selected page. If rendering fails you can still save the file. On Mac, More offers Quick Look and Share after preparing a named local copy.

Show Source and Show Preview switch between Markdown and the reader. A Markdown attachment can link to another attachment by name. Images on their own line show a thumbnail that opens the original. The viewer only resolves unique names in the same selection, so a link cannot read unrelated files on the machine. An HTML attachment shows as the page that it is, without other files, because it came alone. Code and notes show their words with colors and say why they can't be changed. Text previews are limited to 1 MiB. Larger files are available to download.

Add to Chat puts the selected file in the composer without sending it. In Mark Up it attaches a new PNG of the picture or selected PDF page. Undo, redo and cancel apply only to that view. If the viewer closes or the chat changes while the worker is preparing the PNG, it cannot attach to the next chat.

A 3D model (glTF, OBJ, STL, PLY, FBX, 3MF and USD) shows in the viewer of the Swift app, which runs as a page here. It gets the textures and materials that lie beside it. Mark Up View takes the picture from the viewer as the person has turned it, offers Retry Capture when none comes within ten seconds, and Cancel goes back to the model as it stood. The viewer needs WebGL, so a computer without a graphics card says that it isn't available: Chromium's software renderer isn't safe for other web pages.

Mark Up Frame pauses the recording. The player invalidates the last picture on seek and waits for a new frame before offering it to the drawing tools. If a frame never arrives, the viewer offers Retry Capture after ten seconds. Cancel returns to the paused recording. The title shows the PNG name, including the page number or whether the frame has marks. More offers the original outside Mark Up.

## Storage and wire

Downloads and sent copies survive. Temporary share material, preview caches, lightbox position and uncommitted marks are separate from document drafts. GET `/v1/files/{id}` or `?preview=1`, GET/HEAD `/v1/fs/file?path=…` with Range for streamed content, upload annotated copy via composer. Progress is local, new media arrives with session output.

**Reconsider** Saving, sharing and annotating can act on different representations of the same item. Identify the exact page, frame or original before export.

## Parity check

Open an extensionless file with a declared type. Resolve linked model resources, try markup before the first frame and after it loads, then navigate to another item without carrying over the previous item’s marks.

Related Swift tests include [FilePreviewKind](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/FilePreviewKindTests.swift), [FileModelResources](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/FileModelResourcesTests.swift), [ZoomableImage](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/ZoomableImageTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/FileLightbox` — [FileLightboxPanel.swift](../../../apps/macos/Codevisor/Features/FileLightbox/FileLightboxPanel.swift), [FileLightboxWindowOverlay.swift](../../../apps/macos/Codevisor/Features/FileLightbox/FileLightboxWindowOverlay.swift), [FileDownloads.swift](../../../apps/macos/Codevisor/Features/FileLightbox/FileDownloads.swift), [FileDownloadPopover.swift](../../../apps/macos/Codevisor/Features/FileLightbox/FileDownloadPopover.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [FileLightboxStage.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileLightboxStage.swift), [FilePreviewKind.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FilePreviewKind.swift), [FileViewerContent.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileViewerContent.swift), [FileMarkdownPreview.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileMarkdownPreview.swift), [FileHTMLPreviewController.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileHTMLPreviewController.swift), [FileHTMLSchemeHandler.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileHTMLSchemeHandler.swift), [FilePDFPreview.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FilePDFPreview.swift), [FilePDFMarkup.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FilePDFMarkup.swift), [FileModelViewer.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileModelViewer.swift), [FileVideoScrubber.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileVideoScrubber.swift), [FileMarkupSnapshot.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileMarkupSnapshot.swift), [ImageMarkupEditor.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/ImageMarkupEditor.swift), [FileMaterializer.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/FileMaterializer.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Files.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Files.swift)

[All areas](README.md)
