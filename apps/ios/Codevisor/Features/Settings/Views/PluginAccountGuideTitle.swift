import CodevisorUI
import SwiftUI

struct PluginAccountGuideTitle: View {
  let model: PluginAccountGuideModel

  var body: some View {
    HStack(spacing: 8) {
      PluginAccountGuideIcon(model: model, side: iconSide)
        .frame(width: iconSide, height: iconSide)
        .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
        .accessibilityHidden(true)
      Text(model.title).font(.headline).lineLimit(1)
    }
    .accessibilityAddTraits(.isHeader)
  }

  private let iconSide: CGFloat = 22
}
