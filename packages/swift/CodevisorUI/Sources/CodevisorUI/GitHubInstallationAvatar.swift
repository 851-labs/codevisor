import CodevisorCore
import SwiftUI

struct GitHubInstallationAvatar: View {
  let installation: ServerGitHubInstallation

  #if os(macOS)
    private let size: CGFloat = 20
  #else
    @ScaledMetric(relativeTo: .callout) private var size: CGFloat = 24
  #endif

  var body: some View {
    AsyncImage(url: installation.avatarUrl) { phase in
      if let image = phase.image {
        image.resizable().scaledToFill()
          .frame(width: size, height: size)
          .clipShape(.rect(cornerRadius: installation.kind == .user ? size / 2 : size / 4))
      } else {
        Image(systemName: installation.kind == .user ? "person" : "building.2")
          .foregroundStyle(.secondary)
      }
    }
    .frame(width: size, height: size)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(installation.kind == .user ? "Personal" : "Organization")
  }
}
