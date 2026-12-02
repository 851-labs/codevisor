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
      Button("Discard Changes", role: .destructive) { Task { await closeWithoutSaveOffer() } }
      Button("Keep Editing", role: .cancel) {}
    }
    .task { await model.load() }
    .task(id: model.needsCloudSignIn) { await waitForCloudSignIn() }
    .onChange(of: scenePhase) { _, phase in returned(to: phase) }
  }

  private var pages: [PluginAccountGuidePage] { PluginAccountGuidePage.pages(in: model) }

  private var currentPage: PluginAccountGuidePage? { path.last ?? pages.first }

  private func fieldEntries(on page: PluginAccountGuidePage) -> [FieldEntry] {
    guard case let .form(stepIndices) = page else { return [] }
    return stepIndices.flatMap { index in
      let step = model.steps[index]
      let stepFields = model.fields(in: step)
      return stepFields.map { field in
        FieldEntry(field: field, hint: field.key == stepFields.last?.key ? step.hint : nil)
      }
    }
  }

  private func firstEmptyField(on page: PluginAccountGuidePage?) -> String? {
    guard let page else { return nil }
    return fieldEntries(on: page).map(\.field.key).first { (model.value(for: $0)?.text ?? "").isEmpty }
  }

  private func isLastPage(_ page: PluginAccountGuidePage) -> Bool { page == pages.last }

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
      linkExplainer(step: model.steps[stepIndex], page: page)
    case .form:
      let entries = fieldEntries(on: page)
      Form {
        ForEach(Array(entries.enumerated()), id: \.element.field.key) { position, entry in
          PluginAccountGuideFieldSection(
            field: entry.field, hint: entry.hint, showsError: entry.field.key == errorFieldKey,
            isLast: position == entries.count - 1 && isLastPage(page), model: model, focusedField: $focusedField,
            onSubmit: { submit(on: page) }
          )
          .id(entry.field.key)
        }
        loadErrorSection
      }
      .scrollDismissesKeyboard(.interactively)
      .onAppear { focusedField = firstEmptyField(on: page) }
    }
  }

  private func linkExplainer(step: ServerPluginAccountGuide.Step, page: PluginAccountGuidePage) -> some View {
    PluginAccountGuideExplainer(
      symbol: step.symbol ?? "safari",
      title: step.title,
      message: step.hint ?? step.detail,
      primaryTitle: step.link?.title ?? step.title,
      primarySymbol: "arrow.up.right.square",
      isPrimaryEnabled: model.guide != nil,
      isWorking: false,
      secondaryTitle: "I've Already Done This",
      onPrimary: {
        openLink(of: step)
        next(after: page)
      },
      onSecondary: { next(after: page) }
    )
  }

  private struct FieldEntry {
    let field: ServerConfigField
    let hint: String?
  }

  private var errorFieldKey: String? {
    guard model.errorMessage != nil else { return nil }
    return model.rejectedFieldKey ?? pages.last.flatMap { fieldEntries(on: $0).last?.field.key }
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
    page.isForm ? model.title : ""
  }

  @ToolbarContentBuilder
  private func toolbar(for page: PluginAccountGuidePage) -> some ToolbarContent {
    if page == pages.first {
      ToolbarItem(placement: .cancellationAction) {
        Button(role: .close, action: close)
      }
    }
    if page.isForm, isLastPage(page) {
      ToolbarItem(placement: .confirmationAction) {
        if model.isSaving {
          ProgressView()
        } else {
          Button("Connect", action: connect)
            .buttonStyle(.glassProminent)
            .disabled(!model.canConnect)
        }
      }
    } else if page.isForm {
      ToolbarItem(placement: .confirmationAction) {
        Button("Next") { next(after: page) }
          .buttonStyle(.glassProminent)
          .disabled(firstEmptyField(on: page) != nil || model.guide == nil)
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

  private func openLink(of step: ServerPluginAccountGuide.Step) {
    guard let link = step.link, let url = model.url(of: link) else { return }
    openedLink = true
    openURL(url)
  }

  private func returned(to phase: ScenePhase) {
    guard phase == .active else { return }
    if model.needsCloudSignIn { checkCloudSignIn() }
    if openedLink {
      openedLink = false
      if currentPage?.isForm == true { focusedField = firstEmptyField(on: currentPage) }
    }
  }

  private func submit(on page: PluginAccountGuidePage) {
    if let next = firstEmptyField(on: page) {
      focusedField = next
      return
    }
    if isLastPage(page) {
      connect()
    } else {
      next(after: page)
    }
  }

  private func connect() {
    guard model.canConnect else { return }
    focusedField = nil
    Task {
      guard await model.connect() != nil else {
        showRejectedField()
        return
      }

      await onSaved()
      await closeWithoutSaveOffer()
    }
  }

  private func showRejectedField() {
    guard let key = model.rejectedFieldKey,
      let page = pages.first(where: { page in fieldEntries(on: page).contains { $0.field.key == key } }),
      page != currentPage, let index = pages.firstIndex(of: page)
    else { return }
    path = Array(pages.dropFirst().prefix(index))
  }

  private func closeWithoutSaveOffer() async {
    focusedField = nil
    model.clearSecretValues()
    try? await Task.sleep(for: .milliseconds(100))
    dismiss()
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
