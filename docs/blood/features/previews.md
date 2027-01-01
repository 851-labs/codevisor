# Lightbox, media, markup and downloads

## Left

- [ ] (L) Open a picture or recording from a remote checkout and seek without first fetching the whole file. Retry when the machine returns. waits for client-feed
- [ ] (M) Open pending and sent attachments, generated files, inspector media and feed posts in the viewer over the window I clicked. Keep the right item, zoom and pan, move through mixed sets and return focus with Escape or ⌘W.
- [ ] (M) See which copies are still on another machine and have them appear when ready. waits for client-feed
- [ ] (S) Wait for image dimensions without a blank page. Open extensionless files by their declared type and offer a download for unsupported or oversized items, with a clear reason if missing or offline.
- [ ] (M) Download or Save As for more than pictures. Show progress, the completed location, Show in Finder, copy, retry and useful errors.
- [ ] (M) Share a local copy of a remote item through the system share menu and see when sharing fails.
- [ ] (L) Switch between Markdown or HTML source and the rendered page, including linked images and other files relative to the original.
- [ ] (M) Read native documents and PDFs, select a page and see when the document cannot be displayed.
- [ ] (M) Play, scrub and step through a real recording frame by frame. Wait for a usable frame before capture and retry playback or capture failures.
- [ ] (M) Draw freehand, arrows, rectangles and ovals in color on a real image, undo, redo or cancel. Add a rendered copy to chat without changing the original or carrying marks to the next item.
- [ ] (M) Mark up and export the selected PDF page or video frame. Make it clear whether I am sending the original, a capture or a marked copy.
- [ ] (L) Load a 3D model with its linked resources and motion, move it, capture the chosen view and mark it up. Retry if loading or capture fails.

## Inspect and annotate

- Click an attachment, generated asset, inspector media item or file preview. Use Previous/Next or ←/→ within a set, Escape or ⌘W to leave. Keep the overlay in the owning window. Distinguish pending local, saved attachment and live machine file. Wait for image geometry. Preserve zoom and pan interactions.
- Switch source and rendered Markdown or HTML. Resolve relative resources and byte ranges against the source location. Support native documents, PDF page selection, images, video loading/playback/scrubbing and frame stepping, interactive 3D model loading and motion. Offer download when no preview exists, too large, missing, offline or unsupported. Report unavailable PDF, video, frame, model and retryable capture errors.
- Mark Up an image, selected PDF page, video frame or model view. Wait for a rendered source. Draw freehand, arrow, rectangle or oval, choose color, move model, undo ⌘Z, redo ⌘⇧Z, cancel or Add to Chat. Attach a rendered copy and leave the original unchanged. Preserve pending/failed capture feedback.
- More actions include Share, Download, Save As, Show in Finder, Add to Chat and copy where available. Show progress, completed Downloads location, and unable-to-save/share errors. Remote files require materialization before native share.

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
