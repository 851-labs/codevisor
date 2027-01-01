import SwiftUI

public struct PagePills<Tab: Hashable & Sendable>: View {
  let pager: TabPager<Tab>
  let frames: [CGRect]
  let style: PagePillStyle

  public init(pager: TabPager<Tab>, frames: [CGRect], style: PagePillStyle) {
    self.pager = pager
    self.frames = frames
    self.style = style
  }

  public var body: some View {
    switch style {
    case .glass:
      placed { Capsule().fill(.clear).glassEffect(.regular, in: .capsule) }
    case .solid:
      placed { Capsule() }
    case .cutout:
      Rectangle()
        .overlay(alignment: .topLeading) { placed { Capsule() }.blendMode(.destinationOut) }
        .compositingGroup()
    }
  }

  private var pills: [PagePill] {
    guard frames.count == pager.tabs.count else { return [] }
    return pager.motion.pills(at: pager.progress, over: frames)
  }

  private func placed(_ pill: @escaping () -> some View) -> some View {
    ZStack(alignment: .topLeading) {
      ForEach(Array(pills.enumerated()), id: \.offset) { _, placement in
        pill()
          .frame(width: placement.frame.width, height: placement.frame.height)
          .offset(x: placement.frame.minX, y: placement.frame.minY)
          .opacity(placement.opacity)
      }
    }
  }
}
