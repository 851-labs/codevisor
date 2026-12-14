import CodevisorCore
import SwiftUI

#if os(macOS)
  import AppKit
#else
  import UIKit
#endif

struct HarnessProviderSignInSheet: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Environment(\.harnessSignInStepView) private var signInStepView

  @State private var draft: HarnessProviderSignInDraft
  private let configuredIds: Set<String>
  private let onComplete: () async -> Void
  #if os(macOS)
    @State private var choosing: Bool
  #endif

  init(accounts: HarnessProviderAccounts, providerId: String?, onComplete: @escaping () async -> Void) {
    _draft = State(
      initialValue: HarnessProviderSignInDraft(
        providers: accounts.available, providerId: providerId, backend: accounts.backend))
    configuredIds = Set(accounts.configured.map(\.id))
    self.onComplete = onComplete
    #if os(macOS)
      _choosing = State(initialValue: providerId == nil)
    #endif
  }

  private var title: String {
    #if os(macOS)
      return draft.provider?.name ?? "Add Provider"
    #else
      if draft.signIn != nil { return draft.provider?.name ?? "Sign In" }
      return draft.isReplacing ? "Replace Credential" : "Add Provider"
    #endif
  }

  var body: some View {
    Group {
      if let signInStep, let signInStepView {
        signInStepView.make(signInStep)
      } else {
        form
      }
    }
    .interactiveDismissDisabled(draft.isWorking)
    .task(id: draft.signIn?.id) { await draft.follow() }
    .onChange(of: draft.pageToOpen) { _, page in
      if let page { openURL(page) }
    }
    .onChange(of: draft.isComplete) { _, complete in
      guard complete else { return }
      dismiss()
      Task { await onComplete() }
    }
    .onDisappear { Task { await draft.dismissed() } }
  }

  private var signInStep: HarnessSignInStep? {
    guard let signIn = draft.signIn, let kind = stepKind(signIn) else { return nil }
    return HarnessSignInStep(
      id: signIn.id, title: signIn.harnessName ?? draft.provider?.name ?? "Provider", kind: kind,
      url: signIn.url, userCode: signIn.userCode, instructions: signIn.instructions,
      submit: { await draft.submitCode($0) },
      cancel: { Task { await draft.cancelSignIn() } })
  }

  private func stepKind(_ signIn: HarnessProviderSignIn) -> HarnessSignInStep.Kind? {
    if signIn.asksForCode { return .pasteCode }
    guard signIn.waitsForBrowser else { return nil }
    return signIn.userCode == nil ? .browser : .deviceCode
  }

  private var backgroundStatus: String? {
    draft.actionTitle == nil ? draft.status : nil
  }

  #if os(macOS)
    @ViewBuilder
    private var form: some View {
      if choosing {
        HarnessProviderChooser(
          title: "Add Provider", providers: draft.providers, configuredIds: configuredIds, choose: choose
        )
        .sheetFooter { footer }
        .sheetSize(.list)
      } else {
        content
          .setupSheetFormFitting()
          .padding(20)
          .sheetTitle(title)
          .sheetFooter { footer }
          .frame(width: SheetMetrics.list.width.ideal)
      }
    }

    private var footer: some View {
      SheetFooter(status: backgroundStatus, back: backAction) {
        Button("Cancel", role: .cancel) { dismiss() }
          .keyboardShortcut(.cancelAction)
          .disabled(draft.isWorking)
        if !choosing, let actionTitle = draft.actionTitle {
          SheetPrimaryButton(actionTitle, isEnabled: draft.canSubmit, isBusy: draft.isWorking) { submit() }
        }
      }
    }

    private var backAction: (() -> Void)? {
      guard !choosing, !draft.isReplacing, draft.signIn == nil, !draft.isWorking else { return nil }
      return { choosing = true }
    }

    private func choose(_ providerId: String) {
      draft.providerId = providerId
      choosing = false
    }
  #else
    private var form: some View {
      NavigationStack {
        content.navigationTitle(title)
          .navigationBarTitleDisplayMode(.inline)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) {
              Button("Cancel", systemImage: "xmark", role: .cancel) { dismiss() }
                .labelStyle(.iconOnly)
                .disabled(draft.isWorking)
            }
            if let actionTitle = draft.actionTitle {
              SheetConfirmToolbarItem(actionTitle, isEnabled: draft.canSubmit, isBusy: draft.isWorking) {
                submit()
              }
            }
          }
      }
      .sheetStatus(backgroundStatus)
    }
  #endif

  @ViewBuilder
  private var content: some View {
    if let signIn = draft.signIn {
      Form {
        errorSection
        Section { progress(signIn) }
      }
      .formStyle(.grouped)
    } else {
      #if os(macOS)
        Form {
          errorSection
          Section {
            if hasAuthentication {
              authentication
            } else if let method = draft.method {
              LabeledContent("Sign In With", value: method.label)
            }
          }
        }
        .formStyle(.grouped)
      #else
        Form {
          errorSection
          Section("Provider") {
            NavigationLink {
              HarnessProviderPicker(
                providers: draft.providers.map {
                  .init(id: $0.id, name: $0.name, isConfigured: configuredIds.contains($0.id))
                },
                selection: $draft.providerId)
            } label: {
              LabeledContent("Provider", value: draft.provider?.name ?? "Choose…")
            }
          }
          if hasAuthentication {
            Section("Authentication") { authentication }
          }
        }
      #endif
    }
  }

  private var hasAuthentication: Bool {
    guard let provider = draft.provider else { return false }
    return provider.methods.count > 1 || !draft.visiblePrompts.isEmpty || draft.method?.kind == .apiKey
  }

  @ViewBuilder
  private var errorSection: some View {
    if let error = draft.errorMessage {
      Section {
        Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
      }
    }
  }

  @ViewBuilder
  private var authentication: some View {
    if let provider = draft.provider, provider.methods.count > 1 {
      Picker("Method", selection: $draft.methodId) {
        ForEach(provider.methods) { method in Text(method.label).tag(method.id) }
      }
      #if os(macOS)
        .pickerStyle(.menu)
      #endif
    }
    ForEach(draft.visiblePrompts) { prompt in
      field(prompt, text: inputBinding(prompt.id))
    }
    if draft.method?.kind == .apiKey {
      SecureField("API Key", text: $draft.apiKey, prompt: Text("Paste your API key"))
        .privacySensitive()
        .autocorrectionDisabled()
        .onSubmit { submit() }
    }
  }

  @ViewBuilder
  private func progress(_ signIn: HarnessProviderSignIn) -> some View {
    if let instructions = signIn.instructions {
      Text(instructions).foregroundStyle(.secondary)
    }
    if let code = signIn.userCode {
      LabeledContent("Code") {
        HStack {
          Text(code).font(.headline.monospaced()).textSelection(.enabled)
          Button("Copy Code", systemImage: "doc.on.doc") { copy(code) }
            .labelStyle(.iconOnly)
            .buttonStyle(.borderless)
        }
      }
    }
    if let page = signIn.url.flatMap(URL.init(string:)) {
      Button("Open Sign-In Page") { openURL(page) }
    }
    if signIn.state == .waiting, let prompt = signIn.prompt {
      field(prompt, text: $draft.answer)
    }
  }

  @ViewBuilder
  private func field(_ prompt: HarnessProviderPrompt, text: Binding<String>) -> some View {
    switch prompt.kind {
    case .select:
      Picker(prompt.message, selection: text) {
        ForEach(prompt.options) { option in Text(option.label).tag(option.value) }
      }
      #if os(macOS)
        .pickerStyle(.menu)
      #endif
    case .secret, .code:
      SecureField(prompt.placeholder ?? prompt.message, text: text)
        .privacySensitive()
        .autocorrectionDisabled()
        .onSubmit { submit() }
    case .text:
      TextField(prompt.message, text: text, prompt: prompt.placeholder.map(Text.init))
        .onSubmit { submit() }
        #if os(iOS)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
        #endif
    }
  }

  private func inputBinding(_ key: String) -> Binding<String> {
    Binding(get: { draft.inputs[key] ?? "" }, set: { draft.inputs[key] = $0 })
  }

  private func submit() {
    Task { await draft.submit() }
  }

  private func copy(_ value: String) {
    #if os(macOS)
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(value, forType: .string)
    #else
      UIPasteboard.general.string = value
    #endif
  }

}
