import SwiftUI

public struct MachineWaitView: View {
  public static let revealDelay: Duration = .milliseconds(500)

  @State private var isRevealed = false

  private let offlineMachineName: String?

  public init(offlineMachineName: String?) {
    self.offlineMachineName = offlineMachineName
  }

  public var body: some View {
    ZStack {
      Color.clear
      if let offlineMachineName {
        MachineOfflineView(name: offlineMachineName)
      } else if isRevealed {
        ProgressView()
          .controlSize(.small)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .task(id: offlineMachineName) {
      isRevealed = false
      guard offlineMachineName == nil else { return }
      guard (try? await Task.sleep(for: Self.revealDelay)) != nil else { return }
      isRevealed = true
    }
  }
}
