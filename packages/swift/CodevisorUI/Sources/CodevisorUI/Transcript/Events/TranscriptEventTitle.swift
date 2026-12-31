import SwiftUI

struct TranscriptEventTitle: View {
  private static let maxNameWidth: CGFloat = 180

  private static let nameSpacing: CGFloat = 3

  let summary: TranscriptEventSummary
  let iconSize: CGFloat
  let iconSpacing: CGFloat
  let nameStyle: HierarchicalShapeStyle
  let titleStyle: HierarchicalShapeStyle

  var body: some View {
    HStack(spacing: iconSpacing) {
      if summary.namesPartyLast {
        title
        HStack(spacing: Self.nameSpacing) {
          icon
          name
          andMore
        }
      } else {
        icon
        HStack(spacing: Self.nameSpacing) {
          name
          title
          andMore
        }
      }
    }
  }

  @ViewBuilder private var icon: some View {
    if let icon = summary.icon {
      TranscriptEventIcon(icon: icon, size: iconSize)
    }
  }

  @ViewBuilder private var name: some View {
    if let name = summary.agentName {
      CappedWidthLayout(maxWidth: Self.maxNameWidth) {
        Text(name)
          .lineLimit(1)
      }
      .foregroundStyle(nameStyle)
      .help(name)
    }
  }

  private var title: some View {
    words(summary.title)
  }

  @ViewBuilder private var andMore: some View {
    if let andMore = summary.andMore { words(andMore) }
  }

  private func words(_ text: String) -> some View {
    Text(text)
      .lineLimit(1)
      .layoutPriority(1)
      .foregroundStyle(titleStyle)
  }
}
