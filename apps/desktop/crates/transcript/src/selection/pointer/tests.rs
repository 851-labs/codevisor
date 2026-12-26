use super::{Choice, resolve};

#[test]
fn assistant_click_picks_only_the_word_in_the_rendered_fragment() {
    let rendered = "one reply\n\nsecond reply here\n";
    for offset in 18..23 {
        assert_eq!(resolve(rendered, offset, None, false), Choice::Word(18..23));
    }
}

#[test]
fn an_existing_selection_only_wins_under_the_pointer() {
    for bubble in [false, true] {
        for offset in [0, 1, 2, 3] {
            assert_eq!(
                resolve("one two", offset, Some(0..3), bubble),
                Choice::Selection
            );
        }
        assert_eq!(
            resolve("one two", 6, Some(0..3), bubble),
            if bubble {
                Choice::Message
            } else {
                Choice::Word(4..7)
            }
        );
        assert_eq!(
            resolve("one two", 2, Some(0..usize::MAX), bubble),
            Choice::Selection
        );
    }
}

#[test]
fn user_and_bot_bubbles_still_offer_the_whole_message() {
    assert_eq!(resolve("one two", 5, None, true), Choice::Message);
}

#[test]
fn unicode_boundaries_keep_combining_marks_emoji_and_identifiers_whole() {
    for word in [
        "cafe\u{301}",
        "can't",
        "🧑🏾‍🚀",
        "foo_bar",
        "слово",
        "🦐",
        "中",
        "3.14",
        "!",
    ] {
        let text = format!("a {word} b");
        for (i, _) in word.char_indices() {
            assert_eq!(
                resolve(&text, 2 + i, None, false),
                Choice::Word(2..2 + word.len()),
                "{word}"
            );
        }
    }
}

#[test]
fn blank_and_unmapped_clicks_do_not_offer_unrelated_text() {
    for at in [3, 4, 5, 6, usize::MAX] {
        assert_eq!(resolve("one \n\t", at, None, false), Choice::Empty);
    }
}
