use desktop_ui::column;
use gpui::{Div, FontWeight, Pixels, Role, div, prelude::*, px};
use gpui_component::Theme;

pub(super) const INSET: Pixels = px(10.);
const RULE: Pixels = px(1.);
const SECTION_GAP: Pixels = px(30.);

pub(super) const GENERAL: Layout = Layout {
    id: "general",
    heading_gap: INSET,
    row_spacing: px(21.),
};
pub(super) const SHORTCUTS: Layout = Layout {
    id: "shortcuts",
    heading_gap: px(9.),
    row_spacing: px(20.),
};

pub(super) struct Layout {
    id: &'static str,
    heading_gap: Pixels,
    row_spacing: Pixels,
}

pub(super) fn form() -> Div {
    column()
        .w_full()
        .flex_none()
        .gap(SECTION_GAP)
        .text_size(px(13.))
        .line_height(px(16.))
}

impl Layout {
    pub(super) fn section(
        &self,
        title: &'static str,
        rows: Vec<impl IntoElement + Styled>,
        theme: &Theme,
    ) -> Div {
        column()
            .w_full()
            .flex_none()
            .gap(self.heading_gap)
            .child(
                div()
                    .id(format!("{}-heading-{title}", self.id))
                    .role(Role::Heading)
                    .aria_label(title)
                    .self_start()
                    .mx(INSET)
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(title),
            )
            .child(self.card(rows, theme))
    }

    fn card(&self, rows: Vec<impl IntoElement + Styled>, theme: &Theme) -> Div {
        let mut card = column()
            .w_full()
            .flex_none()
            .rounded(px(10.))
            .bg(theme.group_box)
            .border(RULE)
            .border_color(theme.border)
            .p(INSET - RULE);

        for (index, row) in rows.into_iter().enumerate() {
            if index > 0 {
                card = card.child(self.divider(theme));
            }
            card = card.child(row.w_full().flex_none());
        }
        card
    }

    fn divider(&self, theme: &Theme) -> Div {
        let space = self.row_spacing - RULE;
        let above = (space / 2.).floor();
        div()
            .flex_none()
            .mt(above)
            .h(RULE)
            .mb(space - above)
            .bg(theme.border)
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use gpui::{AbsoluteLength, DefiniteLength, Length};

    #[test]
    fn dividers_preserve_the_full_row_spacing_after_pixel_rounding() {
        let theme = Theme::default();
        for (layout, top, total) in [(SHORTCUTS, 9., 20.), (GENERAL, 10., 21.)] {
            let mut card = layout.card(vec![div(), div()], &theme);
            let mut divider = layout.divider(&theme);
            let style = divider.style();
            let margins_and_rule =
                [style.margin.top, style.size.height, style.margin.bottom].map(fixed);
            let gap = fixed(card.style().gap.height);
            let spacing = margins_and_rule.iter().copied().sum::<Pixels>() + gap * 2.;
            assert_eq!(margins_and_rule, [px(top), px(1.), px(10.)]);
            assert_eq!(spacing, px(total));
        }
    }

    #[test]
    fn shortcut_cards_align_the_first_row_and_following_heading() {
        let theme = Theme::default();
        let mut form = form();
        let mut section = SHORTCUTS.section("Chats", vec![div()], &theme);
        let mut card = SHORTCUTS.card(vec![div()], &theme);
        let style = card.style();
        let left = fixed(style.border_widths.left) + fixed(style.padding.left);
        let right = fixed(style.border_widths.right) + fixed(style.padding.right);
        let top = fixed(style.border_widths.top) + fixed(style.padding.top);
        let bottom = fixed(style.border_widths.bottom) + fixed(style.padding.bottom);
        let heading = fixed(form.style().text.line_height) + fixed(section.style().gap.height);
        assert_eq!(px(205.) + left, px(215.));
        assert_eq!(px(675.) - left - right, px(655.));
        assert_eq!(px(72.) + heading + top, px(107.));
        assert_eq!(px(180.) + bottom + fixed(form.style().gap.height), px(220.));
    }

    pub(crate) fn fixed(value: Option<impl Into<Length>>) -> Pixels {
        match value.map(Into::into) {
            Some(Length::Definite(DefiniteLength::Absolute(AbsoluteLength::Pixels(value)))) => {
                value
            }
            None => px(0.),
            other => panic!("Expected a fixed dimension, got {other:?}"),
        }
    }
}
