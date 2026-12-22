import CodevisorClient
import CodevisorCore
import CodevisorTestSupport
import CoreGraphics
import ImageIO
import Foundation
import Synchronization
import Testing
import TranscriptKit

@testable import CodevisorUI

@MainActor
@Suite("Opening files")
struct FileOpenerTests {
  @Test("A previewable file opens in the lightbox, paging through the previewable files beside it")
  func previewableFileOpensAmongItsSiblings() {
    let fixture = OpenerFixture()
    let shot = file("shots/before.png")
    let report = file("docs/report.pdf")
    fixture.opener.siblings = { _ in [shot, file("logs.zip"), report] }

    fixture.opener.open(report)

    #expect(fixture.lightbox.files == [shot, report])
    #expect(fixture.lightbox.current == report)
    #expect(fixture.menus.isEmpty)
  }

  @Test("A file with no useful preview offers its actions instead of opening the lightbox")
  func unpreviewableFileOffersItsMenu() {
    let fixture = OpenerFixture()

    fixture.opener.open(file("build/logs.zip"))

    #expect(!fixture.lightbox.isPresented)
    #expect(fixture.menus.map(\.title) == ["logs.zip"])
    #expect(
      fixture.menus.first?.sections.flatMap { $0 }.map(\.title) == ["Open in New Tab", "Download", "Save As…", "Copy"])
  }

  @Test("Where there are no tabs, a file offers no way to open one and still previews")
  func tablessChatsNeverOfferATab() {
    let fixture = OpenerFixture(hasTabs: false)
    let source = file("Sources/App.swift")

    fixture.opener.open(source)

    #expect(fixture.lightbox.current == source)
    #expect(!fixture.opener.canOpenInTab(source))
    #expect(
      fixture.opener.menu(for: source).sections.flatMap { $0 }.map(\.title) == [
        "Preview", "Download", "Save As…", "Copy",
      ])
  }

  @Test("A folder opens in a tab, where it can be browsed")
  func folderOpensInATab() {
    let fixture = OpenerFixture()

    fixture.opener.open(file("Sources/App/"))

    #expect(fixture.tabs == ["Sources/App/"])
    #expect(!fixture.lightbox.isPresented)
  }

  @Test("Paging wraps from the last file back to the first")
  func pagingWraps() {
    let fixture = OpenerFixture()
    let first = file("a.png")
    let last = file("b.png")
    fixture.opener.siblings = { _ in [first, last] }
    fixture.opener.open(last)

    fixture.lightbox.showNext()
    #expect(fixture.lightbox.current == first)

    fixture.lightbox.showPrevious()
    #expect(fixture.lightbox.current == last)
  }

  @Test("Opening the current file in a tab closes the lightbox and keeps the linked line")
  func openInTabClosesTheLightbox() {
    let fixture = OpenerFixture()
    let source = file("Sources/App.swift:42")
    fixture.opener.open(source)

    fixture.opener.openInNewTab(source)

    #expect(fixture.tabs == ["Sources/App.swift:42"])
    #expect(!fixture.lightbox.isPresented)
  }

  @Test("Adding the open image to the chat closes the lightbox")
  func addToChatClosesTheLightbox() throws {
    let fixture = OpenerFixture()
    var added: [PreviewFile] = []
    fixture.opener.addToChat = { added.append($0) }
    let shot = file("shots/before.png")
    fixture.opener.open(shot)
    let addToChat = try #require(fixture.opener.menu(for: shot).sections.first?.first)

    addToChat.perform()

    #expect(added.map(\.name) == ["before.png"])
    #expect(!fixture.lightbox.isPresented)
  }

  @Test("Markup adds a PNG to the existing draft with strokes at the image coordinates")
  func addsMarkedUpCopy() async throws {
    let fixture = OpenerFixture()
    let files = ComposerAttachmentFileStore.temporary()
    defer { try? FileManager.default.removeItem(at: files.root) }
    let controller = SessionController(
      project: Project.fromFolder(files.root), configCache: ConfigOptionCache(store: InMemoryStore()),
      attachmentFiles: files)
    controller.composerText = "Look here"
    let original = try transparentImage()
    controller.attachments.attachImageData(original, suggestedName: "Screenshot.png")
    await awaitObserved { controller.composerAttachments.first?.state != .loading }
    let attachment = try #require(controller.composerAttachments.first)
    let shot = try #require(ViewableFile(attachment))
    let lightbox = fixture.lightbox
    let composer = fixture.opener.forComposer(controller)
    composer.open(shot)
    let draft = try await beginMarkup(lightbox, file: shot, data: original)

    var stroke = ImageMarkupStroke(tool: .pen, ink: .red, width: 4, start: CGPoint(x: 2, y: 4))
    stroke.extend(to: CGPoint(x: 18, y: 4))
    draft.append(stroke)
    lightbox.undoMarkup()
    #expect(!lightbox.canAddMarkup)
    lightbox.redoMarkup()
    await lightbox.addMarkupToChat()

    #expect(!lightbox.isPresented)
    #expect(controller.composerText == "Look here")
    #expect(controller.addToChatSignal == 1)
    #expect(controller.composerAttachments.map(\.name) == ["Screenshot.png", "Screenshot annotated.png"])
    await awaitObserved { controller.composerAttachments.last?.state != .loading }
    let copy = try #require(controller.composerAttachments.last)
    #expect(copy.mimeType == "image/png")
    let url = try #require(copy.fileURL)
    try checkMarkedPixels(Data(contentsOf: url))
    let originalURL = try #require(attachment.fileURL)
    #expect(try Data(contentsOf: originalURL) == original)

    composer.open(try #require(ViewableFile(copy)))
    lightbox.showPrevious()
    #expect(lightbox.current == shot)
    lightbox.dismiss()
  }

  @Test("A rejected copy keeps the edits on the same page until cancelled")
  func rejectedMarkupStaysOpen() async throws {
    let fixture = OpenerFixture()
    let first = file("first.png")
    let next = file("second.png")
    let data = try transparentImage()
    let files = ComposerAttachmentFileStore.temporary()
    defer { try? FileManager.default.removeItem(at: files.root) }
    let controller = SessionController(
      project: Project.fromFolder(files.root), configCache: ConfigOptionCache(store: InMemoryStore()),
      attachmentFiles: files)
    for index in 1...ComposerAttachments.maxAttachments {
      controller.attachments.beginLoadingAttachment(
        id: UUID(), name: "Photo \(index).png", mimeType: "image/png", kind: .image)
    }

    let lightbox = fixture.lightbox
    fixture.opener.forTranscript(controller, isReadOnly: true).open(first)
    #expect(lightbox.markupSource(for: first) == nil)
    lightbox.startMarkup()
    #expect(!lightbox.isMarkingUp)

    var opener = fixture.opener.forTranscript(controller, isReadOnly: false)
    opener.siblings = { _ in [first, next] }
    opener.open(first)
    let draft = try await beginMarkup(lightbox, file: first, data: data)
    draft.append(ImageMarkupStroke(tool: .pen, ink: .blue, width: 5, start: CGPoint(x: 5, y: 5)))

    lightbox.showNext()
    await lightbox.addMarkupToChat()
    #expect(lightbox.current == first)
    #expect(draft.error?.contains("at most") == true)
    #expect(controller.addToChatSignal == 0)
    #expect(lightbox.canAddMarkup)

    lightbox.cancelMarkup()
    lightbox.showNext()
    lightbox.markupSource(for: first)?.register(UUID()) {
      [FileMarkupSource.Choice { await FileMarkupSnapshot.decode(data) }]
    }
    #expect(lightbox.current == next)
    #expect(!lightbox.canMarkUp)
    let secondDraft = try await beginMarkup(lightbox, file: next, data: data)
    #expect(secondDraft.strokes.isEmpty)
    lightbox.dismiss()
  }

  private func beginMarkup(_ lightbox: FileLightbox, file: ViewableFile, data: Data) async throws -> ImageMarkup {
    let source = try #require(lightbox.markupSource(for: file))
    source.register(UUID()) { [FileMarkupSource.Choice { await FileMarkupSnapshot.decode(data) }] }
    lightbox.startMarkup()
    return try await loadedDraft(lightbox)
  }

  private func loadedDraft(_ lightbox: FileLightbox) async throws -> ImageMarkup {
    let draft = try #require(lightbox.markup)
    await awaitObserved {
      if case .loading = draft.phase { return false }
      return true
    }
    return draft
  }

  @Test("Markup uses the selected PDF page and names the copy with its one-based page number")
  func marksUpCurrentPage() async throws {
    let fixture = OpenerFixture()
    let files = ComposerAttachmentFileStore.temporary()
    defer { try? FileManager.default.removeItem(at: files.root) }
    let controller = SessionController(
      project: Project.fromFolder(files.root), configCache: ConfigOptionCache(store: InMemoryStore()),
      attachmentFiles: files)
    let url = files.root.appendingPathComponent("proposal.pdf")
    try FileManager.default.createDirectory(at: files.root, withIntermediateDirectories: true)
    try writePDF(to: url)
    let pdf = ViewableFile(deviceFile: url, name: "proposal.pdf", mimeType: "application/pdf")
    let lightbox = fixture.lightbox
    fixture.opener.forComposer(controller).open(pdf)
    let source = try #require(lightbox.markupSource(for: pdf))
    let old = UUID()
    source.register(old) { FilePDFViewer.choices(url: url, indices: [0]) }
    source.register(UUID()) { FilePDFViewer.choices(url: url, indices: [0, 1]) }
    source.remove(old)

    lightbox.startMarkup()
    #expect(!lightbox.isMarkingUp)
    #expect(lightbox.markupChoices.map(\.title) == ["Page 1", "Page 2"])
    lightbox.startMarkup(try #require(lightbox.markupChoices.last))
    let draft = try await loadedDraft(lightbox)
    guard case let .editing(page) = draft.phase else {
      Issue.record("Missing PDF page")
      return
    }
    #expect(page.width == page.height * 2)
    draft.append(ImageMarkupStroke(tool: .pen, ink: .red, width: 4, start: CGPoint(x: 4, y: 4)))
    await lightbox.addMarkupToChat()

    #expect(controller.composerAttachments.map(\.name) == ["proposal page 2 annotated.png"])
    await awaitObserved { controller.composerAttachments.last?.state != .loading }
  }

  private func writePDF(to url: URL) throws {
    var bounds = CGRect(x: 0, y: 0, width: 60, height: 60)
    let pdf = try #require(CGContext(url as CFURL, mediaBox: &bounds, nil))
    for width in [60, 120] {
      bounds.size.width = CGFloat(width)
      pdf.beginPage(mediaBox: &bounds)
      pdf.fill(bounds)
      pdf.endPage()
    }
    pdf.closePDF()
  }

  @Test("Moving a model uses the latest view and keeps the marks aligned when the viewport resizes")
  func marksUpLatestModelView() async throws {
    let view = Mutex(try transparentImage(scale: 2))
    let draft = ImageMarkup(choice: .init(adjustment: .model) { await FileMarkupSnapshot.decode(view.withLock { $0 }) })
    await draft.load()
    var line = ImageMarkupStroke(tool: .pen, ink: .red, width: 8, start: CGPoint(x: 4, y: 8))
    line.extend(to: CGPoint(x: 36, y: 8))
    draft.append(line)
    draft.isMoving = true
    try view.withLock { $0 = try transparentImage() }
    let data = try #require(await draft.export())
    try checkMarkedPixels(data)
  }

  private func transparentImage(scale: Int = 1) throws -> Data {
    let context = try #require(
      CGContext(
        data: nil, width: 32 * scale, height: 24 * scale, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    let image = try #require(context.makeImage())
    return try #require(AttachmentPreviewCodec.pngData(for: AttachmentPreviewCodec.osImage(image)))
  }

  private func checkMarkedPixels(_ data: Data) throws {
    let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
    #expect(CGImageSourceGetType(source) as String? == "public.png")
    let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
    #expect(image.width == 32)
    #expect(image.height == 24)
    let context = try #require(
      CGContext(
        data: nil, width: 32, height: 24, bitsPerComponent: 8, bytesPerRow: 128,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: 32, height: 24))
    let pixels = try #require(context.data).assumingMemoryBound(to: UInt8.self)
    #expect(pixels[4 * 128 + 10 * 4] > 240)
    #expect(pixels[4 * 128 + 10 * 4 + 3] == 255)
    #expect(pixels[20 * 128 + 10 * 4 + 3] == 0)
  }

  @Test("An attachment that has not been sent yet is read from this device")
  func unsentAttachmentLoadsFromThisDevice() async throws {
    let fixture = OpenerFixture()
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let url = directory.appendingPathComponent("pasted")
    try Data("pixels".utf8).write(to: url)
    let pasted = ViewableFile(deviceFile: url, name: "Pasted Image", mimeType: "image/png")

    let item = fixture.opener.transferItem(for: pasted)

    #expect(item.name == "Pasted Image.png")
    #expect(try await item.load() == Data("pixels".utf8))
    #expect(fixture.transport.requests.isEmpty)
  }

  @Test("The lightbox opens a file for viewing, and only the pencil makes it editable")
  func lightboxEditsOnlyAfterThePencil() async throws {
    let page = try await openedPage(writable: true)
    #expect(page.document.text == "hello")
    #expect(!page.editor.isEditable)
    let pencil = try #require(FileEditModeToggle(page: page))
    #expect(pencil.systemImage == "pencil")

    pencil.toggle()
    #expect(page.editor.isEditable)
    let eye = try #require(FileEditModeToggle(page: page))
    #expect(eye.systemImage == "eye")

    eye.toggle()
    #expect(!page.editor.isEditable)
  }

  @Test("The lightbox offers no pencil for a file the machine won't let you edit")
  func lightboxNeverEditsAReadOnlyFile() async throws {
    let page = try await openedPage(writable: false)

    #expect(page.document.text == "hello")
    #expect(FileEditModeToggle(page: page) == nil)
    #expect(!page.editor.isEditable)
  }

  @Test func textModelOpensRenderedAndCanSwitchToSourceAndBack() async throws {
    let page = try await openedPage(writable: true, name: "mesh.obj")
    #expect(page.editor.preview)
    #expect(FilePanePreviewToggle.isShown(for: page))

    page.startEditing()
    #expect(!page.editor.preview)
    #expect(page.editor.isEditable)
    page.stopEditing()
    #expect(page.editor.preview)
  }

  @Test func binaryModelHasNoSourceToggle() async throws {
    let fixture = OpenerFixture()
    fixture.transport.respond(
      #"{"path":"/project/scene.glb","content":null,"version":"v1","size":200,"writable":false}"#)
    let model = file("scene.glb")
    fixture.opener.open(model)
    let page = try #require(fixture.lightbox.page(for: model))
    await page.refreshDocument()

    #expect(page.document.snapshot?.size == 200)
    #expect(!FilePanePreviewToggle.isShown(for: page))
    #expect(FileEditModeToggle(page: page) == nil)
  }

  private func openedPage(writable: Bool, name: String = "notes.txt") async throws -> FilePaneModel {
    let fixture = OpenerFixture()
    fixture.transport.respond(
      #"{"path":"/project/\#(name)","content":"hello","version":"v1","size":5,"writable":\#(writable)}"#)
    let notes = file(name)
    fixture.opener.open(notes)
    let page = try #require(fixture.lightbox.page(for: notes))
    await page.refreshDocument()
    return page
  }

  private func file(_ path: String) -> ViewableFile {
    ViewableFile(PreviewFile(serverPath: path))
  }
}

@MainActor
private final class OpenerFixture {
  let lightbox = FileLightbox()
  let transport = DocumentTransport()
  private(set) var tabs: [String] = []
  private(set) var menus: [FileMenu] = []
  var opener: FileOpener

  init(hasTabs: Bool = true) {
    let site = FileOpener.Site(
      rootPath: "/project", machineId: UUID().uuidString,
      client: CodevisorServerClient(config: CodevisorServerConfig(requestTransport: transport)))
    opener = FileOpener(identity: .unique, site: site, lightbox: lightbox)
    if hasTabs {
      opener = FileOpener(identity: .unique, site: site, lightbox: lightbox) { [weak self] target in
        self?.tabs.append(target)
        return true
      }
    }
    opener.transfers = FileTransfers(download: { _ in }, saveAs: { _ in })
    opener.presentMenu = { [weak self] menu in self?.menus.append(menu) }
  }
}

private final class DocumentTransport: ServerRequestTransport, Sendable {
  private let body = Mutex<String?>(nil)
  private let sent = Mutex<[URLRequest]>([])

  var requests: [URLRequest] { sent.withLock { $0 } }

  func respond(_ body: String) {
    self.body.withLock { $0 = body }
  }

  func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    sent.withLock { $0.append(request) }
    let url = try #require(request.url)
    let body = try #require(body.withLock { $0 }, "Unexpected request \(url.path)")
    let response = try #require(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: nil))
    return (Data(body.utf8), response)
  }
}
