import SwiftUI

nonisolated enum SidebarRowBand {
  private static let unknownViewportReach: CGFloat = 1600
  private static let minimumStep: CGFloat = 100

  static let initial: ClosedRange<CGFloat> = 0...unknownViewportReach

  static func of(_ proxy: GeometryProxy) -> ClosedRange<CGFloat> {
    guard let visible = proxy.bounds(of: .scrollView) else { return -CGFloat.infinity...CGFloat.infinity }

    let step = max(minimumStep, visible.height / 4)
    let lower = (visible.minY / step).rounded(.down) * step - visible.height
    let upper = (visible.maxY / step).rounded(.up) * step + visible.height
    return lower...upper
  }
}
