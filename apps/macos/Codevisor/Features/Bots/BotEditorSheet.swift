import ACPKit
import CodevisorCore
import CodevisorUI
import SwiftUI

struct BotEditorSheet: View {
  private static let avatarSize: CGFloat = 72

  private struct ModelChoice: Hashable {
    let harnessId: String
    let value: String
  }

  @Environment(\.dismiss) private var dismiss
  @State private var editor: BotEditorModel
  @State private var showingNewProject = false
  @State private var editsMascot = false
  private let environment: AppEnvironment
  private let store: SessionStore?
  let onSaved: (Bot) -> Void

  init(
    target: BotEditorTarget, environment: AppEnvironment, store: SessionStore?, onSaved: @escaping (Bot) -> Void
  ) {
    self.environment = environment
    self.store = store
    self.onSaved = onSaved
    _editor = State(initialValue: BotEditorModel(target: target, environment: environment))
  }

  private var isCreating: Bool { editor.editedBot == nil }

  var body: some View {
    SetupSheet(
      symbol: nil,
      title: headerTitle,
      subtitle: isCreating ? nil : subtitle,
      primaryTitle: confirmTitle,
      cancelTitle: "Cancel",
      canCancel: editor.canCancel,
      canContinue: editor.canSave,
      isBusy: editor.isSaving,
      onCancel: {
        editor.cancelStartup()
        dismiss()
      },
      onContinue: { Task { await save() } },
      stepsInCard: false,
      icon: AnyView(BotEditableAvatar(editor: editor, size: Self.avatarSize) { editsMascot = true })
    ) {
      SetupSheetForm {
        Section { identityFields }
        if editor.showsProjects {
          projectsSection
        }
        if let bot = editor.editedBot {
          editedBotModelSection(bot)
        } else {
          modelSection
        }
        if editor.forkedBot != nil {
          agentsSection
        }
        if let errorMessage = editor.errorMessage {
          Section {
            Text(errorMessage)
              .foregroundStyle(.red)
              .textSelection(.enabled)
          }
        }
      }
      .disabled(editor.isSaving || editor.needsWorkspaceLink)
    }
    .interactiveDismissDisabled(editor.isSaving)
    .task(id: editor.modelCatalogKey) { await editor.loadModels() }
    .sheet(isPresented: isShowingProjectSetup) {
      if let setup = editor.projectSetup.setup {
        ProjectSetupSheet(setup: setup)
      }
    }
    .sheet(isPresented: $showingNewProject) {
      NewProjectSheet(serverId: editor.serverId) { project in
        Task { await editor.addNewProject(project) }
      }
      .environment(environment)
    }
    .sheet(isPresented: $editsMascot) { mascotEditor }
  }

  @ViewBuilder
  private var identityFields: some View {
    @Bindable var editor = editor
    TextField("Name", text: $editor.name, prompt: Text("Bot name"))
    LabeledContent("Machine") {
      if editor.canChangeMachine {
        MachineRunPicker(
          controller: environment.machines,
          machines: editor.machines,
          selectedMachine: environment.machines.chatMachine(for: editor.serverId),
          sandboxChoices: editor.sandboxChoices,
          sandbox: editor.sandboxTarget,
          isChecking: editor.sandboxAvailability == .checking,
          selection: machineSelection
        )
        .task(id: environment.machines.sandboxProfilesLoadKey(composerId: editor.serverId)) {
          await environment.loadSandboxProfiles(onMachine: editor.serverId)
        }
      } else {
        Text(editor.machineName)
      }
    }
    if let message = editor.sandboxNotice, !editor.needsWorkspaceLink {
      Text(message).foregroundStyle(.secondary)
    }
  }

  private var machineSelection: Binding<MachinePickerTarget> {
    Binding(
      get: { editor.sandboxTarget.map { .sandbox($0.id) } ?? .machine(editor.serverId) },
      set: { selection in
        switch selection {
        case let .machine(id): editor.selectMachine(id)
        case let .sandbox(id): editor.selectSandbox(id)
        }
      }
    )
  }

  private var createTitle: String {
    editor.forkedBot == nil ? "New Bot" : "Fork Bot"
  }

  private var confirmTitle: String {
    if editor.needsWorkspaceLink { return "Retry" }
    if editor.forkedBot != nil { return "Fork" }
    return isCreating ? "Create" : "Save"
  }

  private var agentsSection: some View {
    @Bindable var editor = editor
    return Section {
      Toggle("Transfer All Agents", isOn: $editor.movesAgents)
    } header: {
      Text("Agents")
    } footer: {
      Text(editor.transferAgentsDetail)
        .foregroundStyle(.secondary)
    }
  }

  private var headerTitle: String {
    guard !isCreating else { return createTitle }
    return editor.trimmedName.isEmpty ? "New Bot" : editor.trimmedName
  }

  private var mascotEditor: some View {
    BotMascotEditorSheet(mascot: editor.mascot, options: editor.mascotOptions) { editor.mascot = $0 }
  }

  private var subtitle: String {
    let count = editor.projectCount
    return count == 1 ? "\(editor.machineName) · 1 project" : "\(editor.machineName) · \(count) projects"
  }

  @ViewBuilder
  private var projectsSection: some View {
    Section {
      if editor.eligibleProjects.isEmpty {
        Text("This machine has no git projects yet.")
          .foregroundStyle(.secondary)
      } else if editor.selectedProjects.isEmpty {
        Text("No projects yet.")
          .foregroundStyle(.secondary)
      } else {
        ForEach(editor.selectedProjects) { project in
          projectRow(project)
        }
      }
    } header: {
      Text("Projects")
    } footer: {
      HStack {
        Spacer()
        addProjectMenu
      }
    }
  }

  private var addProjectMenu: some View {
    Menu("Add Project") {
      ForEach(editor.addableProjectGroups) { group in
        Button(group.name) { Task { await editor.addProject(from: group) } }
      }
      Divider()
      Button("New Project…") { showingNewProject = true }
    }
    .fixedSize()
  }

  private var isShowingProjectSetup: Binding<Bool> {
    Binding(
      get: { editor.projectSetup.isPresented },
      set: { presented in
        if !presented { editor.projectSetup.dismiss() }
      }
    )
  }

  private func projectRow(_ project: Project) -> some View {
    HStack {
      Label(project.name, systemImage: EntitySystemSymbol.project)
      Spacer()
      if editor.changingProjectIds.contains(project.id) {
        ProgressView().controlSize(.small)
      } else {
        Button("Remove") {
          Task { await editor.removeProject(project.id) }
        }
        .controlSize(.small)
        .help("Remove \(project.name) from this bot")
        .accessibilityLabel("Remove \(project.name)")
      }
    }
  }

  @ViewBuilder
  private var modelSection: some View {
    Section("Model") {
      if let models = editor.models, !models.harnesses.isEmpty {
        Picker("Model", selection: modelBinding(models)) {
          ForEach(models.harnesses) { harness in
            Section(harness.name) {
              ForEach(harness.models) { model in
                Text(model.name).tag(ModelChoice(harnessId: harness.id, value: model.value))
              }
            }
          }
        }
        .pickerStyle(.menu)
        ForEach(models.parameterOptions) { option in
          Picker(option.name, selection: parameterBinding(option, in: models)) {
            ForEach(option.options) { value in
              Text(value.name).tag(value.value)
            }
          }
          .pickerStyle(.menu)
        }
      } else if editor.models == nil {
        ProgressView().controlSize(.small)
      } else {
        Text("No signed-in harnesses on this machine.")
          .foregroundStyle(.secondary)
      }
    }
  }

  @ViewBuilder
  private func editedBotModelSection(_ bot: Bot) -> some View {
    if let controller = sessionController(for: bot) {
      BotSessionModelSection(controller: controller, harnessId: bot.harnessId)
        .task { await controller.connectIfNeeded() }
    }
  }

  private func sessionController(for bot: Bot) -> SessionController? {
    guard let store,
      let session = environment.projectList.session(bot.sessionId, serverId: bot.serverId),
      let project = environment.projectList.projects.first(where: {
        $0.serverId == bot.serverId && $0.id == session.projectId
      })
    else { return nil }
    return store.controller(for: session, project: project)
  }

  private func modelBinding(_ models: BotModelSelection) -> Binding<ModelChoice> {
    Binding(
      get: {
        ModelChoice(harnessId: models.harnessId ?? "", value: models.modelOption?.currentValue ?? "")
      },
      set: { choice in
        Task { await models.chooseModel(harnessId: choice.harnessId, value: choice.value) }
      }
    )
  }

  private func parameterBinding(
    _ option: SessionConfigOption,
    in models: BotModelSelection
  ) -> Binding<String> {
    Binding(
      get: { option.currentValue },
      set: { models.setParameter(option.id, value: $0) }
    )
  }

  private func save() async {
    guard await editor.save() else { return }
    dismiss()
    if let bot = editor.createdBot { onSaved(bot) }
  }
}
