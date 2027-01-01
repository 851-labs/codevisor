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
        Button(role: .confirm, action: action) {
          Text(title)
            .opacity(isBusy ? 0 : 1)
            .overlay {
              if isBusy { ProgressView().controlSize(.small) }
            }
        }
        .disabled(!isEnabled || isBusy)
        .accessibilityLabel(title)
        .accessibilityValue(isBusy ? "In Progress" : "")
      }
    }
  }
#endif
