import AppKit
import SwiftUI

struct MenuBarMenu: View {
  @Environment(\.openSettings) private var openSettings

  var body: some View {
    Button("Open Codevisor") { MainWindowOpener.shared.show() }
    Button("Settings…", action: showSettings)
    Divider()
    Button("Quit Codevisor") { NSApp.terminate(nil) }
  }

  private func showSettings() {
    NSApp.activate()
    openSettings()
  }
}
