import SwiftUI

public struct TabPagerView<Tab: Hashable & Sendable, Page: View>: View {
  private let pager: TabPager<Tab>
  private let page: (_ tab: Tab, _ isActive: Bool) -> Page
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  public init(_ pager: TabPager<Tab>, @ViewBuilder page: @escaping (_ tab: Tab, _ isActive: Bool) -> Page) {
    self.pager = pager
    self.page = page
  }

  public var body: some View {
    ScrollViewReader { proxy in
      strip.onChange(of: pager.request) { _, request in
        guard let request else { return }
        perform(request, with: proxy)
      }
    }
    .onChange(of: reduceMotion, initial: true) { pager.reducesMotion = reduceMotion }
    .task { pager.settle() }
  }

  private func perform(_ request: PageRequest<Tab>, with proxy: ScrollViewProxy) {
    guard request.isAnimated else { return proxy.scrollTo(request.tab, anchor: .leading) }

    Task {
      guard request == pager.request else { return }
      withAnimation(Motion.page()) { proxy.scrollTo(request.tab, anchor: .leading) }
    }
  }

  private var strip: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 0) {
        ForEach(Array(pager.tabs.enumerated()), id: \.element) { index, tab in
          slot(tab)
            .scrollDisabled(false)
            .containerRelativeFrame(.horizontal)
            .modifier(PageShift(page: index, motion: pager.motion))
            .opacity(pager.motion.opacity(of: index))
            .accessibilityHidden(tab != pager.selection)
        }
      }
      .scrollTargetLayout()
      #if os(iOS)
        .background { PagerRowSwipePriority().accessibilityHidden(true) }
      #endif
    }
    .scrollTargetBehavior(.paging)
    .scrollIndicators(.hidden)
    .scrollDisabled(pager.jump != nil)
    .onScrollGeometryChange(for: CGFloat.self) { geometry in
      geometry.contentOffset.x / max(geometry.containerSize.width, 1)
    } action: { _, progress in
      pager.moved(to: progress)
    }
    .onScrollPhaseChange { _, phase in pager.enter(phase) }
  }

  @ViewBuilder
  private func slot(_ tab: Tab) -> some View {
    if pager.loaded.contains(tab) {
      page(tab, pager.visible.contains(tab))
    } else {
      Color.clear
    }
  }
}

private struct PageShift: ViewModifier {
  let page: Int
  let motion: PageMotion

  func body(content: Content) -> some View {
    content.visualEffect { [page, motion] effect, geometry in
      let width = max(geometry.size.width, 1)
      let progress = CGFloat(page) - geometry.frame(in: .scrollView).minX / width
      return effect.offset(x: motion.shift(of: page, at: progress) * width)
    }
  }
}
