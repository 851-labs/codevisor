use desktop_ui::column;
use gpui::{Div, FontWeight, Hsla, Pixels, Role, black, div, prelude::*, px, white};
use gpui_component::Theme;

pub(super) const INSET: Pixels = px(10.);
const RULE: Pixels = px(1.);
const SECTION_GAP: Pixels = px(30.);

pub(super) const GENERAL: Layout = Layout {
    id: "general",
    heading_gap: INSET,
    vertical_inset: INSET,
    row_spacing: px(21.),
    radius: px(10.),
};
pub(super) const PROJECTS: Layout = Layout {
    id: "projects",
    vertical_inset: px(8.),
    radius: px(12.),
    ..GENERAL
};
pub(super) const CLONE_LOCATION: Layout = Layout {
    vertical_inset: px(7.),
    ..PROJECTS
};
pub(super) const SHORTCUTS: Layout = Layout {
    id: "shortcuts",
    heading_gap: px(9.),
    vertical_inset: INSET,
    row_spacing: px(20.),
    radius: px(10.),
};

pub(super) struct Layout {
    id: &'static str,
    heading_gap: Pixels,
    vertical_inset: Pixels,
    row_spacing: Pixels,
    radius: Pixels,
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

    pub(super) fn navigation_card(
        &self,
        rows: Vec<impl IntoElement + Styled>,
        theme: &Theme,
    ) -> Div {
        let mut card = self.surface(theme);
        let count = rows.len();
        for (index, row) in rows.into_iter().enumerate() {
            if index > 0 {
                card = card.child(navigation_divider(theme));
            }
            card = card.child(self.navigation_row(row, index, count));
        }
        card
    }

    fn navigation_row<T: Styled>(&self, row: T, index: usize, count: usize) -> T {
        let mut row = row.w_full().flex_none().p(INSET).rounded(self.radius);
        if index > 0 {
            row = row.rounded_t_none();
        }
        if index + 1 < count {
            row = row.rounded_b_none();
        }
        row
    }

    fn surface(&self, theme: &Theme) -> Div {
        column()
            .w_full()
            .flex_none()
            .rounded(self.radius)
            .bg(card_label(theme).opacity(if theme.is_dark() { 0.031 } else { 0.035 }))
    }

    pub(super) fn card(&self, rows: Vec<impl IntoElement + Styled>, theme: &Theme) -> Div {
        let mut card = self.surface(theme).px(INSET).py(self.vertical_inset);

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
        rule(theme).mt(above).mb(space - above)
    }
}

fn card_label(theme: &Theme) -> Hsla {
    if theme.is_dark() { white() } else { black() }
}

fn rule(theme: &Theme) -> Div {
    div()
        .flex_none()
        .h(RULE)
        .bg(card_label(theme).opacity(0.05))
}

fn navigation_divider(theme: &Theme) -> Div {
    rule(theme).mx(INSET)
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

    #[test]
    fn project_card_keeps_the_insets_inside_each_target_and_only_insets_the_rules() {
        let theme = Theme::default();
        let rows = (0..8).map(|_| div()).collect();
        let mut card = PROJECTS.navigation_card(rows, &theme);
        let surface = card.style();
        assert_eq!(fixed(surface.corner_radii.top_left), px(12.));
        assert_eq!(
            fixed(surface.padding.left) + fixed(surface.border_widths.left),
            px(0.)
        );
        assert_eq!(
            fixed(surface.padding.right) + fixed(surface.border_widths.right),
            px(0.)
        );

        let mut first = PROJECTS.navigation_row(div(), 0, 8);
        let row = first.style();
        let height = fixed(row.padding.top) + px(34.) + fixed(row.padding.bottom);
        assert_eq!(height, px(54.));
        assert_eq!(fixed(row.padding.left), px(10.));
        assert_eq!(fixed(row.padding.right), px(10.));

        let mut divider = navigation_divider(&theme);
        let rule = divider.style();
        let line = fixed(rule.margin.top) + fixed(rule.size.height) + fixed(rule.margin.bottom);
        assert_eq!(line, px(1.));
        assert_eq!(px(205.) + fixed(rule.margin.left), px(215.));
        assert_eq!(px(880.) - fixed(rule.margin.right), px(870.));

        let top = fixed(surface.padding.top) + fixed(surface.border_widths.top);
        let bottom = fixed(surface.padding.bottom) + fixed(surface.border_widths.bottom);
        let gaps = fixed(surface.gap.height) * 14.;
        let end = px(72.) + top + height * 8. + line * 7. + gaps + bottom;
        assert_eq!(end, px(511.));
        assert_eq!(end + fixed(form().style().gap.height), px(541.));
    }

    #[test]
    fn project_form_cards_fit_the_control_and_the_measured_outer_row() {
        let theme = Theme::default();
        for (layout, content, height) in [(PROJECTS, 20., 36.), (CLONE_LOCATION, 26., 40.)] {
            let mut card = layout.card(vec![div()], &theme);
            let inset = &card.style().padding;
            assert_eq!(fixed(inset.left), px(10.));
            assert_eq!(fixed(inset.right), px(10.));
            assert_eq!(
                fixed(inset.top) + px(content) + fixed(inset.bottom),
                px(height)
            );
        }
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
