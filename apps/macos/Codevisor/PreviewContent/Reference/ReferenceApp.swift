#if DEBUG
  import AppKit
  import CodevisorCore
  import CodevisorUI
  import SwiftUI

  extension HoverableRow {
    func referenceHover(_ title: String) -> Self {
      guard ReferenceRun.current?.hoverTitles?.contains(title) == true else { return self }
      var row = self
      row.isHoverForced = true
      row.content = { _ in content(true) }
      return row
    }
  }

  struct ReferenceApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var environment = ReferenceEnvironment.make(ReferenceRun.current!)

    init() {
      ReferenceWindows.stayBehind()
    }

    var body: some Scene {
      WindowGroup("Codevisor") {
        ReferenceRoot(environment: environment)
      }
      .defaultSize(width: 1280, height: 820)
      .windowResizability(.contentMinSize)
      Settings {
        ReferenceSettings()
          .themedRoot()
          .environment(environment)
          .modifier(ReferenceLook())
      }
    }
  }

  private struct ReferenceRoot: View {
    @Environment(\.openSettings) private var openSettings
    @Bindable private var sheets = ReferenceSheetState.shared
    @State private var commands: ReferenceCommands?
    let environment: AppEnvironment

    var body: some View {
      Group {
        if let run = ReferenceRun.current, run.device == "simulator", let machine = run.machines.first {
          ReferenceSimulator(machine: machine)
        } else if let device = ReferenceRun.current?.device, device.hasPrefix("viewer") {
          ReferenceViewer(details: device == "viewer-details")
        } else if let device = ReferenceRun.current?.device, device.hasPrefix("launch-") {
          ReferenceLaunch(stage: device)
        } else {
          RootView()
        }
      }
      .frame(minWidth: 480, minHeight: 600)
      .overlay { CommandPaletteOverlay(palette: sheets.palette, store: nil) }
      .sheet(item: $sheets.prompt) { prompt in prompt.body(in: environment) }
      .sheet(isPresented: $sheets.showNewProject) {
        NewProjectSheet(serverId: "cloud:mac-studio") { _ in }
      }
      .sheet(item: $sheets.botEditor) { target in
        BotEditorSheet(target: target, environment: environment, store: nil) { _ in }
      }
      .sheet(isPresented: $sheets.computerUse) {
        if let project = environment.projectList.projects.first {
          ComputerUseSetupSheet(
            request: .init(id: "sample", kind: .computerUse, state: .pending),
            controller: SessionController(
              project: project, configCache: environment.configCache,
              serverClient: environment.machines.client(for: project.serverId)))
        }
      }
      .appWindowRoot(environment)
      .modifier(ReferenceLook())
      .task {
        ReferenceWindows.placeMainWindow()
        await ReferenceEnvironment.connect(environment)
        commands = ReferenceCommands(environment: environment, openSettings: { openSettings() })
        ReferenceWindows.announce()
      }
    }
  }

  private struct ReferenceLook: ViewModifier {
    func body(content: Content) -> some View {
      content
        .preferredColorScheme(ReferenceRun.current?.appearance == "dark" ? .dark : .light)
        .environment(\.controlActiveState, ReferenceRun.current?.isInactive == true ? .inactive : .key)
    }
  }
#endif
