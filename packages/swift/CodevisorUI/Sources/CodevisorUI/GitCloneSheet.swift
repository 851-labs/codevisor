import CodevisorCore
import SwiftUI

public struct GitCloneSheet: View {
  let client: any CodevisorServerClienting
  let machineName: String
  let serverId: String
  let onCloned: (Project) -> Void

  @Environment(AppEnvironment.self) private var environment
  @Environment(\.dismiss) private var dismiss
  @State private var url = ""
  @State private var name = ""
  @State private var nameWasEdited = false
  @State private var logLines: [String] = []
  @State private var cloneId: UUID?
  @State private var progress: ProjectMachineSetup.SetupProgress?
  private var isCloning: Bool { cloneId != nil }
  @State private var errorMessage: String?

  public init(
    client: any CodevisorServerClienting,
    machineName: String,
    serverId: String,
    onCloned: @escaping (Project) -> Void
  ) {
    self.client = client
    self.machineName = machineName
    self.serverId = serverId
    self.onCloned = onCloned
  }

  public var body: some View {
    #if os(iOS)
      NavigationStack {
        Form {
          Section("Repository") {
            repositoryFields
          }
          if let errorMessage {
            Section { GitCloneError(message: errorMessage) }
          }
        }
        .navigationTitle("Clone Repository")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel", action: cancel)
          }
          ToolbarItem(placement: .confirmationAction) {
            Button(action: clone) {
              ZStack {
                Text("Clone")
                  .opacity(isCloning ? 0 : 1)
                if isCloning {
                  ProgressView()
                    .controlSize(.small)
                }
              }
            }
            .disabled(isCloning || trimmedUrl.isEmpty)
            .accessibilityLabel(isCloning ? "Cloning Repository" : "Clone")
          }
        }
      }
      .interactiveDismissDisabled(isCloning)
      .presentationDetents([.medium, .large])
      .presentationDragIndicator(.visible)
    #else
      SetupSheet(
        symbol: nil,
        title: "Clone Repository",
        subtitle: "On \(machineName)",
        primaryTitle: "Clone",
        cancelTitle: "Cancel",
        canContinue: !isCloning && !trimmedUrl.isEmpty,
        isBusy: isCloning,
        onCancel: cancel,
        onContinue: clone,
        stepsInCard: false
      ) {
        VStack(spacing: 12) {
          SetupSheetForm {
            Section { repositoryFields }
            if let errorMessage {
              Section { GitCloneError(message: errorMessage) }
            }
          }
          if !logLines.isEmpty {
            cloneLog
              .padding(12)
              .background(Color.cardBackgroundColor, in: .rect(cornerRadius: 12))
          }
        }
      }
      .interactiveDismissDisabled(isCloning)
    #endif
  }

  private var repositoryFields: some View {
    Group {
      #if os(iOS)
        repositoryURLField
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .keyboardType(.URL)
          .textContentType(.URL)
      #else
        repositoryURLField
      #endif

      TextField(
        Self.nameLabel,
        text: Binding(
          get: { name },
          set: {
            name = $0
            nameWasEdited = true
          }
        ),
        prompt: Text(Self.namePrompt)
      )
      .disabled(isCloning)
      if isCloning, let progress {
        VStack(alignment: .leading, spacing: 6) {
          Text(progress.line).font(.callout)
          ProgressView(value: progress.fraction)
          if let detail = progress.detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
        }
      }
    }
  }

  private var repositoryURLField: some View {
    TextField(
      "Repository URL",
      text: $url,
      prompt: Text(verbatim: "https://github.com/you/project.git")
    )
    #if os(iOS)
      .font(.body.monospaced())
    #endif
    .disabled(isCloning)
    .onSubmit { clone() }
    .onChange(of: url) { _, newValue in
      if !nameWasEdited { name = Self.derivedName(from: newValue) }
    }
  }

  private var cloneLog: some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 2) {
          ForEach(Array(logLines.enumerated()), id: \.offset) { index, line in
            Text(line)
              .font(.caption.monospaced())
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity, alignment: .leading)
              .id(index)
          }
        }
      }
      .frame(maxWidth: .infinity, minHeight: 100, maxHeight: 180)
      .onChange(of: logLines.count) { _, count in
        guard count > 0 else { return }
        proxy.scrollTo(count - 1, anchor: .bottom)
      }
    }
  }

  #if os(macOS)
    private static let nameLabel = "Project Name"
    private static let namePrompt = "Optional"
  #else
    private static let nameLabel = "Project Name (Optional)"
    private static let namePrompt = "Project Name (Optional)"
  #endif

  private var trimmedUrl: String {
    url.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  static func derivedName(from url: String) -> String {
    let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
    let last = trimmed.split(whereSeparator: { $0 == "/" || $0 == ":" }).last.map(String.init) ?? ""
    let name = last.hasSuffix(".git") ? String(last.dropLast(4)) : last
    return name.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]*$", options: .regularExpression) != nil
      ? name
      : ""
  }

  private func cancel() {
    guard let cloneId else {
      dismiss()
      return
    }
    Task {
      do {
        try await client.cancelProjectSetup(id: cloneId)
      } catch {
        if self.cloneId == cloneId { errorMessage = error.localizedDescription }
      }
    }
  }

  private func clone() {
    guard !isCloning, !trimmedUrl.isEmpty else { return }
    progress = nil
    errorMessage = nil
    logLines = []
    let projectId = UUID()
    cloneId = projectId
    let repoUrl = trimmedUrl
    let projectName = name.trimmingCharacters(in: .whitespacesAndNewlines)

    Task {
      let (outcomes, outcomeSink) = AsyncStream.makeStream(of: ProjectCloneOutcome.self)
      let tail = ServerSetupEventTail.follow(
        client, kinds: ["project.setup", "project.created"], subjectId: projectId.uuidString)
      let follow = Task {
        for await item in tail {
          guard case let .event(envelope) = item else {
            logLines.append(ServerSetupEventTail.skippedOutputLine)
            outcomeSink.finish()
            continue
          }
          switch ProjectSetupEvent.from(envelope, projectId: projectId.uuidString) {
          case let .log(_, line): logLines.append(line)
          case let .progress(value): progress = ProjectMachineSetup.progress(for: value)
          default: break
          }
          if let outcome = ProjectCloneOutcome.from(envelope, projectId: projectId.uuidString) {
            outcomeSink.yield(outcome)
          }
        }
        outcomeSink.finish()
      }
      defer { follow.cancel() }
      await createProject(id: projectId, repoUrl: repoUrl, name: projectName, outcomes: outcomes)
    }
  }

  private func createProject(
    id projectId: UUID, repoUrl: String, name projectName: String, outcomes: AsyncStream<ProjectCloneOutcome>
  ) async {
    do {
      let created = try await client.createProjectFromGit(
        id: projectId,
        url: repoUrl,
        name: projectName.isEmpty ? nil : projectName
      )
      let folderPath = created.locations.first?.folderPath ?? ""
      let project = environment.projectList.adoptServerProject(
        id: UUID(uuidString: created.id) ?? projectId,
        folderURL: URL(fileURLWithPath: folderPath),
        name: created.name,
        serverId: serverId
      )
      finish(project)
    } catch let error as CodevisorServerClientError {
      fail(error)
    } catch {
      for await outcome in outcomes {
        switch outcome {
        case .created:
          if let project = await adoptClonedProject(id: projectId) {
            finish(project)
          } else {
            fail(error)
          }
          return
        case let .failed(message, code):
          fail(code: code, message: message)
          return
        }
      }
      fail(error)
    }
  }

  private func finish(_ project: Project) {
    cloneId = nil
    onCloned(project)
    dismiss()
  }

  private func fail(_ error: any Error) {
    fail(code: serverErrorCode(error), message: serverErrorMessage(error))
  }

  private func fail(code: String?, message: String) {
    cloneId = nil
    if code == "cancelled" {
      dismiss()
      return
    }
    errorMessage = Self.guidance(code: code, fallback: message)
  }

  private func adoptClonedProject(id: UUID) async -> Project? {
    _ = await environment.projectList.refreshFromServer(serverId: serverId, client: client)
    return environment.projectList.projects.first { $0.serverId == serverId && $0.id == id }
  }

  static func guidance(code: String?, fallback: String) -> String {
    switch code {
    case "auth_failed":
      "The machine has no git credentials for this repository. "
        + "Set up SSH keys (or use an HTTPS URL with a token) on the machine, then try again."
    case "repo_not_found":
      "No repository was found at that URL. Check the address and your access."
    case "network":
      "The machine couldn't reach the git host. Check its network connection and try again."
    case "disk_full":
      "The machine is out of disk space."
    case "invalid_url":
      "That doesn't look like a git repository URL."
    case "already_exists":
      "A project folder with that name already exists on the machine. "
        + "Add it as a folder instead, or choose a different project name."
    default:
      fallback
    }
  }
}

private struct GitCloneError: View {
  let message: String

  var body: some View {
    Label(message, systemImage: "exclamationmark.triangle.fill")
      .font(.callout)
      .foregroundStyle(.red)
      .textSelection(.enabled)
  }
}
