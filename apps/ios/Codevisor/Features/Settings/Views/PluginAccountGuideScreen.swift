import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountGuideScreen: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase
  @Bindable var model: PluginAccountGuideModel
  let onSaved: () async -> Void
  @State private var isCheckingCloud = false

  var body: some View {
    NavigationStack(path: path) {
      step(at: model.firstStepIndex)
        .navigationDestination(for: Int.self) { step(at: $0) }
    }
    .interactiveDismissDisabled(model.isSaving)
    .task { await model.load() }
    .task(id: model.isOnCloudSignInStep) { await waitForCloudSignIn() }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active, model.isOnCloudSignInStep { checkCloudSignIn() }
    }
  }

  private var path: Binding<[Int]> {
    Binding(
      get: { Array(model.steps.indices.filter { $0 > model.firstStepIndex && $0 <= model.stepIndex }) },
      set: { model.revisit(stepAt: $0.last ?? model.firstStepIndex) }
    )
  }

  private func step(at index: Int) -> some View {
    PluginAccountGuideStepForm(
      model: model,
      index: index,
      isCheckingCloud: isCheckingCloud,
      onCheckCloud: checkCloudSignIn,
      onNext: next,
      onClose: { dismiss() }
    )
  }

  private func next() {
    guard model.canContinue else { return }
    guard model.isLastStep else {
      model.goForward()
      return
    }
    Task {
      guard await model.save() != nil else { return }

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
