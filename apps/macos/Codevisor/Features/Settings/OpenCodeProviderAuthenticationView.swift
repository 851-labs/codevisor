import AppKit
import CodevisorCore
import SwiftUI
import CodevisorUI

struct OpenCodeProviderAuthenticationView: View {
  @Environment(AppEnvironment.self) var environment
  @Environment(\.sharedHarnessAccounts) var isShared
  @Environment(\.settingsMachineId) private var settingsMachineId

  var scopedServerId: String {
    settingsMachineId ?? environment.defaultComposerServerId
  }

  var client: HarnessAccountsStore {
    HarnessAccountsStore(environment: environment, machineId: scopedServerId, isShared: isShared)
  }

  @Environment(\.dismiss) private var dismiss

  let harness: ServerHarness
  var onChange: (ServerHarness) -> Void
  var showsHeader = true
  var signInRequest: HarnessMachineSignIn?
  @State var didOpenRequestedProvider = false

  @State var accounts: [ServerHarnessAccount] = []
  @State var selectedAccountId: String?
  @State var workingLabel: String?
  @State private var providersWorkingLabel: String?
  @State var errorMessage: String?
  @State var profilesLoaded = false
  @State var profilesError: String?
  @State var showingNewProfile = false
  @State var newProfileName = ""
  @State var profilePendingRename: ServerHarnessAccount?
  @State var profileNameDraft = ""
  @State var showingRenameProfile = false
  @State var profilePendingRemoval: ServerHarnessAccount?
  @State var showingRemoveProfileAlert = false

  var isWorking: Bool { workingLabel != nil }
  var footerStatus: String? { workingLabel ?? providersWorkingLabel }

  var body: some View {
    Group {
      if showsHeader {
        NavigationStack {
          profiles.navigationTitle("OpenCode Accounts")
        }
        .onPreferenceChange(HarnessAccountsWorkingPreference.self) { providersWorkingLabel = $0 }
        .sheetFooter {
          SheetFooter(status: footerStatus) {
            Button("Done") { dismiss() }
              .keyboardShortcut(.defaultAction)
              .disabled(footerStatus != nil)
          }
        }
        .sheetSize(.browser)
      } else {
        profiles
      }
    }
    .harnessWorking(workingLabel)
    .task { await loadAccounts() }
    .onChange(of: environment.configSync.revisionsByNamespace[HarnessSharedCredentials.namespace]) { _, _ in
      if isShared { Task { await loadAccounts() } }
    }
    .onChange(of: selectedAccountId) { previous, _ in
      if previous != nil { didOpenRequestedProvider = true }
    }
    .alert("New Profile", isPresented: $showingNewProfile) {
      TextField("Name", text: $newProfileName)
      Button("Cancel", role: .cancel) {}
      Button("Add") { Task { await addProfile() } }
        .disabled(newProfileName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
    .focusesAlertTextField(when: showingNewProfile)
    .alert("Rename Profile", isPresented: $showingRenameProfile, presenting: profilePendingRename) { account in
      TextField("Name", text: $profileNameDraft)
      Button("Cancel", role: .cancel) {}
      Button("Rename") { Task { await renameProfile(account) } }
        .disabled(profileNameDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
    .focusesAlertTextField(when: showingRenameProfile)
    .alert("Remove Profile?", isPresented: $showingRemoveProfileAlert, presenting: profilePendingRemoval) {
      account in
      Button("Cancel", role: .cancel) {}
      Button("Remove", role: .destructive) { Task { await removeProfile(account) } }
    } message: { account in
      Text("This removes \(profileName(account)) and its provider credentials.")
    }
    .alert("OpenCode", isPresented: errorIsPresented) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(errorMessage ?? "OpenCode authentication failed.")
    }
  }

  @ViewBuilder
  private var profiles: some View {
    if let account = selectedAccount {
      HarnessProviderAccountsView(
        harness: harness, machineId: scopedServerId, profile: account,
        request: didOpenRequestedProvider ? nil : signInRequest,
        onChange: { await refreshHarness() }
      ) {
        OpenCodeProfilePicker(
          profiles: accounts, selected: account, isWorking: isWorking, name: profileName,
          onSelect: select, onNew: requestNewProfile, onRename: requestProfileRename,
          onRemove: requestProfileRemoval)
      }
      .environment(\.harnessSignInStepView, HarnessSignInStepView { HarnessSignInStepSheet(step: $0) })
      .id(account.id)
    } else if let profilesError {
      ContentUnavailableView {
        Label("Couldn’t Load Profiles", systemImage: "exclamationmark.triangle")
      } description: {
        Text(profilesError)
      } actions: {
        Button("Retry") { Task { await loadAccounts() } }
      }
    } else if !profilesLoaded {
      SheetLoadingView("Loading profiles…")
    } else {
      ContentUnavailableView("No Profiles", systemImage: "person.crop.circle")
    }
  }

  var selectedAccount: ServerHarnessAccount? {
    accounts.first { $0.id == selectedAccountId }
  }

  private var errorIsPresented: Binding<Bool> {
    Binding(
      get: { errorMessage != nil },
      set: { if !$0 { errorMessage = nil } }
    )
  }
}
