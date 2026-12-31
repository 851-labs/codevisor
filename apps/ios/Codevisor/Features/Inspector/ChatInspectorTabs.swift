import CodevisorCore
import CodevisorUI
import SwiftUI

struct ChatInspectorTabs: View {
  let pager: TabPager<WorkspaceInspectorTab>

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var frames: [WorkspaceInspectorTab: CGRect] = [:]

  private static let space = "ChatInspectorTabs"

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView(.horizontal, showsIndicators: false) {
        ZStack(alignment: .topLeading) {
          pills(.glass)
          row { label($0, highlighted: false) }
            .mask(alignment: .topLeading) { pills(.cutout) }
          row { label($0, highlighted: true) }
            .mask(alignment: .topLeading) { pills(.solid) }
          row(button)
        }
        .coordinateSpace(.named(Self.space))
        .padding(.horizontal, 12)
      }
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      .defaultScrollAnchor(.center, for: .alignment)
      .onChange(of: pager.selection, initial: true) { _, tab in
        withAnimation(Motion.page(reduceMotion: reduceMotion)) { proxy.scrollTo(tab, anchor: .center) }
      }
    }
  }

  private func row(_ cell: @escaping (WorkspaceInspectorTab) -> some View) -> some View {
    HStack(spacing: 0) {
      ForEach(pager.tabs, content: cell)
    }
  }

  private func pills(_ style: PagePillStyle) -> some View {
    PagePills(pager: pager, frames: pager.tabs.compactMap { frames[$0] }, style: style)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
  }

  private func label(_ tab: WorkspaceInspectorTab, highlighted: Bool) -> some View {
    size(of: tab)
      .overlay {
        Text(tab.title)
          .font(.subheadline.weight(highlighted ? .semibold : .regular))
          .foregroundStyle(highlighted ? .primary : .secondary)
          .fixedSize()
      }
      .frame(minWidth: 44, minHeight: 44)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
  }

  private func button(for tab: WorkspaceInspectorTab) -> some View {
    Button {
      pager.select(tab)
    } label: {
      size(of: tab)
        .onGeometryChange(for: CGRect.self) {
          $0.frame(in: .named(Self.space))
        } action: {
          frames[tab] = $0
        }
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(tab.title)
    .accessibilityAddTraits(tab == pager.selection ? .isSelected : [])
    .id(tab)
  }

  private func size(of tab: WorkspaceInspectorTab) -> some View {
    Text(tab.title)
      .font(.subheadline.weight(.semibold))
      .fixedSize()
      .hidden()
      .padding(.horizontal, 9)
      .padding(.vertical, 8)
  }
}
