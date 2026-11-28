import SwiftUI

struct OpenAtLoginRow: View {
  @State private var loginItem = LoginItem()

  var body: some View {
    Toggle("Open at login", isOn: opensAtLogin)
      .toggleStyle(.switch)
      .modifier(PermissionPolling { await loginItem.refresh() })
  }

  private var opensAtLogin: Binding<Bool> {
    Binding(
      get: { loginItem.opensAtLogin },
      set: { opens in Task { await loginItem.setOpensAtLogin(opens) } }
    )
  }
}
