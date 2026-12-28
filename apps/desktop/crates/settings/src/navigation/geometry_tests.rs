use super::{General, Projects, SIDEBAR_WIDTH, Shortcuts, content_scroll, header};
use gpui::{AbsoluteLength, DefiniteLength, Length, Overflow, Pixels, Styled, point, px, size};

pub(super) fn fixed(value: Option<impl Into<Length>>) -> Pixels {
    match value.map(Into::into) {
        Some(Length::Definite(DefiniteLength::Absolute(AbsoluteLength::Pixels(value)))) => value,
        None => px(0.),
        other => panic!("Expected a fixed dimension, got {other:?}"),
    }
}

#[test]
fn general_and_project_pages_start_below_the_toolbar_at_both_window_sizes() {
    for tab in [General, Projects] {
        let mut content = content_scroll(tab, false);
        let inset = &content.style().padding;
        let x = SIDEBAR_WIDTH + fixed(inset.left);
        let y = fixed(header().style().size.height) + fixed(inset.top);
        assert_eq!(point(x, y), point(px(205.), px(72.)));

        for (width, height, expected) in [
            (900., 612., size(px(675.), px(520.))),
            (780., 560., size(px(555.), px(468.))),
        ] {
            let available = size(
                px(width) - x - fixed(inset.right),
                px(height) - y - fixed(inset.bottom),
            );
            assert_eq!(available, expected, "{tab:?} at {width}×{height}");
        }
    }
}

#[test]
fn dialogs_and_other_pages_keep_the_compact_scroll_inset() {
    for (tab, dialog) in [(General, true), (Projects, true), (Shortcuts, false)] {
        let mut content = content_scroll(tab, dialog);
        let style = content.style();
        assert_eq!(style.overflow.y, Some(Overflow::Scroll));
        assert_eq!(fixed(style.padding.top), px(6.));
        assert_eq!(fixed(style.padding.left), px(20.));
    }
}
