import CodevisorCore
import SwiftUI

public struct TranscriptReconnectIndicator: View {
  @Environment(\.transcriptStatus) private var status
  private let glassNamespace: Namespace.ID?

  public init(glassNamespace: Namespace.ID? = nil) {
    self.glassNamespace = glassNamespace
  }

  public var body: some View {
    ComposerAccessoryLabel(title, style: .status) {
      if status == .offline {
        Image(systemName: "wifi.slash")
          .foregroundStyle(.secondary)
      } else {
        ProgressView()
          .controlSize(.small)
          .fixedSize()
          .visualEffect { content, geometry in
            content.scaleEffect(ComposerAccessoryRow.iconSize / max(geometry.size.width, 1))
          }
      }
    }
    .padding(.horizontal, 12)
    .frame(height: height)
    .composerGlassSurface(shape: Capsule(), id: .reconnecting, in: glassNamespace, transition: .identity)
    .allowsHitTesting(false)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(title)
    .transition(.opacity)
  }

  private var title: Text {
    switch status {
    case .offline: Text("Machine offline")
    case .reconnecting: Text("Reconnecting…")
    case .syncing: Text("Syncing…")
    }
  }

  private var height: CGFloat {
    guard glassNamespace != nil else { return 32 }
    return ComposerAccessoryRow.height
  }
}
