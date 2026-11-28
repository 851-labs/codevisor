import SwiftUI
import CodevisorCore
import CodevisorCoreMac

struct GeneralSettingsView: View {
  @Environment(AppEnvironment.self) private var environment
  @State private var permissions = ComputerUsePermissionsModel(
    probes: AppPreview.isRunning ? .granted : .live
  )
  @State private var showsFullDiskAccessSetup = false

  var body: some View {
    Form {
      generalSection
      ArchivedChatRetentionSection()
      permissionsSection
      PrivacySettingsSection()
      DataDeletionSection()
    }
    .formStyle(.grouped)
    .sheet(isPresented: $showsFullDiskAccessSetup, onDismiss: permissions.refresh) {
      FullDiskAccessSetupSheet(model: permissions)
    }
    .modifier(PermissionPolling { permissions.refresh() })
  }

  private var permissionsSection: some View {
    Section("Permissions") {
      FullDiskAccessSettingsRow(model: permissions) { showsFullDiskAccessSetup = true }
      ScreenRecordingSettingsRow(model: permissions)
      AccessibilitySettingsRow(model: permissions)
      NotificationsSettingsRow()
    }
  }

  private var generalSection: some View {
    Section {
      if !CodevisorAppVariant.isDevelopment {
        OpenAtLoginRow()
      }
      MenuBarModeRow()
      Toggle("Ask before quitting", isOn: confirmBeforeQuitting)
        .toggleStyle(.switch)
      Toggle("Ask before closing a working chat", isOn: confirmBeforeClosingWorkingChat)
        .toggleStyle(.switch)
    } header: {
      Text("General")
    } footer: {
      Text(
        "Shows a confirmation when you press ⌘Q, or close a chat while its agent is still working, so a stray keystroke can't close something you're relying on."
      )
    }
  }

  private var confirmBeforeQuitting: Binding<Bool> {
    Binding(
      get: { environment.settings.confirmBeforeQuitting },
      set: { environment.settings.setConfirmBeforeQuitting($0) }
    )
  }

  private var confirmBeforeClosingWorkingChat: Binding<Bool> {
    Binding(
      get: { environment.settings.confirmBeforeClosingWorkingChat },
      set: { environment.settings.setConfirmBeforeClosingWorkingChat($0) }
    )
  }
}
