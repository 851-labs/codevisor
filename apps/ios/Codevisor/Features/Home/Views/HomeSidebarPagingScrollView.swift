import CodevisorUI
import UIKit

final class HomeSidebarPagingScrollView: UIScrollView {
  private let origin = TouchOrigin(target: nil, action: nil)

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = HomeSidebarCollection.backgroundColor
    isPagingEnabled = true
    topEdgeEffect.style = .soft
    contentInsetAdjustmentBehavior = .never
    showsHorizontalScrollIndicator = false
    scrollsToTop = false
    panGestureRecognizer.maximumNumberOfTouches = 1
    addGestureRecognizer(origin)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

  override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
    guard gesture === panGestureRecognizer else { return super.gestureRecognizerShouldBegin(gesture) }
    guard origin.allowsPaging else { return false }

    let delta = panGestureRecognizer.translation(in: self)
    return SidebarPaging.isHorizontal(delta) && super.gestureRecognizerShouldBegin(gesture)
  }
}

private final class TouchOrigin: UIGestureRecognizer {
  private(set) var allowsPaging = false

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    allowsPaging = isBackground(touches.first?.view)
    state = .failed
  }

  private func isBackground(_ target: UIView?) -> Bool {
    guard let target else { return false }
    if target is UIControl || target is UICollectionViewCell { return false }
    if let list = target as? UICollectionView { return !hasOpenSwipeMenu(list) }
    if target === view { return (view as? UIScrollView)?.isDecelerating == true }
    return isBackground(target.superview)
  }

  private func hasOpenSwipeMenu(_ list: UICollectionView) -> Bool {
    list.visibleCells.contains { $0.configurationState.isSwiped }
  }
}
