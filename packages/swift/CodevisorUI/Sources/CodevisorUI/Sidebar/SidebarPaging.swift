import Foundation

public struct SidebarPaging: Equatable {
  public let width: CGFloat
  public let pages: [SidebarMode]

  public init(width: CGFloat, rightToLeft: Bool) {
    self.width = width
    let modes = SidebarMode.allCases
    pages = rightToLeft ? Array(modes.reversed()) : modes
  }

  public func offset(for mode: SidebarMode) -> CGFloat {
    CGFloat(pages.firstIndex(of: mode) ?? 0) * width
  }

  public func codeFraction(at offset: CGFloat) -> CGFloat {
    guard width > 0 else { return 0 }
    let progress = min(max(offset / width, 0), 1)
    return pages.first == .bots ? progress : 1 - progress
  }

  public func settledMode(at offset: CGFloat) -> SidebarMode? {
    guard width > 0 else { return nil }
    return pages.first { abs(self.offset(for: $0) - offset) < 0.5 }
  }

  public static func isHorizontal(_ translation: CGPoint) -> Bool {
    abs(translation.x) > 2 * abs(translation.y)
  }
}
