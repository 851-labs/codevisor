import CodevisorCore
import SwiftUI

struct FeedMentionSuggestions: View {
  let people: [ServerFeedPerson]
  let highlighted: Int
  let pick: (ServerFeedPerson) -> Void

  var body: some View {
    VStack(spacing: 0) {
      ForEach(Array(people.enumerated()), id: \.element) { index, person in
        FeedMentionSuggestion(person: person, isHighlighted: index == highlighted) { pick(person) }
      }
    }
    .padding(4)
    .background(.fill.quaternary, in: .rect(cornerRadius: 10))
  }
}

private struct FeedMentionSuggestion: View {
  let person: ServerFeedPerson
  let isHighlighted: Bool
  let pick: () -> Void
  @Environment(AppEnvironment.self) private var environment
  @State private var isHovered = false

  var body: some View {
    Button(action: pick) {
      HStack(spacing: 8) {
        FeedAvatar(person: person, size: 22)
        Text(FeedPersonResolver(environment: environment).name(of: person))
        Text("@\(person.handle)")
          .foregroundStyle(.secondary)
          .layoutPriority(1)
        Spacer(minLength: 0)
      }
      .lineLimit(1)
      .padding(.horizontal, 6)
      .padding(.vertical, 5)
      .background(isHighlighted || isHovered ? AnyShapeStyle(.fill.tertiary) : AnyShapeStyle(.clear), in: shape)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .onHover { isHovered = $0 }
    .accessibilityAddTraits(isHighlighted ? .isSelected : [])
  }

  private var shape: some Shape { .rect(cornerRadius: 7) }
}
