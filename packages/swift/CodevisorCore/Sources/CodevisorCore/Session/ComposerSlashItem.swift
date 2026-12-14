import ACPKit

public struct ComposerSlashItem: Identifiable {
  let name: String
  public let description: String
  public var source: SessionSkillSource?
  private var insertion: String?
  public var action: (@MainActor () -> Void)?

  public var title: String { insertion ?? "/\(name)" }
  public var id: String { action == nil ? "skill:\(title)" : "command:\(name)" }

  @MainActor
  public static func matches(
    _ token: ComposerSlashToken, controller: SessionController, isSideChat: Bool,
    toggleGoal: @escaping @MainActor () -> Void, fork: @escaping @MainActor () -> Void
  ) -> [Self] {
    let skills = ComposerSkillCatalog.matches(controller.composerSkills, query: token.query).map { skill in
      Self(name: skill.name, description: skill.description ?? "", source: skill.source, insertion: skill.invocation)
    }
    guard token.trigger == .slash else { return skills }
    var commands: [Self] = []
    if controller.hasPlanMode {
      commands.append(
        Self(name: "plan", description: "Toggle plan mode") {
          Task { await controller.togglePlanMode() }
        })
    }
    if controller.canEditGoal {
      commands.append(Self(name: "goal", description: "Toggle goal mode", action: toggleGoal))
    }
    if let persistent = persistentCommand(for: controller) {
      commands.append(persistent)
    }
    if controller.supportsCompaction {
      commands.append(
        Self(name: "compact", description: "Summarize the chat to free up context") {
          controller.compact()
        })
    }
    if controller.supportsFork, !isSideChat {
      commands.append(Self(name: "fork", description: "Continue this chat in a new chat", action: fork))
    }
    let exact = commands.filter { $0.name == token.query }
    let prefixed = commands.filter { $0.name != token.query && $0.name.hasPrefix(token.query) }
    return exact + prefixed + skills
  }

  @MainActor
  private static func persistentCommand(for controller: SessionController) -> Self? {
    guard controller.pendingModelPick == nil, !controller.isResolvingModelConfiguration,
      controller.draftModelNeedingSettings == nil,
      let harness = controller.activeHarnessId, let model = controller.modelOption?.currentValue, !model.isEmpty,
      let effort = controller.thoughtLevelOptions.first(where: { option in
        option.options.contains { $0.value == "persistent" }
      })
    else { return nil }

    let alternatives = effort.options.filter { $0.value != "persistent" }
    guard let fallback = alternatives.first else { return nil }
    let key = SessionController.draftModelSettingsKey(harnessId: harness, model: model)
    let previous = alternatives.first { $0.value == controller.effortBeforePersistent[key] } ?? fallback
    let enabled = effort.currentValue == "persistent"
    let description = enabled ? "Turn off Persistent mode" : "Turn on Persistent mode"
    return Self(name: "persistent", description: description) {
      Task {
        await controller.setConfigOption(effort.id, enabled ? previous.value : "persistent")
      }
    }
  }
}
