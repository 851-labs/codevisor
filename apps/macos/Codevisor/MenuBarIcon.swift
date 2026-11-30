import CodevisorUI
import SwiftUI

struct MenuBarIcon: View {
  private static let pointSize: CGFloat = 18

  @Environment(\.openWindow) private var openWindow

  var body: some View {
    mark
      .accessibilityLabel("Codevisor")
      .onAppear { MainWindowOpener.shared.register(openWindow) }
  }

  private var mark: Image {
    guard let sized = CodevisorSymbol.codevisorMark.nsImage(pointSize: Self.pointSize) else {
      return CodevisorSymbol.codevisorMark.image
    }
    return Image(nsImage: sized)
  }
}
