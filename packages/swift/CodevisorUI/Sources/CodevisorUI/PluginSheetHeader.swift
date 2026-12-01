import SwiftUI

public struct PluginSheetHeader<PluginIcon: View>: View {
  private let title: String
  private let subtitle: String?
  private let pluginIcon: PluginIcon
  private let pairsWithCodevisor: Bool

  public init(
    title: String, subtitle: String?, pairsWithCodevisor: Bool = true, @ViewBuilder pluginIcon: () -> PluginIcon
  ) {
    self.title = title
    self.subtitle = subtitle
    self.pairsWithCodevisor = pairsWithCodevisor
    self.pluginIcon = pluginIcon()
  }

  public var body: some View {
    VStack(spacing: 12) {
      HStack(spacing: 12) {
        if pairsWithCodevisor {
          CodevisorAppIconView(size: PluginSheetLayout.iconSide)
          PluginSheetConnectorDots()
        }
        pluginIcon
          .frame(width: PluginSheetLayout.iconSide, height: PluginSheetLayout.iconSide)
          .clipShape(AppIconTile.shape(side: PluginSheetLayout.iconSide))
      }
      .accessibilityHidden(true)
      VStack(spacing: 4) {
        Text(title).font(.title.weight(.semibold))
        if let subtitle, !subtitle.isEmpty {
          Text(subtitle)
            .font(.callout)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
    .padding(.horizontal, 28)
  }
}

public enum PluginSheetLayout {
  public static let iconSide: CGFloat = 60
  public static let width: CGFloat = 460
}

private struct PluginSheetConnectorDots: View {
  var body: some View {
    HStack(spacing: 4) {
      ForEach(0..<3, id: \.self) { _ in
        Circle().fill(.tertiary).frame(width: 4, height: 4)
      }
    }
  }
}
