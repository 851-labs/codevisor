import CodevisorCore
import SwiftUI

struct FeedComposer: View {
  let prompt: String
  let post: () -> Void
  @Environment(AppEnvironment.self) private var environment
  @State private var editor: FeedEditor

  init(draft: FeedDraft, prompt: String, post: @escaping () -> Void) {
    self.prompt = prompt
    self.post = post
    _editor = State(initialValue: FeedEditor(draft: draft))
  }

  var body: some View {
    let draft = editor.draft
    let names = editor.names
    VStack(alignment: .leading, spacing: 8) {
      FeedComposerField(editor: editor, prompt: prompt)
      if !names.isEmpty {
        FeedMentionSuggestions(people: names, highlighted: editor.highlighted, pick: editor.mention)
      }
      if !draft.attachments.items.isEmpty { FeedDraftMediaStrip(attachments: draft.attachments) }
      if let failure = draft.failure {
        Text(failure)
          .font(.subheadline)
          .foregroundStyle(.red)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.top, 6)
    .modifier(FeedMediaIntake(draft: draft, isFocused: editor.isFocused))
    .onChange(of: editor.isMentioning, initial: true) { _, isMentioning in
      if isMentioning { loadPeople() }
    }
    .onAppear { editor.post = post }
  }

  private func loadPeople() {
    let feed = environment.feed
    Task { await feed.loadPeople() }
  }
}
