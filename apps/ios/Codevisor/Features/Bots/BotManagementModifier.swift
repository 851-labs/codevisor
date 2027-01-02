import CodevisorCore
import SwiftUI

struct BotManagementModifier: ViewModifier {
  @Environment(AppEnvironment.self) private var environment
  @Binding var editing: BotEditorTarget?
  @Binding var deleting: Bot?
  var onCreated: (Bot) -> Void = { _ in }
  var onArchive: (Bot) -> Void = { _ in }
  var onDeleted: (Bot) -> Void = { _ in }
  @State private var failure: BotActionFailure?

  func body(content: Content) -> some View {
    content
      .sheet(item: $editing) { target in
        BotEditorView(target: target, environment: environment, onCreated: onCreated, onArchive: onArchive)
      }
      .confirmationDialog(
        "Delete \(deleting?.name ?? "Bot")?",
        isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
        titleVisibility: .visible,
        presenting: deleting
      ) { bot in
        Button("Delete Bot", role: .destructive) { delete(bot) }
      } message: { bot in
        Text(Bot.deletionMessage)
      }
      .alert(
        failure?.title ?? "",
        isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } }),
        presenting: failure
      ) { _ in
        Button("OK", role: .cancel) {}
      } message: { failure in
        Text(failure.message)
      }
  }

  private func delete(_ bot: Bot) {
    onDeleted(bot)
    Task { failure = await environment.deleteBot(bot) }
  }
}

extension View {
  func botManagement(
    editing: Binding<BotEditorTarget?>,
    deleting: Binding<Bot?>,
    onCreated: @escaping (Bot) -> Void = { _ in },
    onArchive: @escaping (Bot) -> Void = { _ in },
    onDeleted: @escaping (Bot) -> Void = { _ in }
  ) -> some View {
    modifier(
      BotManagementModifier(
        editing: editing, deleting: deleting, onCreated: onCreated, onArchive: onArchive, onDeleted: onDeleted))
  }
}
