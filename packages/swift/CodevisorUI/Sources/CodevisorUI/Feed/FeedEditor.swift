import CodevisorCore
import Foundation
import Observation

@MainActor
@Observable
final class FeedEditor {
  private static let maximumNames = 5

  let draft: FeedDraft
  private(set) var caret: Int?
  private(set) var isFocused = false
  private(set) var highlighted = 0
  private var hidesNames = false
  @ObservationIgnored weak var view: FeedEditorView?
  @ObservationIgnored var post: () -> Void = {}
  @ObservationIgnored private var shown: String?
  @ObservationIgnored private var isShowing = false

  init(draft: FeedDraft) {
    self.draft = draft
  }

  var isMentioning: Bool { draft.isMentioning(before: caret) }

  var names: [ServerFeedPerson] {
    guard isFocused, !hidesNames else { return [] }

    return Array(draft.suggestions(before: caret).prefix(Self.maximumNames))
  }

  func showDraft() {
    guard let view, draft.text != shown else { return }

    isShowing = true
    view.show(draft.text)
    isShowing = false
    edited()
  }

  func edited() {
    guard let view, !isShowing else { return }

    if caret != view.caret { caret = view.caret }
    shown = view.typedText
    guard draft.text != view.typedText else { return }

    draft.text = view.typedText
    highlighted = 0
    hidesNames = false
  }

  func focusChanged(_ isFocused: Bool) {
    if self.isFocused != isFocused { self.isFocused = isFocused }
  }

  func press(_ key: FeedEditorKey) -> Bool {
    let names = names
    guard !names.isEmpty else { return key == .send && postNow() }

    switch key {
    case .up: highlighted = (highlighted + names.count - 1) % names.count
    case .down: highlighted = (highlighted + 1) % names.count
    case .escape: hidesNames = true
    case .tab, .send: mention(names[min(highlighted, names.count - 1)])
    }
    return true
  }

  func mention(_ person: ServerFeedPerson) {
    guard let view, let completion = draft.completion(for: person, before: caret) else { return }

    view.insert(completion.text, replacing: completion.range)
    view.focus()
  }

  private func postNow() -> Bool {
    post()
    return true
  }
}
