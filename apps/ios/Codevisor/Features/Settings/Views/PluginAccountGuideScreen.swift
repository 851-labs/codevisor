import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideScreen: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Environment(\.scenePhase) private var scenePhase
  @Bindable var model: PluginAccountGuideModel
  let onSaved: () async -> Void
  @State private var isCheckingCloud = false
  @State private var openedLink = false
  @State private var confirmsDiscard = false
  @FocusState private var focusedField: String?

  var body: some View {
    NavigationStack {
      ScrollViewReader { scroller in
        Form {
          ForEach(Array(model.steps.enumerated()), id: \.element.id) { index, step in
            PluginAccountGuideSection(
              step: step,
              isCloudStep: isCloudStep(index),
              model: model,
              isCheckingCloud: isCheckingCloud,
              showsError: index == errorStepIndex,
              focusedField: $focusedField,
              onCheckCloud: checkCloudSignIn,
              onOpen: open,
              onSubmit: submit
            )
          }
          if let loadError = model.loadError {
            Section {
              Button("Try Again") { Task { await model.load() } }
            } footer: {
              Text(loadError)
            }
          }
        }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: model.errorMessage) { _, message in
          guard message != nil, let index = errorStepIndex else { return }
          withAnimation { scroller.scrollTo(errorAnchor(index), anchor: .center) }
        }
      }
      .navigationTitle(model.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { toolbar }
    }
    .interactiveDismissDisabled(hasTypedValues || model.isSaving)
    .background(SheetDismissAttemptObserver { confirmsDiscard = true })
    .confirmationDialog("Discard this account?", isPresented: $confirmsDiscard, titleVisibility: .visible) {
      Button("Discard Changes", role: .destructive) { dismiss() }
      Button("Keep Editing", role: .cancel) {}
    }
    .task { await model.load() }
    .task(id: model.needsCloudSignIn) { await waitForCloudSignIn() }
    .onChange(of: scenePhase) { _, phase in returned(to: phase) }
  }

  @ToolbarContentBuilder
  private var toolbar: some ToolbarContent {
    ToolbarItem(placement: .cancellationAction) {
      Button(role: .close, action: close)
    }
    ToolbarItem(placement: .confirmationAction) {
      if model.isSaving {
        ProgressView()
      } else {
        Button("Connect", action: connect)
          .buttonStyle(.glassProminent)
          .disabled(!model.canConnect)
      }
    }
  }

  private var hasTypedValues: Bool { model.hasProgress }

  private var errorStepIndex: Int? {
    guard model.errorMessage != nil else { return nil }
    guard let key = model.rejectedFieldKey else { return model.steps.indices.last }
    return model.steps.firstIndex { $0.fields.contains(key) }
  }

  private var fieldKeysInOrder: [String] { model.steps.flatMap { model.fields(in: $0).map(\.key) } }

  private var firstEmptyField: String? {
    fieldKeysInOrder.first { (model.value(for: $0)?.text ?? "").isEmpty }
  }

  private func errorAnchor(_ index: Int) -> String { "error-\(index)" }

  private func isCloudStep(_ index: Int) -> Bool { index == 0 && model.cloudSignInStep != nil }

  private func close() {
    guard hasTypedValues else {
      dismiss()
      return
    }
    confirmsDiscard = true
  }

  private func open(_ url: URL) {
    openedLink = true
    openURL(url)
  }

  private func returned(to phase: ScenePhase) {
    guard phase == .active else { return }
    if model.needsCloudSignIn { checkCloudSignIn() }
    if openedLink {
      openedLink = false
      focusedField = firstEmptyField
    }
  }

  private func submit() {
    if let next = firstEmptyField {
      focusedField = next
      return
    }
    connect()
  }

  private func connect() {
    guard model.canConnect else { return }
    focusedField = nil
    Task {
      guard await model.connect() != nil else { return }

      await onSaved()
      dismiss()
    }
  }

  private func checkCloudSignIn() {
    guard !isCheckingCloud else { return }
    isCheckingCloud = true
    Task {
      await model.load()
      isCheckingCloud = false
    }
  }

  private func waitForCloudSignIn() async {
    while model.needsCloudSignIn, !Task.isCancelled {
      try? await Task.sleep(for: cloudCheckInterval)
      if scenePhase == .active, !isCheckingCloud { await model.load() }
    }
  }

  private let cloudCheckInterval = Duration.seconds(3)
}
