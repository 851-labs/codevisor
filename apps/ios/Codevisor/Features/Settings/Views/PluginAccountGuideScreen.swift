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
  @State private var openedSteps: Set<Int> = []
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
      PluginAccountGuideExplainer(
        symbol: "cloud",
        title: model.cloudSignInStep?.title ?? "Sign in to Codevisor Cloud",
        message: "\(model.cloudSignInStep?.detail ?? "") \(cloudSignInNote)",
        primaryTitle: "Check Again",
        isPrimaryEnabled: true,
        isWorking: isCheckingCloud,
        secondaryTitle: nil,
        onPrimary: checkCloudSignIn,
        onSecondary: {}
      )
    case let .link(stepIndex):
      linkExplainer(step: model.steps[stepIndex], index: stepIndex, page: page)
    case .fields:
      Form {
        ForEach(Array(fieldEntries.enumerated()), id: \.element.field.key) { position, entry in
          PluginAccountGuideFieldSection(
            field: entry.field, hint: entry.hint, showsError: entry.field.key == errorFieldKey,
            isLast: position == fieldEntries.count - 1, model: model, focusedField: $focusedField, onSubmit: submit
          )
          .id(entry.field.key)
        }
        loadErrorSection
      }
      .scrollDismissesKeyboard(.interactively)
      .onAppear { focusedField = firstEmptyField }
    }
  }

  private func linkExplainer(
    step: ServerPluginAccountGuide.Step, index: Int, page: PluginAccountGuidePage
  )
    -> some View
  {
    let opened = openedSteps.contains(index)
    let linkTitle = step.link?.title ?? step.title
    return PluginAccountGuideExplainer(
      symbol: step.symbol ?? "safari",
      title: step.title,
      message: step.hint ?? step.detail,
      primaryTitle: opened ? "Continue" : linkTitle,
      isPrimaryEnabled: model.guide != nil,
      isWorking: false,
      secondaryTitle: opened ? "Open Again" : "I've Already Done This",
      onPrimary: {
        if opened { next(after: page) } else { openLink(of: step, index: index) }
      },
      onSecondary: {
        if opened { openLink(of: step, index: index) } else { next(after: page) }
      }
    )
  }

  private struct FieldEntry {
    let field: ServerConfigField
    let hint: String?
  }

  private var fieldEntries: [FieldEntry] {
    fieldSteps.flatMap { step in
      let stepFields = model.fields(in: step)
      return stepFields.map { field in
        FieldEntry(field: field, hint: field.key == stepFields.last?.key ? step.hint : nil)
      }
    }
  }

  private var errorFieldKey: String? {
    guard model.errorMessage != nil else { return nil }
    return model.rejectedFieldKey ?? fields.last?.key
  }

  private var cloudSignInNote: String {
    "Sign in on the computer this plugin runs on. Setup continues here once it's signed in."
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
    page == .fields ? model.title : ""
  }

  @ToolbarContentBuilder
  private func toolbar(for page: PluginAccountGuidePage) -> some ToolbarContent {
    if page == pages.first {
      ToolbarItem(placement: .cancellationAction) {
        Button(role: .close, action: close)
      }
    }
    if page == .fields {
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

  private func openLink(of step: ServerPluginAccountGuide.Step, index: Int) {
    guard let link = step.link, let url = URL(string: link.url) else { return }
    openedSteps.insert(index)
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
