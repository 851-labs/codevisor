import CodevisorCore
import SwiftUI

struct FeedAvatar: View {
  let person: ServerFeedPerson
  let size: CGFloat
  @Environment(AppEnvironment.self) private var environment

  var body: some View {
    if let mascot = FeedPersonResolver(environment: environment).bot(of: person)?.mascot {
      BotMascotAvatar(mascot: mascot, size: size)
    } else {
      FeedGlyphAvatar(person: person, size: size)
    }
  }
}

private struct FeedGlyphAvatar: View {
  let person: ServerFeedPerson
  let size: CGFloat

  var body: some View {
    glyph
      .foregroundStyle(person.isUser ? AnyShapeStyle(.white) : AnyShapeStyle(.primary))
      .frame(width: size, height: size)
      .background(person.isUser ? AnyShapeStyle(.tint) : AnyShapeStyle(.fill.tertiary), in: .circle)
      .accessibilityHidden(true)
  }

  @ViewBuilder private var glyph: some View {
    if person.isUser {
      Image(systemName: "person.fill")
        .font(.system(size: size * 0.45))
    } else {
      HarnessGlyph(harnessId: person.harnessId, size: size * 0.5)
    }
  }
}
