use super::*;
use gpui::px;

fn selected() -> Reveal {
    let mut state = Reveal::cached(Quote {
        message: "source".into(),
        role: "assistant".into(),
        text: "answer".into(),
    });
    state.highlights = vec![Highlight::new("row", "answer", 0..6).unwrap()];
    state
}

#[test]
fn measuring_first_then_expanding_attachments_can_hide_a_previously_visible_quote() {
    let mut quote = selected();
    assert!(!quote.correct_position(px(0.)..px(0.), None));
    assert!(!quote.correct_position(px(0.)..px(640.), Some(px(120.)..px(190.))));
    assert!(quote.correct_position(px(0.)..px(640.), None));
    assert!(!quote.correct_position(px(0.)..px(640.), None));
}

#[test]
fn a_user_scroll_or_a_regular_quote_never_acquires_an_automatic_correction() {
    let mut quote = selected();
    quote.cancel_cached();
    assert!(!quote.correct_position(px(0.)..px(640.), None));
    assert!(quote.pending.is_none());
    let mut ordinary = Reveal::default();
    assert!(!ordinary.correct_position(px(0.)..px(640.), None));
}
