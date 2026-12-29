import CodevisorCore
import SwiftUI

public struct TranscriptReconnectIndicator: View {
  @Environment(\.transcriptStatus) private var status
  private let glassNamespace: Namespace.ID?

  public init(glassNamespace: Namespace.ID? = nil) {
    self.glassNamespace = glassNamespace
  }

  public var body: some View {
    ComposerAccessoryPill(title, id: .reconnecting, in: glassNamespace) {
      if status == .offline {
        Image(systemName: "wifi.slash")
      } else {
        ProgressView()
          .controlSize(.small)
          .fixedSize()
          .visualEffect { content, geometry in
            content.scaleEffect(ComposerAccessoryRow.iconSize / max(geometry.size.width, 1))
          }
      }
    }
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
}
