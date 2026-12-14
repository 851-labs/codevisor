#if os(iOS)
  import SwiftUI

  public struct SheetConfirmToolbarItem: ToolbarContent {
    private let title: String
    private let isEnabled: Bool
    private let isBusy: Bool
    private let action: () -> Void

    public init(_ title: String, isEnabled: Bool = true, isBusy: Bool = false, action: @escaping () -> Void) {
      self.title = title
      self.isEnabled = isEnabled
      self.isBusy = isBusy
      self.action = action
    }

    public var body: some ToolbarContent {
      ToolbarItem(placement: .confirmationAction) {
        if isBusy {
          Button(role: .confirm, action: action) {
            ProgressView()
              .controlSize(.small)
          }
          .disabled(true)
          .accessibilityLabel(title)
          .accessibilityValue("In Progress")
        } else {
          Button(title, role: .confirm, action: action)
            .disabled(!isEnabled)
        }
      }
    }
  }
#endif
