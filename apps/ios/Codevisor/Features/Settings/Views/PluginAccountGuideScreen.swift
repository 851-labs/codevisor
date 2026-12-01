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

  var body: some View {
    NavigationStack {
      ScrollViewReader { scroller in
        ScrollView {
          VStack(spacing: 20) {
            PluginAccountGuideStepList(model: model, cloudSignInNote: cloudSignInNote, onSubmit: primaryAction)
            if let loadError = model.loadError {
              PluginAccountGuideLoadError(message: loadError) { Task { await model.load() } }
            }
          }
          .padding(.horizontal, 16)
          .padding(.top, 8)
          .padding(.bottom, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: model.stepIndex) { revealCurrentStep(scroller) }
        .onChange(of: model.errorMessage) { revealCurrentStep(scroller) }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
          revealCurrentStep(scroller)
        }
      }
      .background(Color(.systemGroupedBackground))
      .safeAreaInset(edge: .bottom) {
        PluginAccountGuidePrimaryButton(model: model, isCheckingCloud: isCheckingCloud, action: primaryAction)
      }
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { toolbar }
    }
    .interactiveDismissDisabled(model.hasProgress)
    .animation(.snappy(duration: 0.2), value: model.stepIndex)
    .task { await model.load() }
    .task(id: model.isOnCloudSignInStep) { await waitForCloudSignIn() }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active, model.isOnCloudSignInStep { checkCloudSignIn() }
    }
  }

  @ToolbarContentBuilder
  private var toolbar: some ToolbarContent {
    ToolbarItem(placement: .topBarLeading) {
      if !model.isFirstStep {
        Button("Back", systemImage: "chevron.backward") { model.goBack() }
          .labelStyle(.iconOnly)
          .disabled(model.isSaving)
      }
    }
    ToolbarItem(placement: .principal) {
      PluginAccountGuideTitle(model: model)
    }
    ToolbarItem(placement: .topBarTrailing) {
      Button("Close", systemImage: "xmark", role: .cancel) { dismiss() }
        .labelStyle(.iconOnly)
    }
  }

  private var cloudSignInNote: String {
    "Sign in on the computer this plugin runs on. Setup continues here once it's signed in."
  }

  private func revealCurrentStep(_ scroller: ScrollViewProxy) {
    withAnimation(.snappy(duration: 0.25)) { scroller.scrollTo(model.stepIndex, anchor: .bottom) }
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
