import Foundation

@MainActor
final class SidebarRowHeights {
  private static var unmeasuredRowHeight: CGFloat { 41 }

  private var measured: [AnyHashable: CGFloat] = [:]
  private var estimates: [Int: CGFloat] = [:]

  func height(of id: AnyHashable, kind: Int) -> CGFloat {
    measured[id] ?? estimates[kind] ?? Self.unmeasuredRowHeight
  }

  func record(_ height: CGFloat, for id: AnyHashable, kind: Int) -> Bool {
    measured[id] = height
    guard estimates[kind] == nil else { return false }

    estimates[kind] = height
    return true
  }
}
