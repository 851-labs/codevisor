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
  @State private var detent = PresentationDetent.medium

  var body: some View {
    NavigationStack {
      ScrollView {
        if let step = model.currentStep {
          PluginAccountGuideStepPage(step: step, model: model, note: cloudSignInNote, onSubmit: primaryAction)
            .id(model.stepIndex)
            .transition(.asymmetric(insertion: .move(edge: .trailing), removal: .move(edge: .leading)))
        }
        if let loadError = model.loadError {
          PluginAccountGuideLoadError(message: loadError) { Task { await model.load() } }
            .padding(.horizontal, 20)
        }
      }
      .scrollBounceBehavior(.basedOnSize)
      .scrollDismissesKeyboard(.interactively)
      .safeAreaInset(edge: .bottom) {
        PluginAccountGuidePrimaryButton(model: model, isCheckingCloud: isCheckingCloud, action: primaryAction)
      }
      .navigationTitle(stepTitle)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { toolbar }
    }
    .presentationDetents([.medium, .large], selection: $detent)
    .presentationDragIndicator(.hidden)
    .interactiveDismissDisabled(model.hasProgress)
    .animation(.snappy(duration: 0.25), value: model.stepIndex)
    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
      detent = .large
    }
    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
      detent = .medium
    }
    .task { await model.load() }
    .task(id: model.isOnCloudSignInStep) { await waitForCloudSignIn() }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active, model.isOnCloudSignInStep { checkCloudSignIn() }
    }
  }

  private var stepTitle: String { model.currentStep?.title ?? model.title }

  @ToolbarContentBuilder
  private var toolbar: some ToolbarContent {
    ToolbarItem(placement: .principal) {
      Text(stepTitle)
        .font(.headline)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .truncationMode(.tail)
        .accessibilityAddTraits(.isHeader)
    }
    ToolbarItem(placement: .topBarLeading) {
      if model.isFirstStep {
        Button(role: .close) { dismiss() }
      } else {
        Button("Back", systemImage: "chevron.backward") { model.goBack() }
          .disabled(model.isSaving)
      }
    }
  }

  private var cloudSignInNote: String? {
    guard model.isOnCloudSignInStep else { return nil }
    return "Sign in on the computer this plugin runs on. Setup continues here once it's signed in."
  }

  private func primaryAction() {
    if model.isOnCloudSignInStep {
      checkCloudSignIn()
      return
    }
    Task {
      guard await model.continueSetup(opening: { openURL($0) }) != nil else { return }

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
    while model.isOnCloudSignInStep, !Task.isCancelled {
      try? await Task.sleep(for: cloudCheckInterval)
      if scenePhase == .active, !isCheckingCloud { await model.load() }
    }
  }

  private let cloudCheckInterval = Duration.seconds(3)
}
