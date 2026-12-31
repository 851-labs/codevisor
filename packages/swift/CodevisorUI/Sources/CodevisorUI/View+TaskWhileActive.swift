import SwiftUI

extension View {
  public func task(whileActive isActive: Bool, _ action: @escaping @MainActor () async -> Void) -> some View {
    task(id: isActive) {
      guard isActive else { return }
      await action()
    }
  }
}
