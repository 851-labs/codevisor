import SwiftUI

extension CloudEmailAuthPage {
  @ViewBuilder
  var platformBody: some View {
    #if os(iOS)
      Form {
        Section {
          fields
          if step == .passwordReset { successMessage }
        } footer: {
          if let subtitle { Text(subtitle) }
          if step == .signUp { termsNotice }
        }
        if hasStatusMessage {
          Section { statusMessages }
        }
        if hasSecondaryActions {
          Section { secondaryButtons }
            .foregroundStyle(.tint)
            .disabled(model.isBusy)
        }
      }
      .buttonStyle(.automatic)
      .scrollDismissesKeyboard(.interactively)
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          if step == .signIn { Button("Cancel", action: cancelAction) }
        }
        ToolbarItem(placement: .confirmationAction) {
          if model.isBusy {
            ProgressView().accessibilityLabel("Working")
          } else {
            submitButton.buttonStyle(.borderedProminent)
          }
        }
      }
    #else
      SetupSheetLayout(header: SetupSheetHeader(symbol: nil, title: title, subtitle: subtitle)) {
        VStack(spacing: 16) {
          SetupSheetForm { Section { fields } }
          if step == .passwordReset { successMessage }
          if hasStatusMessage {
            VStack(alignment: .leading, spacing: 8) { statusMessages }
              .frame(maxWidth: .infinity, alignment: .leading)
          }
          if hasSecondaryActions {
            macOSSecondaryActions
              .buttonStyle(.link)
              .font(.callout)
              .disabled(model.isBusy)
          }
          if step == .signUp {
            termsNotice.font(.footnote).foregroundStyle(.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      } footer: {
        Button("Cancel", action: cancelAction)
          .keyboardShortcut(.cancelAction)
        Spacer()
        if model.isBusy { ProgressView().controlSize(.small) }
        if !model.navigationPath.isEmpty {
          Button("Back") { navigate(Array(model.navigationPath.dropLast())) }
        }
        submitButton
          .buttonStyle(.borderedProminent)
          .keyboardShortcut(.defaultAction)
      }
    #endif
  }

  #if os(macOS)
    @ViewBuilder
    private var macOSSecondaryActions: some View {
      if step == .signIn {
        HStack {
          Button("Forgot password?") { navigate([.forgotPassword]) }
          Spacer()
          Button("Create an account") { navigate([.signUp]) }
        }
      } else {
        VStack(spacing: 8) { secondaryButtons }
      }
    }
  #endif

  private var hasStatusMessage: Bool { model.errorMessage != nil || model.notice != nil }

}
