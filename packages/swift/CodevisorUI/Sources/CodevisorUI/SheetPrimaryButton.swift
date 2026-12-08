#if os(macOS)
  import SwiftUI

  public struct SheetPrimaryButton: View {
    private let title: String
    private let isEnabled: Bool
    private let isBusy: Bool
    private let fillsWidth: Bool
    private let action: () -> Void

    public init(
      _ title: String,
      isEnabled: Bool = true,
      isBusy: Bool = false,
      fillsWidth: Bool = false,
      action: @escaping () -> Void
    ) {
      self.title = title
      self.isEnabled = isEnabled
      self.isBusy = isBusy
      self.fillsWidth = fillsWidth
      self.action = action
    }

    public var body: some View {
      Button(action: action) {
        ZStack {
          Text(title)
            .opacity(isBusy ? 0 : 1)
          if isBusy {
            ProgressView()
              .controlSize(.small)
          }
        }
        .frame(maxWidth: fillsWidth ? .infinity : nil)
      }
      .buttonStyle(.borderedProminent)
      .keyboardShortcut(.defaultAction)
      .disabled(!isEnabled || isBusy)
      .accessibilityLabel(title)
      .accessibilityValue(isBusy ? "In Progress" : "")
    }
  }
#endif
