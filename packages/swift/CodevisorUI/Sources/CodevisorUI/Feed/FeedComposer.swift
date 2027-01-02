import CodevisorCore
import SwiftUI

struct FeedComposer: View {
  let editor: FeedEditor
  let prompt: String
  @Environment(AppEnvironment.self) private var environment

  var body: some View {
    let draft = editor.draft
    let names = editor.names
    VStack(alignment: .leading, spacing: 12) {
      FeedComposerField(editor: editor, prompt: prompt)
      if !names.isEmpty {
        FeedMentionSuggestions(people: names, highlighted: editor.highlighted, pick: editor.mention)
      }
      if !draft.attachments.items.isEmpty { FeedDraftMediaGrid(attachments: draft.attachments) }
      if let failure = draft.failure {
        Text(failure)
          .font(.subheadline)
          .foregroundStyle(.red)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.top, (FeedLayout.composeAvatarSize - FeedEditorFont.lineHeight) / 2)
    .modifier(FeedMediaIntake(draft: draft, isFocused: editor.isFocused))
    .onChange(of: editor.isMentioning, initial: true) { _, isMentioning in
      if isMentioning { loadPeople() }
    }
  }

  private func loadPeople() {
    let feed = environment.feed
    Task { await feed.loadPeople() }
  }
}
