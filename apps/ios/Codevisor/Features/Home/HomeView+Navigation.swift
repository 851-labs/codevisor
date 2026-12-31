import CodevisorCore
import CodevisorUI
import SwiftUI
import UIKit

extension HomeView {
  #if DEBUG || NAVIGATION_DIAGNOSTICS
    func openDiagnosticSession(_ id: UUID) {
      guard
        let session = projectList.sessions.first(where: {
          $0.serverId == environment.defaultComposerServerId && $0.id == id
        })
      else { return }
      IOSNavigationDiagnostics.record(
        "home.diagnosticOpenSession",
        "session=\(shortID(id))"
      )
      openChat(session)
    }
  #endif

  func closeFeed() {
    guard path.contains(where: \.isFeed) else { return }

    detailPath = NavigationPath()
    navigation.closeFeed()
  }

  func openChat(_ session: ChatSession) {
    if let bot = environment.bots.bot(forSession: session.id, serverId: session.serverId) { return openBot(bot) }
    if session.ownerAgent != nil, !isHome(hostWorkspace(of: session), for: session) {
      IOSNavigationDiagnostics.record("home.openAgent", "session=\(shortID(session.id))")
      openRoute(.agent(serverId: session.serverId, sessionId: session.id))
      return
    }
    let workspaceId =
      environment.workspaces.workspaceId(forSession: session.id)
      ?? ensureWorkspace(for: session).id
    IOSNavigationDiagnostics.record(
      "home.openChat",
      "workspace=\(shortID(workspaceId)) session=\(shortID(session.id)) pathBefore=\(navigationPathSummary(path))"
    )
    openRoute(
      .workspace(
        serverId: session.serverId,
        workspaceId: workspaceId,
        anchorSessionId: session.id,
        preferredChatSessionId: session.id
      )
    )
  }

  private func isHome(_ workspace: Workspace?, for session: ChatSession) -> Bool {
    workspace?.serverId == session.serverId && workspace?.projectId == session.projectId
  }

  private func hostWorkspace(of session: ChatSession) -> Workspace? {
    environment.workspaces.workspaceId(forSession: session.id).flatMap { environment.workspaces.workspace(id: $0) }
  }

  func ensureWorkspace(for session: ChatSession) -> Workspace {
    let project = projectList.projects.first {
      $0.serverId == session.serverId && $0.id == session.projectId
    }
    return environment.workspaces.ensureWorkspace(
      for: WorkspaceSessionSeed(
        sessionId: session.id,
        initialName: session.worktreeName ?? project?.name ?? "Workspace",
        serverId: session.serverId,
        projectId: session.projectId,
        rootDirectory: session.cwd ?? project?.folderURL.path,
        worktreeName: session.worktreeName,
        assignedWorkspaceId: projectList.workspaceId(forSession: session.id)
      ),
      legacyGroups: environment.paneGroups
    )
  }

  func applyPresentedWorkspaceDisposition(_ disposition: WorkspaceRouteDisposition) {
    guard case let .workspace(serverId, workspaceId, anchorSessionId, _, _, _)? = path.last else {
      return
    }
    IOSNavigationDiagnostics.record(
      "home.routeDisposition",
      "value=\(routeDispositionSummary(disposition)) workspace=\(shortID(workspaceId)) anchor=\(anchorSessionId.map(shortID) ?? "nil") pathBefore=\(navigationPathSummary(path))"
    )
    switch disposition {
    case .keep:
      break
    case let .selectSession(sessionId):
      guard sessionId != anchorSessionId else { return }
      navigation.replaceTop(
        with: .workspace(
          serverId: serverId,
          workspaceId: workspaceId,
          anchorSessionId: sessionId,
          preferredChatSessionId: sessionId
        )
      )
    case .dismiss:
      newChatFlow = nil
      if layoutMode == .split {
        selectDetail(nil)
      } else {
        path.removeAll()
      }
    }
  }

  func projectName(for session: ChatSession) -> String? {
    guard
      let project = projectList.projects.first(where: {
        $0.serverId == session.serverId && $0.id == session.projectId
      }),
      !project.isScratch
    else { return nil }
    return project.name
  }

  @ViewBuilder var noMachineState: some View {
    if canUseCloudSandboxes {
      cloudStart
    } else {
      signedOutStart
    }
  }

  private var cloudStart: some View {
    let serverId = environment.defaultComposerServerId
    let hasProfiles = !machines.sandboxProfiles.choices(for: serverId).isEmpty
    return ContentUnavailableView {
      Label("Start a Chat", systemImage: "shippingbox")
    } description: {
      Text("Run an agent in a cloud sandbox or connect your own machine.")
    } actions: {
      if hasProfiles {
        Button("New Chat") { presentNewChat() }
          .buttonStyle(.borderedProminent)
      } else {
        Button("Set Up a Sandbox") { presentedSettingsDestination = .section("sandboxes") }
          .buttonStyle(.borderedProminent)
      }
      Button("Connect a Machine") {
        onboardingStart = .connect
        onboardingDismissed = false
      }
    }
    .task(id: machines.sandboxProfilesLoadKey(composerId: serverId)) {
      await environment.loadSandboxProfiles(onMachine: serverId)
    }
  }

  private var signedOutStart: some View {
    ContentUnavailableView {
      Label {
        Text("No Machine Connected")
      } icon: {
        CodevisorSymbol.codevisorMark.image
          .font(.system(size: 36))
          .foregroundStyle(.tertiary)
      }
    } description: {
      Text("Sign in to use cloud sandboxes or connect a Mac or Linux machine.")
    } actions: {
      Button {
        onboardingStart = .connect
        onboardingDismissed = false
      } label: {
        Text("Sign In")
          .font(.body.weight(.semibold))
          .foregroundStyle(.white)
          .padding(.horizontal, 14)
          .padding(.vertical, 4)
      }
      .buttonStyle(.borderedProminent)
      .buttonBorderShape(.capsule)
    }
  }
}
