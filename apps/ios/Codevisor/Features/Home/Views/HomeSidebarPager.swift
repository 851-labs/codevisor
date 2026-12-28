import CodevisorUI
import SwiftUI
import UIKit

struct HomeSidebarPager<Page: View>: UIViewControllerRepresentable {
  @Environment(HomeSidebarPagePosition.self) private var position
  @Binding var mode: SidebarMode
  @ViewBuilder var page: (SidebarMode) -> Page

  func makeUIViewController(context: Context) -> Controller {
    Controller()
  }

  func updateUIViewController(_ controller: Controller, context: Context) {
    for (mode, host) in controller.hosts {
      host.rootView = AnyView(page(mode).environment(\.self, context.environment))
    }
    controller.position = position
    controller.onSelect = { mode = $0 }
    controller.select(mode, animated: !context.environment.accessibilityReduceMotion)
  }

  final class Controller: UIViewController, UIScrollViewDelegate {
    let hosts = Dictionary(
      uniqueKeysWithValues: SidebarMode.allCases.map { ($0, UIHostingController(rootView: AnyView(EmptyView()))) })
    var onSelect: (SidebarMode) -> Void = { _ in }
    var position: HomeSidebarPagePosition?

    private let pager = HomeSidebarPagingScrollView(frame: .zero)
    private var layout: SidebarPaging?
    private var selected: SidebarMode?

    override func loadView() {
      view = pager
      pager.delegate = self

      for host in hosts.values {
        host.safeAreaRegions = []
        host.view.clipsToBounds = true
        addChild(host)
        pager.addSubview(host.view)
        host.didMove(toParent: self)
      }
    }

    override func viewDidLayoutSubviews() {
      super.viewDidLayoutSubviews()
      let size = pager.bounds.size
      let pages = SidebarPaging(
        width: size.width, rightToLeft: pager.effectiveUserInterfaceLayoutDirection == .rightToLeft)
      guard size.width > 0, size.height > 0 else { return }
      guard layout != pages || pager.contentSize.height != size.height else { return }

      layout = pages
      pager.contentSize = CGSize(width: size.width * CGFloat(pages.pages.count), height: size.height)
      for (mode, host) in hosts {
        host.view.frame = CGRect(origin: CGPoint(x: pages.offset(for: mode), y: 0), size: size)
      }
      if let selected {
        pager.setContentOffset(CGPoint(x: pages.offset(for: selected), y: 0), animated: false)
        position?.swipeProgress = nil
      }
    }

    func select(_ mode: SidebarMode, animated: Bool) {
      guard mode != selected else { return }

      selected = mode
      position?.swipeProgress = nil
      for (page, host) in hosts {
        host.view.accessibilityElementsHidden = page != mode
      }
      guard let layout else { return }
      let target = CGPoint(x: layout.offset(for: mode), y: 0)
      guard pager.contentOffset != target else { return }
      pager.setContentOffset(target, animated: animated && pager.window != nil)
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
      position?.swipeProgress = layout?.codeFraction(at: scrollView.contentOffset.x)
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
      guard position?.swipeProgress != nil else { return }
      position?.swipeProgress = layout?.codeFraction(at: scrollView.contentOffset.x)
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
      commitPage()
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
      if !decelerate { commitPage() }
    }

    private func commitPage() {
      position?.swipeProgress = nil
      guard let page = layout?.settledMode(at: pager.contentOffset.x), page != selected else { return }

      select(page, animated: false)
      onSelect(page)
    }
  }
}
