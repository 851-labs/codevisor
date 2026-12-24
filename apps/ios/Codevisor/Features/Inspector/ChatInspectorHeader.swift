import CodevisorCore
import CodevisorUI
import SwiftUI

struct ChatInspectorHeader: View {
  let name: String
  @Binding var selection: WorkspaceInspectorTab
  let compact: Bool

  var body: some View {
    VStack(spacing: 8) {
      Text(name)
        .font(compact ? .headline : .title2.bold())
        .lineLimit(2)
        .multilineTextAlignment(.center)
        .padding(.horizontal)
        .accessibilityAddTraits(.isHeader)
      ChatInspectorTabs(selection: $selection)
    }
    .padding(.top, compact ? 0 : 8)
    .padding(.bottom, 4)
  }
}

private struct ChatInspectorTabs: View {
  @Binding var selection: WorkspaceInspectorTab
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var indicator

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView(.horizontal, showsIndicators: false) {
        GlassEffectContainer {
          HStack(spacing: 0) {
            ForEach(WorkspaceInspectorTab.allCases) { tab in
              button(for: tab)
            }
          }
          .padding(.horizontal, 12)
        }
        .animation(Motion.glassMorph(reduceMotion: reduceMotion), value: selection)
      }
      .defaultScrollAnchor(.center, for: .alignment)
      .onChange(of: selection, initial: true) { _, tab in
        withAnimation(Motion.quick(reduceMotion: reduceMotion)) { proxy.scrollTo(tab, anchor: .center) }
      }
    }
  }

  private func button(for tab: WorkspaceInspectorTab) -> some View {
    let selected = tab == selection
    let label = Text(tab.title)
      .font(.subheadline.weight(selected ? .semibold : .regular))
      .foregroundStyle(selected ? .primary : .secondary)
      .padding(.horizontal, 9)
      .padding(.vertical, 8)

    return Button {
      selection = tab
    } label: {
      Group {
        if selected {
          label
            .glassEffect(.regular.interactive(), in: .capsule)
            .glassEffectID("selection", in: indicator)
            .glassEffectTransition(.matchedGeometry)
        } else {
          label
        }
      }
      .frame(minWidth: 44, minHeight: 44)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(selected ? .isSelected : [])
    .id(tab)
  }
}
