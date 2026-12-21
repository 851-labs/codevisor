import SwiftUI

public struct ComposerAccessoryRow: Layout {
  public static let iconSize: CGFloat = 13

  #if os(macOS)
    public static let height: CGFloat = 28
    private static let centersControls = true
  #else
    public static let height = Typography.minimumInteractiveTargetSize
    private static let centersControls = false
  #endif

  public init() {}

  public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.replacingUnspecifiedDimensions().width
    let layout = placement(width: width, subviews: subviews)
    return CGSize(width: width, height: layout.pillsTop + Self.height)
  }

  public func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard let pills = subviews.first else { return }
    let layout = placement(width: bounds.width, subviews: subviews)
    let midY = bounds.minY + Self.height / 2
    pills.place(
      at: CGPoint(x: bounds.minX, y: midY + layout.pillsTop), anchor: .leading,
      proposal: ProposedViewSize(width: bounds.width, height: Self.height))
    guard subviews.count > 1, let controls = subviews.last else { return }
    controls.place(
      at: CGPoint(x: bounds.minX + layout.controlsLeft, y: midY), anchor: .leading, proposal: .unspecified)
  }

  private func placement(width: CGFloat, subviews: Subviews) -> Placement {
    let pillsWidth = subviews.first?.sizeThatFits(.unspecified).width ?? 0
    let controlsWidth = subviews.count > 1 ? subviews.last?.sizeThatFits(.unspecified).width : nil
    return Placement(
      width: width, pillsWidth: pillsWidth, controlsWidth: controlsWidth ?? 0, centersControls: Self.centersControls)
  }

  struct Placement {
    let pillsTop: CGFloat
    let controlsLeft: CGFloat

    init(width: CGFloat, pillsWidth: CGFloat, controlsWidth: CGFloat, centersControls: Bool) {
      let gap = ComposerGlassStyle.clusterSpacing
      let trailing = max(0, width - controlsWidth)
      let preferred = centersControls ? trailing / 2 : trailing
      let fits = controlsWidth == 0 || pillsWidth + gap <= trailing
      pillsTop = fits ? 0 : ComposerAccessoryRow.height + gap
      controlsLeft = fits ? max(preferred, pillsWidth + gap) : preferred
    }
  }
}
