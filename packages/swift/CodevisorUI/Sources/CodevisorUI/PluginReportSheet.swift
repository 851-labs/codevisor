import CodevisorCore
import SwiftUI

public struct PluginReportSheet: View {
  @Environment(AppEnvironment.self) private var environment
  @Environment(\.dismiss) private var dismiss
  let subject: PluginModerationSubject
  @State private var reportId = UUID()
  @State private var reason = Self.reasons[0]
  @State private var details = ""
  @State private var working = false
  @State private var sent = false
  @State private var errorMessage: String?

  private static let reasons = ["Harmful content", "Privacy or security", "Spam or abuse", "Other"]
  private static let detailLimit = 2000

  public init(subject: PluginModerationSubject) {
    self.subject = subject
  }

  public var body: some View {
    #if os(macOS)
      SetupSheetLayout(
        header: SetupSheetHeader(symbol: nil, title: "Report Plugin", subtitle: subject.name)
      ) {
        SetupSheetForm { sections }
          .disabled(working)
      } footer: {
        macFooter
      }
      .interactiveDismissDisabled(working)
    #else
      NavigationStack {
        Form { sections }
          .formStyle(.grouped)
          .disabled(working)
          .navigationTitle("Report Plugin")
          .navigationBarTitleDisplayMode(.inline)
          .toolbar { toolbar }
      }
      .interactiveDismissDisabled(working)
    #endif
  }

  @ViewBuilder
  private var sections: some View {
    if sent {
      Section {
        Label("Report sent", systemImage: "checkmark.circle")
        Text("Thanks. We’ll review it.").foregroundStyle(.secondary)
      }
    } else {
      reportSection
    }
    if let errorMessage { Text(errorMessage).foregroundStyle(.red) }
  }

  #if os(macOS)
    @ViewBuilder
    private var macFooter: some View {
      if sent {
        SheetPrimaryButton("Done", fillsWidth: true) { dismiss() }
      } else {
        Button("Cancel") { dismiss() }
          .keyboardShortcut(.cancelAction)
          .disabled(working)
        Spacer()
        if working { SheetActivityLabel("Sending…") }
        SheetPrimaryButton("Send", isEnabled: !working) { Task { await send() } }
      }
    }
  #endif

  private var reportSection: some View {
    Section {
      #if os(iOS)
        Text(subject.name)
      #endif
      Picker("Reason", selection: $reason) {
        ForEach(Self.reasons, id: \.self) { Text($0) }
      }
      TextField("Details (optional)", text: $details, axis: .vertical)
        .lineLimit(3...5)
        .onChange(of: details) { _, value in details = String(value.prefix(Self.detailLimit)) }
    } footer: {
      Text("Your report goes to the Codevisor team.")
    }
  }

  #if os(iOS)
    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
      ToolbarItem(placement: .cancellationAction) {
        Button(sent ? "Done" : "Cancel") { dismiss() }.disabled(working)
      }
      ToolbarItem(placement: .confirmationAction) {
        if working {
          ProgressView()
        } else if !sent {
          Button("Send") { Task { await send() } }
        }
      }
    }
  #endif

  private func send() async {
    working = true
    defer { working = false }
    do {
      try await environment.pluginAccess.report(id: reportId, subject: subject, reason: reason, details: details)
      sent = true
      errorMessage = nil
    } catch {
      errorMessage = ErrorReporter.userFacingMessage(for: error)
    }
  }
}
