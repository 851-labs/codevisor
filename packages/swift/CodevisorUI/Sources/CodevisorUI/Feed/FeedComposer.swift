import CodevisorCore
import SwiftUI

struct FeedComposer: View {
  private static let maximumSuggestions = 5

  @Bindable var draft: FeedDraft
  let prompt: String
  let post: () -> Void
  @Environment(AppEnvironment.self) private var environment
  @FocusState private var isFocused: Bool
  @State private var selection: TextSelection?
  @State private var highlighted = 0
  @State private var hidesSuggestions = false
  @State private var hasPlacedCaret = false

  var body: some View {
    let suggestions = suggestions
    VStack(alignment: .leading, spacing: 8) {
      field(suggestions)
      if !suggestions.isEmpty {
        FeedMentionSuggestions(people: suggestions, highlighted: highlighted, pick: mention)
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
    .modifier(FeedMediaIntake(draft: draft, isFocused: isFocused))
    .onChange(of: draft.text) {
      highlighted = 0
      hidesSuggestions = false
    }
    .onChange(of: draft.isMentioning(before: caret), initial: true) { _, isMentioning in
      if isMentioning { loadPeople() }
    }
    .onAppear { isFocused = true }
    .onChange(of: isFocused, continueDraft)
  }

  private func field(_ suggestions: [ServerFeedPerson]) -> some View {
    TextField(prompt, text: $draft.text, selection: $selection, prompt: Text(prompt), axis: .vertical)
      .textFieldStyle(.plain)
      .font(.body)
      .lineLimit(1...12)
      .focused($isFocused)
      .disabled(draft.isPosting)
      .onKeyPress(keys: [.upArrow, .downArrow, .return, .tab, .escape]) { choose(among: suggestions, with: $0.key) }
      .modifier(FeedNewlineKey())
      .onSubmit(post)
  }

  private var suggestions: [ServerFeedPerson] {
    guard isFocused, !hidesSuggestions else { return [] }

    return Array(draft.suggestions(before: caret).prefix(Self.maximumSuggestions))
  }

  private var caret: String.Index? {
    guard case let .selection(range) = selection?.indices else { return nil }

    return range.upperBound
  }

  private func choose(among suggestions: [ServerFeedPerson], with key: KeyEquivalent) -> KeyPress.Result {
    guard !suggestions.isEmpty else { return .ignored }

    switch key {
    case .upArrow: highlighted = (highlighted + suggestions.count - 1) % suggestions.count
    case .downArrow: highlighted = (highlighted + 1) % suggestions.count
    case .escape: hidesSuggestions = true
    default: mention(suggestions[min(highlighted, suggestions.count - 1)])
    }
    return .handled
  }

  private func mention(_ person: ServerFeedPerson) {
    selection = TextSelection(insertionPoint: draft.mention(person, before: caret))
    isFocused = true
  }

  private func continueDraft() {
    guard isFocused, !hasPlacedCaret else { return }

    hasPlacedCaret = true
    selection = TextSelection(insertionPoint: draft.text.endIndex)
  }

  private func loadPeople() {
    let feed = environment.feed
    Task { await feed.loadPeople() }
  }
}
