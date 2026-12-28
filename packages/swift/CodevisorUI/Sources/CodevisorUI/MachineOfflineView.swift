import SwiftUI

public struct MachineOfflineView: View {
  private let name: String

  public init(name: String) {
    self.name = name
  }

  public var body: some View {
    Label("\(name) is offline", systemImage: "wifi.slash")
      .font(.callout)
      .foregroundStyle(.secondary)
      .multilineTextAlignment(.center)
      .padding()
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .allowsHitTesting(false)
  }
}
