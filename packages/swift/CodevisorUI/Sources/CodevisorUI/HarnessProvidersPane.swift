import CodevisorCore
import SwiftUI

public struct HarnessProvidersPane<Header: View>: View {
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.sharedHarnessAccounts) private var isShared

  @Bindable private var accounts: HarnessProviderAccounts
  private let harness: ServerHarness
  private let inherited: HarnessSharedCredentials?
  private let scope: String
  private let request: HarnessMachineSignIn?
  private let onChange: () async -> Void
  private let header: Header
  private let hasHeader: Bool

  @State private var signIn: SignInRequest?
  @State private var pendingRemoval: HarnessProvider?
  @State private var didOpenRequest = false

  public init(
    accounts: HarnessProviderAccounts, harness: ServerHarness, inherited: HarnessSharedCredentials?,
    scope: String, request: HarnessMachineSignIn? = nil, onChange: @escaping () async -> Void = {},
    @ViewBuilder header: () -> Header
  ) {
    self.accounts = accounts
    self.harness = harness
    self.inherited = inherited
    self.scope = scope
    self.request = request
    self.onChange = onChange
    self.header = header()
    hasHeader = Header.self != EmptyView.self
  }

  private var hasInherited: Bool {
    guard let inherited else { return false }
    return (try? inherited.credentials(from: inherited.content(in: environment.configSync)).isEmpty) == false
  }

  private var canAdd: Bool { !accounts.available.isEmpty && !accounts.isWorking }

  private var hasNoProviders: Bool { accounts.configured.isEmpty && !hasInherited }

  public var body: some View {
    Group {
      switch accounts.load {
      case .loading where !hasHeader:
        SheetLoadingView("Loading providers…")
      case .failed(let message) where !hasHeader:
        ContentUnavailableView {
          Label("Couldn’t Load Providers", systemImage: "exclamationmark.triangle")
        } description: {
          Text(message)
        } actions: {
          Button("Retry") { Task { await accounts.reload() } }
        }
      case .loaded where hasNoProviders && !hasHeader:
        HarnessSignInInvitation(harnessId: harness.id, harnessName: harness.name, errorMessage: inlineError) {
          Button("Sign In", systemImage: "plus") { signIn = SignInRequest(providerId: nil) }
            .disabled(!canAdd)
        }
      default:
        providerList
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    #if os(macOS)
      .harnessWorking(accounts.workingLabel)
      .alert(harness.name, isPresented: errorIsPresented) {
        Button("OK", role: .cancel) {}
      } message: {
        Text(accounts.errorMessage ?? "")
      }
    #else
      .sheetStatus(accounts.workingLabel)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          if !accounts.configured.isEmpty || hasInherited {
            Button("Add Provider", systemImage: "plus") { signIn = SignInRequest(providerId: nil) }
            .labelStyle(.iconOnly)
            .disabled(!canAdd)
          }
        }
      }
    #endif
    .task {
      await accounts.reload()
      guard !didOpenRequest, let request, accounts.load == .loaded else { return }
      didOpenRequest = true
      signIn = SignInRequest(providerId: request.providerId)
    }
    .onChange(of: environment.configSync.revisionsByNamespace[HarnessSharedCredentials.namespace]) { _, _ in
      if isShared { Task { await accounts.reload() } }
    }
    .sheet(item: $signIn) { request in
      HarnessProviderSignInSheet(accounts: accounts, providerId: request.providerId) {
        await accounts.reload()
        await onChange()
      }
    }
    .alert("Remove Credential?", isPresented: removalIsPresented, presenting: pendingRemoval) { provider in
      Button("Remove", role: .destructive) {
        Task {
          await accounts.remove(provider)
          await onChange()
        }
      }
      Button("Cancel", role: .cancel) {}
    } message: { provider in
      Text("Removes \(provider.name) from \(scope).")
    }
  }

  @ViewBuilder
  private var providerList: some View {
    #if os(macOS)
      Form {
        header
        Section {
          providerRows
        } header: {
          Text("Providers")
        } footer: {
          HStack {
            Spacer(minLength: 0)
            Button("Add Provider…", systemImage: "plus") { signIn = SignInRequest(providerId: nil) }
              .disabled(!canAdd)
          }
          .font(.body)
        }
      }
      .formStyle(.grouped)
    #else
      List {
        if let inlineError {
          Section {
            Label(inlineError, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
          }
        }
        header
        providerSection
      }
    #endif
  }

  #if os(macOS)
    @ViewBuilder
    private var providerRows: some View {
      switch accounts.load {
      case .loading:
        SheetActivityLabel("Loading providers…")
      case .failed(let message):
        HStack {
          Label(message, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary)
          Spacer()
          Button("Retry") { Task { await accounts.reload() } }
        }
      case .loaded where hasNoProviders:
        Text("No Providers").foregroundStyle(.secondary)
      case .loaded:
        providerSectionRows
      }
    }
  #endif

  private var providerSection: some View {
    Section("Providers") { providerSectionRows }
  }

  @ViewBuilder
  private var providerSectionRows: some View {
    if let inherited {
      HarnessSharedAccountRows(source: inherited, excludingProviderIds: Set(accounts.configured.map(\.id)))
    }
    ForEach(accounts.configured) { provider in
      row(provider)
    }
  }

  @ViewBuilder
  private func row(_ provider: HarnessProvider) -> some View {
    let replaceable = !provider.methods.isEmpty
    #if os(macOS)
      HStack(spacing: 10) {
        HarnessProviderRow(provider: provider)
        Menu {
          actions(for: provider, replaceable: replaceable)
        } label: {
          Image(systemName: "ellipsis.circle").foregroundStyle(.secondary)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .help("Provider Actions")
        .accessibilityLabel("Actions for \(provider.name)")
      }
      .contextMenu { actions(for: provider, replaceable: replaceable) }
    #else
      Button {
        signIn = SignInRequest(providerId: provider.id)
      } label: {
        HStack {
          HarnessProviderRow(provider: provider)
          Image(systemName: "chevron.forward")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.tertiary)
        }
      }
      .disabled(!replaceable || accounts.isWorking)
      .swipeActions(edge: .trailing, allowsFullSwipe: false) {
        ConfirmingDestructiveButton("Remove", systemImage: "trash") { pendingRemoval = provider }
          .labelStyle(.iconOnly)
      }
    #endif
  }

  #if os(macOS)
    @ViewBuilder
    private func actions(for provider: HarnessProvider, replaceable: Bool) -> some View {
      Button("Replace Credential…") { signIn = SignInRequest(providerId: provider.id) }
        .disabled(!replaceable || accounts.isWorking)
      Button("Remove Credential…", role: .destructive) { pendingRemoval = provider }
        .disabled(accounts.isWorking)
    }
  #endif

  private var inlineError: String? {
    #if os(iOS)
      accounts.errorMessage
    #else
      nil
    #endif
  }

  private var errorIsPresented: Binding<Bool> {
    Binding(get: { accounts.errorMessage != nil }, set: { if !$0 { accounts.errorMessage = nil } })
  }

  private var removalIsPresented: Binding<Bool> {
    Binding(get: { pendingRemoval != nil }, set: { if !$0 { pendingRemoval = nil } })
  }
}

extension HarnessProvidersPane where Header == EmptyView {
  public init(
    accounts: HarnessProviderAccounts, harness: ServerHarness, inherited: HarnessSharedCredentials?,
    scope: String, request: HarnessMachineSignIn? = nil, onChange: @escaping () async -> Void = {}
  ) {
    self.init(
      accounts: accounts, harness: harness, inherited: inherited, scope: scope, request: request,
      onChange: onChange
    ) { EmptyView() }
  }
}

private struct SignInRequest: Identifiable {
  let id = UUID()
  let providerId: String?
}

struct HarnessProviderRow: View {
  let provider: HarnessProvider

  var body: some View {
    HStack(spacing: 10) {
      Image(systemName: "key.fill")
        .foregroundStyle(.secondary)
        .frame(width: 20)
      VStack(alignment: .leading, spacing: 2) {
        Text(provider.name).foregroundStyle(Color.primary)
        Text(provider.accountLabel ?? provider.credential.map(Self.description) ?? "")
          #if os(macOS)
            .font(.callout)
          #else
            .font(.footnote)
          #endif
          .foregroundStyle(.secondary)
      }
      Spacer()
    }
    .padding(.vertical, 3)
  }

  static func description(_ credential: HarnessProvider.Credential) -> String {
    switch credential {
    case .providerAccount: "Provider Account"
    case .apiKey: "API Key"
    case .external: "External Credential"
    }
  }
}
