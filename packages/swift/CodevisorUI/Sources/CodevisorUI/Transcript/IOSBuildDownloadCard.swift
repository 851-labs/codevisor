#if os(iOS)
  import ACPKit
  import CodevisorCore
  import SwiftUI

  struct IOSBuildDownloadCard: View {
    let build: IOSBuild
    let sessionId: UUID
    let machineId: String
    let inBotConversation: Bool
    @Binding var isExpired: Bool

    @Environment(AppEnvironment.self) private var environment
    @State private var isPreparing = false
    @State private var errorMessage: String?

    var body: some View {
      TranscriptActionCard(
        name: build.title, summary: isPreparing ? "Preparing download…" : build.versionLabel,
        inBotConversation: inBotConversation, icon: AnyView(IOSBuildIcon(png: build.iconPNGBase64)),
        accessory: isPreparing ? .working : .action("Download", isEnabled: true), perform: download
      )
      .alert("Couldn’t download \(build.title)", isPresented: showsError) {
        Button("OK", role: .cancel) {}
      } message: {
        Text(errorMessage ?? "")
      }
    }

    private var showsError: Binding<Bool> {
      Binding(
        get: { errorMessage != nil },
        set: { shown in
          if !shown { errorMessage = nil }
        })
    }

    private func download() {
      guard !isPreparing else { return }

      isPreparing = true
      Task {
        await install()
        isPreparing = false
      }
    }

    private func install() async {
      do {
        let installer = try await installerURL()
        if !(await UIApplication.shared.open(installer)) { errorMessage = "iOS couldn’t start the installation." }
      } catch let CodevisorServerClientError.httpStatus(status, _) where status == 404 || status == 410 {
        isExpired = true
      } catch {
        errorMessage = error.localizedDescription
      }
    }

    private func installerURL() async throws -> URL {
      guard let buildId = UUID(uuidString: build.buildId) else { throw CodevisorServerClientError.invalidResponse }

      let owner = environment.machines.machineId(forSyncKey: machineId) ?? machineId
      return try await environment.machines.client(for: owner).downloadIOSBuild(sessionId: sessionId, buildId: buildId)
    }
  }
#endif
