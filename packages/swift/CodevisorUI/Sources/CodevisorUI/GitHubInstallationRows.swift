import CodevisorCore
import SwiftUI

public struct GitHubInstallationRows: View {
  let account: ServerPluginAccount

  public init(account: ServerPluginAccount) {
    self.account = account
  }

  public var body: some View {
    if account.plugin == "dev.codevisor/github", !account.needsReauthorization {
      if let installations = account.githubInstallations {
        if installations.isEmpty {
          notice("No GitHub installations")
        }
        ForEach(installations) { installation in
          row(installation)
        }
      } else {
        notice("Repository access unavailable")
      }
    }
  }

  private func notice(_ text: LocalizedStringKey) -> some View {
    Text(text)
      .font(.callout)
      .foregroundStyle(.secondary)
      .padding(.leading, 16)
  }

  private func row(_ installation: ServerGitHubInstallation) -> some View {
    HStack(spacing: 8) {
      GitHubInstallationAvatar(installation: installation)
      ViewThatFits(in: .horizontal) {
        HStack {
          Text(installation.login).fixedSize()
          Spacer()
          scope(installation).fixedSize()
        }
        VStack(alignment: .leading, spacing: 2) {
          Text(installation.login)
          scope(installation).font(.caption)
        }
      }
    }
    .font(.callout)
    .padding(.leading, 16)
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder
  private func scope(_ installation: ServerGitHubInstallation) -> some View {
    if installation.suspended {
      Text("Suspended").foregroundStyle(.orange)
    } else {
      Text(installation.repositorySelection == .all ? "All repositories" : "Selected repositories")
        .foregroundStyle(.secondary)
    }
  }
}
