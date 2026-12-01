import CodevisorCore
import CodevisorUI
import SwiftUI

struct PluginAccountsSheets: ViewModifier {
  @Environment(AppEnvironment.self) private var environment: AppEnvironment?
  let model: PluginAccountsModel?
  @Binding var editing: PluginAccountEditing?
  @Binding var guiding: PluginAccountGuideModel?

  func body(content: Content) -> some View {
    content
      .onChange(of: environment?.pluginAccountsRevision) { Task { await model?.reload() } }
      .sheet(item: $editing) { editing in
        if let model { PluginAccountEditorScreen(editing: editing, model: model) }
      }
      .sheet(item: $guiding) { PluginAccountGuideScreen(model: $0) { await model?.reload() } }
      .task(id: model?.hasLoaded) { offerFirstRunGuide() }
  }

  private func offerFirstRunGuide() {
    guard let model, guiding == nil else { return }
    guiding = model.takeFirstRunGuide()
    if guiding == nil, editing == nil { editing = model.takeFirstRunEditing() }
  }
}
