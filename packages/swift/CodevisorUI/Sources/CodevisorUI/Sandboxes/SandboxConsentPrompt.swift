import CodevisorCore
import SwiftUI

public struct SandboxConsentPrompt: ViewModifier {
  @Environment(AppEnvironment.self) private var environment
  @ClientPreference("sandboxes.consentPrompted", default: false) private var wasPrompted
  @State private var consent: CloudSandboxConsent?
  @State private var status: String?
  @State private var failure: String?

  public init() {}

  public func body(content: Content) -> some View {
    content
      .task(id: checkKey) { await check() }
      .sheet(isPresented: isPresented) {
        SandboxConsentSheet(status: status, failure: failure, onAgree: agree) { consent = nil }
      }
  }

  private var checkKey: [String] {
    let revisions = SandboxSettingsModel.syncNamespaces.map { environment.configSync.revisionsByNamespace[$0] ?? 0 }
    return [String(environment.cloud.sandboxClient != nil)] + revisions.map(String.init)
  }

  private var isPresented: Binding<Bool> {
    Binding(get: { consent != nil }, set: { if !$0 { consent = nil } })
  }

  private func check() async {
    guard !wasPrompted, SandboxSettingsModel.usesCloudSandboxes(in: environment.configSync),
      let client = environment.cloud.sandboxClient,
      let current = try? await client.sandboxConsent(), !current.agreed
    else { return }
    wasPrompted = true
    consent = current
  }

  private func agree() {
    guard let client = environment.cloud.sandboxClient, let version = consent?.statementVersion else { return }
    status = "Agreeing…"
    Task {
      do {
        _ = try await client.agreeToSandboxStatement(version: version)
        consent = nil
      } catch {
        failure = ErrorReporter.userFacingMessage(for: error)
      }
      status = nil
    }
  }
}

struct SandboxConsentSheet: View {
  let status: String?
  let failure: String?
  let onAgree: () -> Void
  let onLater: () -> Void

  private let title = "Sandboxes Now Run from Codevisor Cloud"
  private let waiting = "Until you agree, your sandboxes keep running, but they won’t pause, wake or be destroyed."

  var body: some View {
    #if os(macOS)
      SetupSheet(
        symbol: "cloud", title: title, primaryTitle: "Agree", cancelTitle: "Not Now",
        canContinue: status == nil, status: status, onCancel: onLater, onContinue: onAgree, stepsInCard: false
      ) {
        VStack(alignment: .leading, spacing: 10) {
          Text(SandboxSettingsModel.statement)
          Text(waiting).foregroundStyle(.secondary)
          if let failure { Text(failure).foregroundStyle(.red) }
        }
        .fixedSize(horizontal: false, vertical: true)
      }
    #else
      NavigationStack {
        Form {
          Section {
            Text(SandboxSettingsModel.statement)
          } footer: {
            Text(waiting)
          }
          if let failure { Section { Text(failure).foregroundStyle(.red) } }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Not Now", action: onLater) }
          SheetConfirmToolbarItem("Agree", isEnabled: status == nil, action: onAgree)
        }
        .sheetStatus(status)
      }
    #endif
  }
}
