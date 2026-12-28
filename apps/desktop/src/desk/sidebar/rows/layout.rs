use super::super::{keyboard::Reveal, workspace::Subtitle};
use crate::appearance;
use desktop_ui::{SystemIcon, column, material, row, system_icon};
use gpui::{App, Div, ElementId, FontWeight, Role, Stateful, div, prelude::*, px};
use gpui_component::{ActiveTheme, tooltip::Tooltip};
use gpui_kit_assets::IconName;

const GAP: f32 = 7.;
const ARCHIVED_OPACITY: f32 = 0.6;
pub(in crate::desk::sidebar) const LEADING: RowIcon = RowIcon {
    glyph: 13,
    slot: 18,
};
pub(in crate::desk::sidebar) const TRAILING: RowIcon = RowIcon {
    glyph: 12,
    slot: 16,
};

pub(in crate::desk::sidebar) struct RowIcon {
    pub glyph: u8,
    slot: u8,
}

impl RowIcon {
    pub fn render(&self, symbol: desktop_icons::Symbol) -> gpui::AnyElement {
        match symbol {
            desktop_icons::Symbol::System(name, fallback) => {
                self.symbol(name, fallback).into_any_element()
            }
            other => other.icon(self.glyph.into()).into_any_element(),
        }
    }

    pub fn symbol(&self, name: &'static str, fallback: IconName) -> SystemIcon {
        let side = if cfg!(target_os = "macos") {
            self.slot
        } else {
            self.glyph
        };
        system_icon(name, fallback, side).points(self.glyph)
    }

    pub fn frame(&self, mark: impl IntoElement, cx: &App) -> Div {
        row()
            .flex_none()
            .size(px(self.slot.into()))
            .justify_center()
            .text_color(appearance::sidebar_detail(cx, false))
            .child(mark)
    }
}

#[derive(Default)]
pub(in crate::desk::sidebar) struct Label<'a> {
    pub title: &'a str,
    pub subtitle: Option<Subtitle>,
    pub archived: bool,
    pub preview: bool,
}

impl Label<'_> {
    pub fn render(
        self,
        id: String,
        selected: bool,
        mark: impl IntoElement,
        cx: &App,
    ) -> Stateful<Div> {
        let hover = cx.theme().foreground.opacity(0.06);
        let subtitle = self.subtitle.filter(|s| !s.text.is_empty());
        let height = if subtitle.is_some() { 41. } else { 28. };
        let title = div()
            .w_full()
            .truncate()
            .line_height(px(16.))
            .text_color(material::label(cx))
            .font_weight(FontWeight::NORMAL)
            .when(self.preview, |d| d.italic())
            .child(self.title.to_owned());
        let label = row()
            .flex_1()
            .min_w_0()
            .gap(px(GAP))
            .when(self.archived, |d| d.opacity(ARCHIVED_OPACITY))
            .child(
                LEADING
                    .frame(mark, cx)
                    .text_color(appearance::sidebar_detail(cx, selected)),
            )
            .child(
                column()
                    .flex_1()
                    .min_w_0()
                    .gap(px(2.))
                    .child(title)
                    .children(subtitle.map(|s| s.render(cx, selected))),
            );
        row()
            .id(id)
            .role(Role::Button)
            .aria_label(self.title.to_owned())
            .aria_selected(selected)
            .px(px(10.))
            .gap(px(GAP))
            .flex_none()
            .h(px(height))
            .rounded(px(8.5))
            .cursor_pointer()
            .when(selected, |d| d.bg(appearance::selected(cx)))
            .when(!selected, |d| d.hover(move |d| d.bg(hover)))
            .child(label)
    }
}

pub(super) fn accessory(symbol: &'static str, glyph: IconName, cx: &App) -> Div {
    TRAILING.frame(TRAILING.symbol(symbol, glyph), cx)
}

pub(in crate::desk::sidebar) fn action_button(
    id: impl Into<ElementId>,
    help: &'static str,
    label: String,
    symbol: &'static str,
    glyph: IconName,
    cx: &App,
) -> Stateful<Div> {
    accessory(symbol, glyph, cx)
        .id(id)
        .role(Role::Button)
        .aria_label(label)
        .tooltip(move |w, cx| Tooltip::new(help).build(w, cx))
        .cursor_pointer()
        .rounded(px(4.))
        .hover(|s| s.bg(cx.theme().foreground.opacity(0.07)))
}

#[derive(Default)]
pub(in crate::desk::sidebar) struct Trailing {
    link: Option<Div>,
    properties: Option<Div>,
    actions: Option<Div>,
}

impl Trailing {
    pub fn workspace(mut self, reveal: Reveal, archived: bool) -> impl Iterator<Item = Div> {
        if self.link.is_none() && self.properties.is_none() {
            self.properties = Some(group());
        }
        self.layout(reveal, archived)
    }

    pub fn link(&mut self, link: Stateful<Div>) {
        self.link = Some(group().child(link));
    }

    pub fn property(&mut self, item: impl IntoElement) {
        self.properties
            .get_or_insert_with(group)
            .extend([item.into_any_element()]);
    }

    pub fn action(&mut self, item: impl IntoElement) {
        self.actions
            .get_or_insert_with(group)
            .extend([item.into_any_element()]);
    }

    pub fn layout(self, reveal: Reveal, archived: bool) -> impl Iterator<Item = Div> {
        let show_actions = reveal != Reveal::Idle && self.actions.is_some();
        self.link
            .into_iter()
            .chain(self.properties.map(|group| place(group, !show_actions)))
            .map(move |group| group.when(archived, |d| d.opacity(ARCHIVED_OPACITY)))
            .chain(self.actions.map(|group| place(group, show_actions)))
    }
}

fn group() -> Div {
    row().flex_none().gap(px(GAP))
}

fn place(group: Div, visible: bool) -> Div {
    group.when(!visible, |d| d.absolute().w(px(0.)).overflow_hidden())
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Overflow, Position};

    fn in_flow(mut group: Div) -> bool {
        let style = group.style();
        if style.position != Some(Position::Absolute) {
            assert_ne!(style.size.width, Some(px(0.).into()));
            return true;
        }
        assert_eq!(style.size.width, Some(px(0.).into()));
        assert_eq!(style.overflow.x, Some(Overflow::Hidden));
        false
    }

    #[test]
    fn idle_close_stays_mounted_without_taking_title_width_or_a_flex_gap() {
        let tab = || Trailing {
            actions: Some(group()),
            ..Default::default()
        };
        for (active, hovered, keyboard, visible) in [
            (true, false, false, false),
            (true, true, false, true),
            (true, false, true, true),
            (false, true, true, false),
        ] {
            let reveal = Reveal::for_row(active, hovered, keyboard);
            let slots = tab().layout(reveal, false).map(in_flow).collect::<Vec<_>>();
            assert_eq!(slots, [visible], "{reveal:?}");
        }
    }

    #[test]
    fn actions_replace_properties_only_when_available() {
        let split = |closable: bool| Trailing {
            properties: Some(group()),
            actions: closable.then(group),
            ..Default::default()
        };
        let slots = |closable, reveal| {
            split(closable)
                .layout(reveal, false)
                .map(in_flow)
                .collect::<Vec<_>>()
        };
        assert_eq!(slots(true, Reveal::Idle), [true, false]);
        for reveal in [Reveal::Pointer, Reveal::Keyboard] {
            assert_eq!(slots(true, reveal), [false, true]);
            assert_eq!(slots(false, reveal), [true]);
        }
    }

    #[test]
    fn workspace_has_one_trailing_gap_with_or_without_a_badge() {
        let slots = |row: Trailing, reveal| {
            row.workspace(reveal, false)
                .filter_map(|slot| in_flow(slot).then_some(()))
                .count()
        };
        let mut linked = Trailing::default();
        linked.link(div().id("pr"));
        assert_eq!(slots(Trailing::default(), Reveal::Idle), 1);
        assert_eq!(slots(linked, Reveal::Idle), 1);
        let mut details = Trailing::default();
        details.property(div());
        details.action(div());
        assert_eq!(slots(details, Reveal::Pointer), 1);
    }

    #[test]
    fn workspace_links_remain_reachable_when_actions_replace_passive_details() {
        for reveal in [Reveal::Pointer, Reveal::Keyboard] {
            let workspace = Trailing {
                link: Some(group()),
                properties: Some(group()),
                actions: Some(group()),
            };
            let slots = workspace
                .layout(reveal, true)
                .map(in_flow)
                .collect::<Vec<_>>();
            assert_eq!(slots, [true, false, true]);
        }
    }
}
