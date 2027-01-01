import CodevisorUI
import SwiftUI

struct SidebarGroupRow: View {
  let title: String
  let icon: SidebarGroupIcon
  let isExpanded: Bool
  let isReordering: Bool
  let onToggle: () -> Void
  let onNewChat: (() -> Void)?

  var body: some View {
    HoverableRow(isHoverEnabled: !isReordering) { isHovered in
      HStack(spacing: 6) {
        Button(action: onToggle) {
          HStack(spacing: 7) {
            ZStack {
              icon.image
                .font(.system(size: SidebarRowIcon.size, weight: SidebarRowIcon.weight))
                .symbolRenderingMode(.monochrome)
                .foregroundStyle(.secondary)
                .opacity(isHovered ? 0 : 1)
              Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.secondary)
                .rotationEffect(.degrees(isExpanded ? 90 : 0))
                .opacity(isHovered ? 1 : 0)
            }
            .frame(width: 18)
            Text(title)
              .lineLimit(1)
              .truncationMode(.middle)
            Spacer(minLength: 6)
          }
          .padding(.vertical, 5)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(isExpanded ? "Collapse \(title)" : "Expand \(title)")
        .accessibilityLabel(title)
        .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")

        if isHovered, let onNewChat {
          SidebarGroupNewChatButton(title: title, action: onNewChat)
        }
      }
      .padding(.horizontal, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .foregroundStyle(.primary)
    }
    #if DEBUG
      .referenceHover(title)
    #endif
    .contextMenu {
      Button(action: onToggle) {
        Label(
          isExpanded ? "Collapse" : "Expand",
          systemImage: isExpanded ? "rectangle.compress.vertical" : "rectangle.expand.vertical"
        )
        .labelStyle(.titleAndIcon)
      }
      if let onNewChat {
        Divider()
        Button(action: onNewChat) {
          Label("New Chat", systemImage: "square.and.pencil")
            .labelStyle(.titleAndIcon)
        }
      }
    }
    .accessibilityActions {
      if let onNewChat { Button("New Chat", action: onNewChat) }
    }
  }
}
