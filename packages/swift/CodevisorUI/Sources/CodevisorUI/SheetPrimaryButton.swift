#if os(macOS)
  import SwiftUI

  public struct SheetPrimaryButton: View {
    private let title: String
    private let isEnabled: Bool
    private let fillsWidth: Bool
    private let action: () -> Void

    public init(
      _ title: String, isEnabled: Bool = true, fillsWidth: Bool = false, action: @escaping () -> Void
    ) {
      self.title = title
      self.isEnabled = isEnabled
      self.fillsWidth = fillsWidth
      self.action = action
    }

    public var body: some View {
      Button(action: action) {
        Text(title).frame(maxWidth: fillsWidth ? .infinity : nil)
      }
      .buttonStyle(.borderedProminent)
      .keyboardShortcut(.defaultAction)
      .disabled(!isEnabled)
    }
  }
#endif
