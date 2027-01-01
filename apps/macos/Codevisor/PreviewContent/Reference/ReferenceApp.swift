#if DEBUG
  import AppKit
  import CodevisorCore
  import CodevisorUI
  import SwiftUI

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
    @State private var commands: ReferenceCommands?
    let environment: AppEnvironment

    var body: some View {
      RootView()
        .frame(minWidth: 480, minHeight: 600)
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
        .environment(\.controlActiveState, .key)
    }
  }
#endif
