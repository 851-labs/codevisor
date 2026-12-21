import CodevisorCore
import CodevisorUI
import SwiftUI

struct UpdatesSettingsScreen: View {
  @Environment(AppEnvironment.self) private var environment

  @State private var majorUpdate: UpdateComponent?

  private var center: UpdateCenter { environment.updateCenter }

  private func requestUpdate(_ component: UpdateComponent) {
    if component.notes == nil {
      Task { await center.update(component) }
    } else {
      majorUpdate = component
    }
  }

  private var hasLoaded: Bool { center.lastRefreshedAt != nil }

  private var showsActivity: Bool {
    !hasLoaded || center.isUpdatingAll
      || (center.isRefreshing && !center.isCheckingForUpdates)
  }

  var body: some View {
    List {
      summarySection
      if hasLoaded {
        machineSections
        SandboxUpdateSection(center: center)
      }
    }
    .navigationTitle("Updates")
    .navigationBarTitleDisplayMode(.inline)
    .majorUpdateConfirmation($majorUpdate) { component in Task { await center.update(component) } }
    .animation(.default, value: center.components.map(\.id))
    .refreshable {
      guard !center.hasUpdateInFlight else { return }
      await center.refresh(force: true)
    }
    .task {
      if !hasLoaded { await center.refresh() }
    }
  }

  private var machineSections: some View {
    ForEach(center.machineGroups) { group in
      Section {
        if let codevisor = group.codevisor,
          codevisor.updateAvailable || codevisor.phase != .idle
        {
          row(for: codevisor)
        } else if group.components.isEmpty {
          Text("Everything is up to date.")
            .foregroundStyle(.secondary)
        }
        ForEach(group.components) { component in
          row(for: component)
        }
      } header: {
        Text(group.machineName)
          .textCase(nil)
      }
    }
  }

  private var summarySection: some View {
    Section {
      HStack(spacing: 10) {
        if showsActivity {
          ProgressView()
        }
        VStack(alignment: .leading, spacing: 2) {
          Text(center.summaryTitle)
            .font(.headline)
          if let refreshed = center.lastRefreshedAt {
            Text("Last checked \(refreshed.formatted(date: .omitted, time: .shortened))")
              .font(.footnote)
              .foregroundStyle(.secondary)
          }
        }
      }
      if hasLoaded, center.availableCount > 0 {
        Button(center.isUpdatingAll ? "Updating…" : "Update All") {
          Task { await center.updateAll() }
        }
        .disabled(center.hasUpdateInFlight || center.isCheckingForUpdates)
      }
    } footer: {
      if let notice = center.updateAllNotice {
        Label(notice, systemImage: "exclamationmark.triangle")
      }
    }
  }

  private func row(for component: UpdateComponent) -> some View {
    HStack(spacing: 10) {
      icon(for: component)
        .foregroundStyle(.secondary)
        .frame(width: 20)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(component.title)
        detail(for: component)
          .font(.footnote)
          .foregroundStyle(component.isFailed ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
      }
      Spacer(minLength: 8)
      trailing(for: component)
    }
  }

  @ViewBuilder
  private func detail(for component: UpdateComponent) -> some View {
    if let change = component.pendingVersionChange {
      ViewThatFits(in: .horizontal) {
        Text(component.detailText)
        VStack(alignment: .leading, spacing: 0) {
          Text(verbatim: "\(change.installed) →")
          Text(verbatim: change.latest)
        }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("\(change.installed) to \(change.latest)")
    } else if component.phase == .idle {
      Text(component.detailText)
    } else {
      Text(component.detailText)
        .lineLimit(1)
        .truncationMode(.tail)
    }
  }

  @ViewBuilder
  private func icon(for component: UpdateComponent) -> some View {
    switch component.kind {
    case .app, .server:
      CodevisorSymbol.codevisorMark.image
        .font(.system(size: 15))
    case .harness:
      HarnessGlyph(harnessId: component.subjectId, fallbackSymbolName: "brain", size: 15)
    }
  }

  @ViewBuilder
  private func trailing(for component: UpdateComponent) -> some View {
    switch component.phase {
    case .updating where component.canCancel:
      Button("Cancel") { Task { await center.cancel(component) } }
        .buttonStyle(.bordered)
    case .updating:
      if let progress = component.progress {
        ProgressView(value: progress)
          .progressViewStyle(.linear)
          .frame(width: 72)
      } else {
        ProgressView()
      }
    case .failed:
      Button("Retry") { Task { await center.update(component) } }
        .buttonStyle(.bordered)
        .disabled(center.isUpdatingAll)
    case .idle:
      if component.updateAvailable {
        Button("Update") { requestUpdate(component) }
          .buttonStyle(.bordered)
          .disabled(center.isUpdatingAll)
      } else {
        Image(systemName: "checkmark.circle")
          .foregroundStyle(.secondary)
          .accessibilityLabel("Up to date")
      }
    }
  }
}
