import CoreGraphics
import Foundation
import Observation

@MainActor
@Observable
final class ImageMarkup {
  enum Phase {
    case loading
    case editing(CGImage)
    case exporting(CGImage)
    case unavailable
  }

  private(set) var phase = Phase.loading
  private(set) var strokes: [ImageMarkupStroke] = []
  private var undone: [ImageMarkupStroke] = []
  var tool = ImageMarkupStroke.Tool.pen
  var ink = ImageMarkupStroke.Ink.red
  var error: String?

  var canUndo: Bool { !strokes.isEmpty }
  var canRedo: Bool { !undone.isEmpty }
  var isExporting: Bool {
    if case .exporting = phase { true } else { false }
  }

  func load(_ data: Data) async {
    guard case .loading = phase else { return }
    guard let image = await ImageMarkupRenderer.decode(data) else { return phase = .unavailable }
    phase = .editing(image)
  }

  func append(_ stroke: ImageMarkupStroke) {
    guard stroke.isVisible else { return }
    strokes.append(stroke)
    undone.removeAll()
  }

  func undo() {
    guard !isExporting, let stroke = strokes.popLast() else { return }
    undone.append(stroke)
  }

  func redo() {
    guard !isExporting, let stroke = undone.popLast() else { return }
    strokes.append(stroke)
  }

  func export() async -> Data? {
    guard case let .editing(image) = phase, !strokes.isEmpty else { return nil }
    phase = .exporting(image)
    defer { phase = .editing(image) }
    guard let png = await ImageMarkupRenderer.png(image: image, strokes: strokes) else {
      error = "Couldn’t create the annotated image. Try again."
      return nil
    }
    return png
  }
}
