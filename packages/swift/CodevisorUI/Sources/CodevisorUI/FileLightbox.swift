import Foundation
import Observation

@MainActor
@Observable
public final class FileLightbox {
  public private(set) var files: [ViewableFile] = []
  public private(set) var index = 0
  @ObservationIgnored public private(set) var opener: FileOpener?
  @ObservationIgnored private var pages: [String: FilePaneModel] = [:]

  private(set) var markup: ImageMarkup?
  private var imageData: Data?

  public init() {}

  public var isPresented: Bool { !files.isEmpty }
  public var canPage: Bool { files.count > 1 && !isMarkingUp }
  public var isMarkingUp: Bool { markup != nil }
  public var canMarkUp: Bool { imageData != nil && opener?.addMarkupToChat != nil }
  public var canAddMarkup: Bool { markup?.canUndo == true && !isExportingMarkup }
  public var isExportingMarkup: Bool { markup?.isExporting == true }

  public var current: ViewableFile? {
    files.indices.contains(index) ? files[index] : nil
  }

  public func present(_ file: ViewableFile, among group: [ViewableFile], opener: FileOpener) {
    closePages()
    self.opener = opener
    files = group
    index = group.firstIndex(of: file) ?? 0
  }

  public func dismiss() {
    guard isPresented else { return }

    files = []
    index = 0
    opener = nil
    closePages()
  }

  func loadedImage(_ data: Data, for file: ViewableFile) {
    guard current == file, file.previewKind == .image else { return }
    imageData = data
  }

  public func startMarkup() {
    guard canMarkUp, markup == nil, let imageData else { return }

    let draft = ImageMarkup()
    markup = draft
    Task { await draft.load(imageData) }
  }

  public func cancelMarkup() { markup = nil }

  public func undoMarkup() { markup?.undo() }

  public func redoMarkup() { markup?.redo() }

  public func addMarkupToChat() async {
    guard let draft = markup, let file = current, let add = opener?.addMarkupToChat,
      let png = await draft.export(), markup === draft
    else { return }

    let base = (file.name as NSString).deletingPathExtension
    if let error = add(png, "\(base) annotated.png") {
      draft.error = error
      return
    }
    dismiss()
  }

  public func showNext() { step(by: 1) }

  public func showPrevious() { step(by: -1) }

  public func show(_ file: ViewableFile) {
    guard !isMarkingUp, let position = files.firstIndex(of: file), position != index else { return }
    imageData = nil
    index = position
  }

  public func page(for file: ViewableFile) -> FilePaneModel? {
    if let page = pages[file.id] { return page }
    guard let opener, let path = opener.path(of: file) else { return nil }

    let page = FilePaneModel(
      id: UUID(), path: path, rootPath: opener.site.rootPath, machineId: opener.site.machineId,
      client: opener.site.client, access: .viewing)
    page.editor.reveal(file.target, rendered: FileDocumentLocation.opensRendered(file.target))
    pages[file.id] = page
    return page
  }

  private func step(by offset: Int) {
    guard canPage else { return }
    show(files[(index + offset + files.count) % files.count])
  }

  private func closePages() {
    markup = nil
    imageData = nil
    for page in pages.values { page.close() }
    pages = [:]
  }
}
