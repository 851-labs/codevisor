#if DEBUG
  import CodevisorCore
  import CodevisorCoreMac
  import CodevisorUI
  import SwiftUI

  private final class SampleLaunchWork: FirstLaunchSetupWork {
    let stage: String

    init(stage: String) {
      self.stage = stage
    }

    func startServer(waitingOnUser: @escaping @MainActor (Bool) -> Void) async -> FirstLaunchServerStart { .ready }

    func isNewInstall() async throws -> Bool { true }

    func findHarnesses() async throws -> [String] {
      if stage == "launch-harnesses" { try await Task.sleep(for: .seconds(180)) }
      return ["Claude Code", "Codex"]
    }

    func addRecentProjects(
      progress: @escaping @MainActor ([String]) -> Void,
      waitingOnUser: @escaping @MainActor (Bool) -> Void
    ) async throws -> [String] {
      if stage == "launch-projects" {
        progress(["ledger"])
        try await Task.sleep(for: .seconds(180))
      }
      return ["ledger", "emojis", "website"]
    }

    func loadModels(waitingOnUser: @escaping @MainActor (Bool) -> Void) async throws {
      if stage == "launch-models" { try await Task.sleep(for: .seconds(180)) }
    }
  }

  struct ReferenceLaunch: View {
    let stage: String
    @State private var setup = FirstLaunchSetup(
      timing: .init(
        maximumVisible: .seconds(120), settle: .milliseconds(100), harnessesTimeout: .seconds(120),
        projectsTimeout: .seconds(120), modelsTimeout: .seconds(120)))

    var body: some View {
      FirstLaunchSetupView(
        setup: setup, phase: .covering, composerFrame: nil, composerCornerRadius: ComposerCardStyle().cornerRadius
      ) {
        FirstLaunchGetStartedButton(isReady: setup.canGetStarted) {}
      }
      .task { await setup.run(SampleLaunchWork(stage: stage)) }
    }
  }

  enum ReferencePrompt: String, Identifiable {
    case git, github, folder, disk, account, harness, keyboard
    var id: String { rawValue }

    @MainActor @ViewBuilder
    func body(in environment: AppEnvironment) -> some View {
      let client = environment.machines.client(for: "cloud:this-mac")
      switch self {
      case .git: GitRequiredSheet()
      case .github: ReferenceGitHub(machines: environment.machines)
      case .folder:
        FolderAccessSheet(
          folder: .init(id: "documents", name: "Documents", path: "/sample/Documents", projects: ["ledger", "emojis"]),
          folders: FirstRunFolderAccess(client: client, permission: { _ in .undetermined }))
      case .disk: FullDiskAccessSetupSheet(model: ComputerUsePermissionsModel(probes: .granted))
      case .account:
        ClaudeCodeLoginSheet(
          question: .init(email: "robin@example.com"), login: FirstRunClaudeCodeLogin(client: client))
      case .harness: HarnessSignInSheet(serverId: "cloud:this-mac", harnessId: "claude-code", startsSignIn: false)
      case .keyboard: KeyboardNavigationSheet(setting: KeyboardNavigationSetting(), onNotNow: {})
      }
    }
  }

  private struct ReferenceGitHub: View {
    let machines: MachineController
    @State private var setup: ProjectMachineSetup?
    var body: some View {
      Group {
        if let setup { ProjectSetupSheet(setup: setup) } else { ProgressView() }
      }
      .task {
        let model = ProjectMachineSetup(machines: machines)
        let plan = ProjectMachineSetup.Plan(
          projectName: "ledger", repoUrl: "https://github.com/sample/ledger.git", targetServerId: "cloud:this-mac",
          targetMachineName: "This Mac")
        guard let failure = await model.cloneAccessFailure(plan) else { return }
        model.present(plan, failure: failure)
        model.signIn()
        setup = model
      }
    }
  }
#endif
