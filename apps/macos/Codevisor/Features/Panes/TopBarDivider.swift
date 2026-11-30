import CodevisorUI
import SwiftUI

struct TopBarDivider: View {
  static let fadeDuration: TimeInterval = 0.2

  let isVisible: Bool

  var body: some View {
    Color.separatorColor
      .frame(height: 1)
      .frame(maxWidth: .infinity)
      .opacity(isVisible ? 1 : 0)
      .animation(.easeInOut(duration: Self.fadeDuration), value: isVisible)
      .allowsHitTesting(false)
  }
}
