use crate::rows::{Kind, Row};
use desktop_ui::material;
use gpui::{App, Hsla, Styled, black, rgb, white};
use gpui_component::{ActiveTheme, Theme, text::RangeHighlight};
use std::ops::Range;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum MessageStyle {
    Plain,
    Prompt,
    BotOutgoing,
    BotIncoming,
    BotBlock,
}

impl MessageStyle {
    pub(crate) fn for_row(row: &Row) -> Self {
        let bot = row.turn.bubble.as_deref();
        match row.kind {
            Kind::User => Self::text(true, bot.is_some()),
            Kind::Fragment(..) if bot.is_some_and(|bubble| bubble.block(&row.kind)) => {
                Self::BotBlock
            }
            Kind::Fragment(..) => Self::text(false, bot.is_some()),
            _ => Self::Plain,
        }
    }

    pub(super) fn text(user: bool, bot: bool) -> Self {
        match (user, bot) {
            (true, true) => Self::BotOutgoing,
            (false, true) => Self::BotIncoming,
            (true, false) => Self::Prompt,
            (false, false) => Self::Plain,
        }
    }

    pub(crate) fn is_user(self) -> bool {
        matches!(self, Self::Prompt | Self::BotOutgoing)
    }

    pub(crate) fn foreground(self, theme: &Theme) -> Hsla {
        if self == Self::Prompt && !theme.is_dark() {
            rgb(0x242424).into()
        } else {
            self.ink(theme.foreground)
        }
    }

    pub(crate) fn frame<T: Styled>(self, body: T, cx: &App) -> T {
        if self == Self::Plain {
            return body;
        }
        let bubble = material::message_bubble(body, cx);
        match self {
            Self::BotOutgoing => bubble
                .bg(cx.theme().primary)
                .text_color(self.foreground(cx.theme())),
            Self::BotBlock => bubble.p_0().overflow_hidden(),
            _ => bubble,
        }
    }

    pub(crate) fn ink(self, normal: Hsla) -> Hsla {
        if self == Self::BotOutgoing {
            white()
        } else {
            normal
        }
    }

    pub(crate) fn selection(self, theme: &Theme) -> Hsla {
        if self == Self::BotOutgoing {
            black().opacity(0.25)
        } else {
            theme.selection
        }
    }

    pub(crate) fn quote_highlight(self, theme: &Theme) -> Hsla {
        let tint = if self == Self::BotOutgoing {
            black()
        } else {
            theme.primary
        };
        tint.opacity(0.28)
    }

    pub(crate) fn search_hit(self, range: Range<usize>, active: bool, cx: &App) -> RangeHighlight {
        let hit = RangeHighlight::new(range, crate::search::match_color(active, cx));
        if self == Self::BotOutgoing {
            hit.with_foreground(black())
        } else {
            hit
        }
    }
}
