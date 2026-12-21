import SwiftUI

public struct TranscriptReconnectIndicator: View {
  private let glassNamespace: Namespace.ID?

  public init(glassNamespace: Namespace.ID? = nil) {
    self.glassNamespace = glassNamespace
  }

  public var body: some View {
    ComposerAccessoryLabel(title) {
      ProgressView()
        .controlSize(.small)
        .fixedSize()
        .visualEffect { content, geometry in
          content.scaleEffect(ComposerAccessoryRow.iconSize / max(geometry.size.width, 1))
        }
    }
    .padding(.horizontal, 12)
    .frame(height: height)
    .composerGlassSurface(shape: Capsule(), id: .reconnecting, in: glassNamespace, transition: .identity)
    .allowsHitTesting(false)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Reconnecting…")
    .transition(.opacity)
  }

  private var title: Text {
    let title = Text("Reconnecting…")
    guard glassNamespace == nil else { return title }
    return title.font(.subheadline.weight(.medium))
  }

  private var height: CGFloat {
    guard glassNamespace != nil else { return 32 }
    return ComposerAccessoryRow.height
  }
}
