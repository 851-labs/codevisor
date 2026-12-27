use super::{MessageStyle, links::Links};
use crate::{
    api::Item,
    model::{History, Turn},
    rows::{self, Disclosure, Kind},
};
use gpui::{Overflow, StyleRefinement, TestAppContext, px, rgb, white};
use gpui_component::{ActiveTheme, Theme, ThemeMode};
use std::sync::Arc;

fn projected(bot: bool, answer: &str) -> Vec<MessageStyle> {
    let turns = [("user", "Question"), ("assistant", answer)]
        .into_iter()
        .map(|(role, text)| {
            let item = Item {
                id: role.into(),
                role: role.into(),
                text: text.into(),
                ..Item::default()
            };
            Arc::new(if bot {
                Turn::bot_message(item, None)
            } else {
                Turn::new(item)
            })
        })
        .collect();
    let history = History {
        turns,
        ..History::default()
    };
    rows::project(&history, &Disclosure::default())
        .iter()
        .filter(|row| matches!(row.kind, Kind::User | Kind::Fragment(..)))
        .map(MessageStyle::for_row)
        .collect()
}

fn app() -> TestAppContext {
    let app = TestAppContext::single();
    app.update(|cx| {
        gpui_component::init(cx);
        let defaults = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../dimensions.json"
        ));
        cx.set_global(serde_json::from_str::<desktop_ui::Dimensions>(defaults).unwrap());
    });
    app
}

#[test]
fn only_outgoing_bot_text_and_links_use_white_on_the_current_accent() {
    let app = app();
    let bot = projected(true, "[Open](https://example.org)");
    let chat = projected(false, "Reply");
    let links = Links::default();
    for (mode, accent) in [(ThemeMode::Light, 0x1262cf), (ThemeMode::Dark, 0x136ca0)] {
        app.update(|cx| {
            Theme::change(mode, None, cx);
            Theme::update(cx, |theme| {
                theme.primary = rgb(accent).into();
                theme.selection = theme.primary.opacity(0.25);
            });
            let theme = cx.theme();
            let frame = |style: MessageStyle| style.frame(StyleRefinement::default(), cx);
            let sent = frame(bot[0]);
            assert_eq!(sent.background, Some(theme.primary.into()));
            assert_eq!(sent.text.color, Some(white()));
            let text = bot[0].markdown(&links, cx);
            assert_eq!(text.foreground(), white());
            assert_eq!(text.link(), white());
            assert_eq!(text.link_hover(), white());
            assert!(theme.primary.blend(text.selection()).l < theme.primary.l);
            for active in [false, true] {
                let hit = bot[0].search_hit(0..4, active, cx);
                assert_eq!(hit.foreground(), Some(gpui::black()));
                assert!(hit.background().a > 0.);
            }

            let neutral = Some(theme.foreground.opacity(0.08).into());
            assert_eq!(frame(bot[1]).background, neutral);
            assert_eq!(bot[1].markdown(&links, cx).foreground(), theme.foreground);
            let link = if theme.is_dark() {
                theme.link
            } else {
                rgb(0x0068da).into()
            };
            assert_eq!(bot[1].markdown(&links, cx).link(), link);
            assert_eq!(frame(chat[0]).background, neutral);
            assert_eq!(frame(chat[1]).background, None);
            let ordinary = if theme.is_dark() {
                theme.foreground
            } else {
                rgb(0x242424).into()
            };
            assert_eq!(chat[0].markdown(&links, cx).foreground(), ordinary);
            assert_eq!(chat[0].markdown(&links, cx).selection(), theme.selection);
        });
    }
}

#[test]
fn bot_quotes_keep_text_insets_while_code_and_tables_have_one_neutral_surface() {
    let styles = projected(
        true,
        "> Quote\n\n~~~rust\nlet a = 1;\n~~~\n\n| A | B |\n| - | - |\n| 1 | 2 |",
    );
    let app = app();
    app.update(|cx| {
        let frame = |style: MessageStyle| style.frame(StyleRefinement::default(), cx);
        let quote = frame(styles[1]);
        assert_eq!(quote.padding.left, Some(px(12.).into()));
        assert_eq!(quote.padding.top, Some(px(8.).into()));
        for style in &styles[2..] {
            let block = frame(*style);
            assert_eq!(block.background, quote.background);
            assert_eq!(block.padding.left, Some(px(0.).into()));
            assert_eq!(block.padding.top, Some(px(0.).into()));
        }
        let code = styles[2].markdown(&Links::default(), cx);
        assert_eq!(code.code_background().a, 0.);
        let table = styles[3].markdown(&Links::default(), cx);
        assert_eq!(
            table.table().background,
            Some(gpui::transparent_black().into())
        );
        assert_eq!(table.table().overflow.x, Some(Overflow::Scroll));
    });
}
