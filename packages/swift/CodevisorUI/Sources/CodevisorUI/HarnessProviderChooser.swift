#if os(macOS)
  import CodevisorCore
  import SwiftUI

  struct HarnessProviderChooser: View {
    let title: String
    let providers: [HarnessProvider]
    let configuredIds: Set<String>
    let choose: (String) -> Void
    @State private var search = ""
    @FocusState private var searchFocused: Bool

    var body: some View {
      Form {
        Section {
          if matches.isEmpty {
            Text("No Providers").foregroundStyle(.secondary)
          }
          ForEach(matches) { provider in
            row(provider)
          }
        }
      }
      .formStyle(.grouped)
      .sheetTitle(title) { searchField }
      .onAppear { searchFocused = true }
    }

    private var searchField: some View {
      HStack(spacing: 6) {
        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
        TextField("Search providers", text: $search)
          .textFieldStyle(.plain)
          .focused($searchFocused)
          .onSubmit(chooseFirstMatch)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 7)
      .background(.quaternary.opacity(0.6), in: Capsule())
    }

    private func row(_ provider: HarnessProvider) -> some View {
      Button {
        choose(provider.id)
      } label: {
        HStack {
          Text(provider.name)
          Spacer()
          if configuredIds.contains(provider.id) {
            Text("Signed In").foregroundStyle(.secondary)
          }
          Image(systemName: "chevron.right")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.tertiary)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
    }

    private var matches: [HarnessProvider] {
      let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !query.isEmpty else { return providers }
      return providers.filter { $0.name.localizedStandardContains(query) }
    }

    private func chooseFirstMatch() {
      guard let first = matches.first else { return }
      choose(first.id)
    }
  }
#endif
