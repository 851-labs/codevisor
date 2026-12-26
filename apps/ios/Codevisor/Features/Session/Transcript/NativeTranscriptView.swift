import CodevisorCore
import CodevisorUI
import StreamMarkdown
import SwiftUI
import UIKit

struct NativeTranscriptView: UIViewControllerRepresentable {
  @Environment(\.hasGlassChatTitle) private var hasGlassChatTitle
  let presentationSurface: TranscriptPresentationSurface
  let input: TranscriptSurfaceInput
  let callbacks: TranscriptSurfaceCallbacks

  func makeUIViewController(context _: Context) -> TranscriptContainerViewController {
    let container = TranscriptContainerViewController()
    configure(container)
    return container
  }

  func updateUIViewController(
    _ container: TranscriptContainerViewController,
    context _: Context,
  ) {
    configure(container)
  }

  private func configure(_ container: TranscriptContainerViewController) {
    container.attach(presentationSurface)?.configure(
      input, callbacks: callbacks, hidesTopEdgeEffect: hasGlassChatTitle)
  }

  static func dismantleUIViewController(
    _ container: TranscriptContainerViewController,
    coordinator _: Void,
  ) {
    container.releaseSurface()
  }
}
