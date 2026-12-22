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

  private let choice: FileMarkupSource.Choice
  private(set) var phase = Phase.loading
  private(set) var context = ""
  private(set) var strokes: [ImageMarkupStroke] = []
  private var undone: [ImageMarkupStroke] = []
  var tool = ImageMarkupStroke.Tool.pen
  var ink = ImageMarkupStroke.Ink.red
  var error: String?
  var isMoving = false

  init(choice: FileMarkupSource.Choice) {
    self.choice = choice
  }

  var video: FileVideoFrame? {
    if case let .video(video) = choice.adjustment { video } else { nil }
  }

  var isModel: Bool {
    if case .model = choice.adjustment { true } else { false }
  }

  var canvas: CGImage? {
    switch phase {
    case let .editing(image), let .exporting(image): return image
    default: return nil
    }
  }

  var modelSize: CGSize? {
    guard isModel, let canvas else { return nil }
    return CGSize(width: canvas.width, height: canvas.height)
  }

  var canUndo: Bool { !strokes.isEmpty }
  var canRedo: Bool { !undone.isEmpty }
  var canExport: Bool { canUndo && !isExporting && video?.isSeeking != true }
  var isExporting: Bool {
    if case .exporting = phase { true } else { false }
  }

  func load() async {
    guard case .loading = phase else { return }
    guard let snapshot = await choice.capture() else { return phase = .unavailable }
    show(snapshot)
  }

  func updateFrame() async {
    guard let video, video.isSeeking, !isExporting else { return }
    if let snapshot = await video.frame() {
      show(snapshot)
    } else if !Task.isCancelled {
      error = "Couldn’t load that frame. Try another position."
    }
  }

  private func show(_ snapshot: FileMarkupSnapshot) {
    error = nil
    context = snapshot.context
    phase = .editing(snapshot.image)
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
    guard case let .editing(image) = phase, canExport else { return nil }
    phase = .exporting(image)
    defer { phase = .editing(image) }
    var background = image
    if isModel {
      guard let snapshot = await choice.capture() else {
        error = "Couldn’t capture the model. Try again."
        return nil
      }
      background = snapshot.image
    }
    guard let png = await ImageMarkupRenderer.png(image: background, strokes: strokes, canvas: modelSize) else {
      error = "Couldn’t create the annotated image. Try again."
      return nil
    }
    return png
  }
}
