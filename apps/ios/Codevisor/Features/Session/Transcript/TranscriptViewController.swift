import CodevisorCore
import CodevisorUI
import StreamMarkdown
import SwiftUI
import UIKit

@MainActor
final class TranscriptViewController: UIViewController {
  private let transcriptScrollView = VirtualizedTranscriptScrollView()

  var onInitialPresentationReady: (() -> Void)? {
    get { transcriptScrollView.onInitialPresentationReady }
    set { transcriptScrollView.onInitialPresentationReady = newValue }
  }

  override func loadView() {
    let root = UIView()
    root.backgroundColor = .clear
    view = root

    transcriptScrollView.hostingParent = self
    transcriptScrollView.translatesAutoresizingMaskIntoConstraints = false
    root.addSubview(transcriptScrollView)
    NSLayoutConstraint.activate([
      transcriptScrollView.topAnchor.constraint(equalTo: root.topAnchor),
      transcriptScrollView.leadingAnchor.constraint(equalTo: root.leadingAnchor),
      transcriptScrollView.trailingAnchor.constraint(equalTo: root.trailingAnchor),
      transcriptScrollView.bottomAnchor.constraint(equalTo: root.bottomAnchor),
    ])
  }

  func configure(_ input: TranscriptSurfaceInput, callbacks: TranscriptSurfaceCallbacks, hidesTopEdgeEffect: Bool) {
    loadViewIfNeeded()
    transcriptScrollView.topEdgeEffect.isHidden = hidesTopEdgeEffect
    transcriptScrollView.configure(input, callbacks: callbacks)
  }

  func prepareForDismantle() {
    transcriptScrollView.prepareForDismantle()
  }

  func suspendPresentation() {
    transcriptScrollView.suspendPresentation()
  }

  func prepareForPresentationAttachment() {
    transcriptScrollView.prepareForPresentationAttachment()
  }

  func holdViewportForComposerChange() {
    transcriptScrollView.holdViewportForComposerChange()
  }

  var quoteRevealTarget: any TranscriptQuoteRevealTarget {
    loadViewIfNeeded()
    return transcriptScrollView
  }

  override func didReceiveMemoryWarning() {
    super.didReceiveMemoryWarning()
    transcriptScrollView.parkedHosts.removeAll()
  }
}
