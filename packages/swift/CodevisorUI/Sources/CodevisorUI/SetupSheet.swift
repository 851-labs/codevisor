#if os(macOS)
  import SwiftUI

  public struct SetupSheet<Steps: View>: View {
    private let header: SetupSheetHeader
    private let buttons: SetupSheetButtons
    private let width: SetupSheetWidth
    private let stepsInCard: Bool
    private let steps: Steps

    public init(
      symbol: String?,
      title: String,
      subtitle: String? = nil,
      primaryTitle: String?,
      cancelTitle: String = "Not Now",
      canCancel: Bool = true,
      canContinue: Bool,
      status: String? = nil,
      isBusy: Bool = false,
      onCancel: @escaping () -> Void,
      onBack: (() -> Void)? = nil,
      onContinue: @escaping () -> Void,
      onDelete: (() -> Void)? = nil,
      stepsInCard: Bool = true,
      icon: AnyView? = nil,
      width: SetupSheetWidth = .regular,
      @ViewBuilder steps: () -> Steps
    ) {
      header = SetupSheetHeader(symbol: symbol, title: title, subtitle: subtitle, icon: icon)
      buttons = SetupSheetButtons(
        primaryTitle: primaryTitle, cancelTitle: cancelTitle, canCancel: canCancel, canContinue: canContinue,
        status: status, isBusy: isBusy,
        onCancel: onCancel, onBack: onBack, onContinue: onContinue, onDelete: onDelete)
      self.width = width
      self.stepsInCard = stepsInCard
      self.steps = steps()
    }

    public var body: some View {
      SetupSheetLayout(header: header, width: width) {
        if stepsInCard {
          PermissionCard { steps }
        } else {
          steps
        }
      } footer: {
        buttons
      }
    }
  }

  struct SetupSheetButtons: View {
    let primaryTitle: String?
    let cancelTitle: String
    let canCancel: Bool
    let canContinue: Bool
    let status: String?
    let isBusy: Bool
    let onCancel: () -> Void
    let onBack: (() -> Void)?
    let onContinue: () -> Void
    let onDelete: (() -> Void)?

    var body: some View {
      Button(cancelTitle, action: onCancel)
        .keyboardShortcut(.cancelAction)
        .disabled(!canCancel)
      if let onDelete {
        Button("Delete", role: .destructive, action: onDelete)
          .foregroundStyle(.red)
          .disabled(isBusy || status != nil)
      }
      Spacer()
      if let status {
        SheetActivityLabel(status)
      }
      if let onBack {
        Button("Back", action: onBack)
      }
      if let primaryTitle {
        SheetPrimaryButton(primaryTitle, isEnabled: canContinue, isBusy: isBusy, action: onContinue)
          .animation(.snappy(duration: 0.2), value: canContinue)
      }
    }
  }
#endif
