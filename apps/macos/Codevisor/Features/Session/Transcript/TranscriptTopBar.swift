import AppKit

enum TranscriptTopBar: Equatable {
  case windowToolbar(minimumHeight: CGFloat)
  case paneHeader(height: CGFloat)

  var extendsUnderWindowToolbar: Bool {
    if case .windowToolbar = self { return true }
    return false
  }

  var heightWithinPane: CGFloat {
    if case let .paneHeader(height) = self { return height }
    return 0
  }

  func height(over view: NSView) -> CGFloat {
    switch self {
    case let .windowToolbar(minimumHeight): max(minimumHeight, Self.windowToolbarOverlap(of: view))
    case let .paneHeader(height): height
    }
  }

  private static func windowToolbarOverlap(of view: NSView) -> CGFloat {
    guard let window = view.window else { return 0 }

    let viewTop = view.convert(view.bounds, to: nil).maxY
    return max(0, viewTop - window.contentLayoutRect.maxY)
  }
}
