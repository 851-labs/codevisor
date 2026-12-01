import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideScreen: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  @Environment(\.scenePhase) private var scenePhase
  @Bindable var model: PluginAccountGuideModel
  let onSaved: () async -> Void
  @State private var path: [PluginAccountGuidePage] = []
  @State private var isCheckingCloud = false
  @State private var openedLink = false
  @State private var confirmsDiscard = false
  @FocusState private var focusedField: String?

  var body: some View {
    NavigationStack(path: $path) {
      if let first = pages.first {
        page(first)
          .navigationDestination(for: PluginAccountGuidePage.self) { page($0) }
      }
    }
    .interactiveDismissDisabled(model.hasProgress || model.isSaving)
    .background(SheetDismissAttemptObserver { confirmsDiscard = true })
    .confirmationDialog("Discard this account?", isPresented: $confirmsDiscard, titleVisibility: .visible) {
      Button("Discard Changes", role: .destructive) { dismiss() }
      Button("Keep Editing", role: .cancel) {}
    }
    .task { await model.load() }
    .task(id: model.needsCloudSignIn) { await waitForCloudSignIn() }
    .onChange(of: scenePhase) { _, phase in returned(to: phase) }
  }

  private var pages: [PluginAccountGuidePage] { PluginAccountGuidePage.pages(in: model) }

  private var fieldSteps: [ServerPluginAccountGuide.Step] {
    model.steps.filter { !$0.fields.isEmpty && $0.id != model.cloudSignInStep?.id }
  }

  private var fields: [ServerConfigField] { fieldSteps.flatMap(model.fields(in:)) }

  private var firstEmptyField: String? {
    fields.map(\.key).first { (model.value(for: $0)?.text ?? "").isEmpty }
  }

  private func page(_ page: PluginAccountGuidePage) -> some View {
    content(for: page)
      .navigationTitle(title(for: page))
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { toolbar(for: page) }
  }

  @ViewBuilder
  private func content(for page: PluginAccountGuidePage) -> some View {
    switch page {
    case .cloud:
      Form {
        if let step = model.cloudSignInStep {
          PluginAccountGuideCloudSection(step: step, isChecking: isCheckingCloud, onCheck: checkCloudSignIn)
        }
        loadErrorSection
      }
    case let .link(stepIndex):
      PluginAccountGuideLinkPage(step: model.steps[stepIndex], model: model, onOpen: open)
    case .fields:
      Form {
        PluginAccountGuideFieldsSection(
          fields: fields, hints: fieldSteps.compactMap(\.hint), model: model, focusedField: $focusedField,
          onSubmit: submit)
        loadErrorSection
      }
      .onAppear { focusedField = firstEmptyField }
    }
  }

  @ViewBuilder
  private var loadErrorSection: some View {
    if let loadError = model.loadError {
      Section {
        Button("Try Again") { Task { await model.load() } }
      } footer: {
        Text(loadError)
      }
    }
  }

  private func title(for page: PluginAccountGuidePage) -> String {
    switch page {
    case .cloud: model.cloudSignInStep?.title ?? model.title
    case let .link(stepIndex): model.steps[stepIndex].title
    case .fields: model.title
    }
  }

  @ToolbarContentBuilder
  private func toolbar(for page: PluginAccountGuidePage) -> some ToolbarContent {
    if page == pages.first {
      ToolbarItem(placement: .cancellationAction) {
        Button(role: .close, action: close)
      }
    }
    ToolbarItem(placement: .confirmationAction) {
      if page == .fields {
        if model.isSaving {
          ProgressView()
        } else {
          Button("Connect", action: connect)
            .buttonStyle(.glassProminent)
            .disabled(!model.canConnect)
        }
      } else {
        Button("Next") { next(after: page) }
          .buttonStyle(.glassProminent)
          .disabled(!canLeave(page))
      }
    }
  }

  private func canLeave(_ page: PluginAccountGuidePage) -> Bool {
    page != .cloud && model.guide != nil
  }

  private func next(after page: PluginAccountGuidePage) {
    guard let index = pages.firstIndex(of: page), pages.indices.contains(index + 1) else { return }
    path.append(pages[index + 1])
  }

  private func close() {
    guard model.hasProgress else {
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
      if path.last == .fields { focusedField = firstEmptyField }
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
