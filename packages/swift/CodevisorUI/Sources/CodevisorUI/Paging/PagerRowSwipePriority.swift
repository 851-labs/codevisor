#if os(iOS)
  import SwiftUI
  import UIKit

  struct PagerRowSwipePriority: UIViewRepresentable {
    func makeUIView(context: Context) -> Probe { Probe() }

    func updateUIView(_ view: Probe, context: Context) {}

    final class Probe: UIView {
      private let priority = RowSwipePriorityGesture()

      override func didMoveToWindow() {
        super.didMoveToWindow()
        guard window != nil, let pager = enclosingScrollView else { return }
        pager.addGestureRecognizer(priority)
      }

      private var enclosingScrollView: UIScrollView? {
        sequence(first: self, next: \.superview).lazy.compactMap { $0 as? UIScrollView }.first
      }
    }
  }

  private final class RowSwipePriorityGesture: UIGestureRecognizer {
    init() {
      super.init(target: nil, action: nil)
      cancelsTouchesInView = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
      if let paging = (view as? UIScrollView)?.panGestureRecognizer {
        touches.flatMap(rowSwipes).forEach(paging.require(toFail:))
      }
      state = .failed
    }

    private func rowSwipes(under touch: UITouch) -> [UIGestureRecognizer] {
      (touch.gestureRecognizers ?? []).filter { gesture in
        guard gesture is UIPanGestureRecognizer, let list = gesture.view as? UICollectionView else { return false }
        return gesture !== list.panGestureRecognizer
      }
    }
  }
#endif
