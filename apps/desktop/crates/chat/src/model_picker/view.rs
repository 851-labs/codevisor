use desktop_ui::{Spinner, choices, column, icon, row, system_icon};
use gpui::{
    Context, Div, ElementId, Focusable, FontWeight, Pixels, Render, Role, SharedString, Stateful,
    Window, div, list, prelude::*, px, relative,
};
use gpui_component::{
    ActiveTheme, Sizable,
    menu::{ContextMenuExt, PopupMenuItem},
    scroll::Scrollbar,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

use super::{
    ModelPicker, PickerEvent, PickerKind, choices::Row, keys, picker::Discovery,
    preferences::ModelKey,
};

const ROW: f32 = 24.;
const HEADING: f32 = 27.;
const DIVIDER: f32 = 11.;
const MAX_HEIGHT: f32 = 430.;
const EMPTY_HEIGHT: f32 = 64.;
const MIN_WIDTH: f32 = 220.;
const MAX_WIDTH: f32 = 402.;
const ROW_PADDING_AND_CHECK: f32 = 68.;
const STAR_WIDTH: f32 = 22.;
const MANAGE: &str = "Manage Harnesses…";

fn star_action(favorite: bool) -> (&'static str, IconName) {
    if favorite {
        ("Remove from Favorites", IconName::StarOff)
    } else {
        ("Add to Favorites", IconName::Star)
    }
}

impl Row {
    pub(super) fn subtitle(&self) -> Option<&str> {
        if matches!(self.action, PickerEvent::Model(_)) || self.detail.is_empty() {
            return None;
        }
        Some(&self.detail)
    }

    pub(super) fn accessible_label(&self) -> SharedString {
        [self.title.as_str(), &self.group, &self.detail]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ")
            .into()
    }
}

impl super::results::Results {
    pub(super) fn announcement(&self) -> String {
        let summary = choices::result_count(self.visible.len());
        let Some(index) = self.index() else {
            return summary;
        };
        let position = format!("{} of {}", index + 1, self.count());
        if self.footer_active() {
            return format!("{MANAGE}, {position}");
        }
        let Some(row) = self.row(index) else {
            return summary;
        };
        let favorite = self.visible[index].favorite;
        let mut value = format!("{}, {position}", row.accessible_label());
        if row.selected {
            value.push_str(", selected");
        }
        if favorite {
            value.push_str(", favorite");
        }
        if self.star_focused {
            let action = star_action(favorite).0;
            return format!("{action}, {value}");
        }
        value
    }

    pub(super) fn list_height(&self) -> Pixels {
        if self.menu.rows.is_empty() {
            return px(EMPTY_HEIGHT);
        }
        let height = ROW * self.menu.rows.len() as f32
            + HEADING * self.full_heading_count as f32
            + DIVIDER * self.full_divider_count as f32;
        px(height.min(MAX_HEIGHT))
    }

    pub(super) fn popup_width(&self, window: &Window) -> Pixels {
        let style = window.text_style();
        let measure = |text: &str, size| {
            let line = text.lines().next().unwrap_or_default();
            window
                .text_system()
                .layout_line(line, px(size), &[style.to_run(line.len())], None)
                .width
        };
        let limit = (window.viewport_size().width - px(24.)).clamp(px(1.), px(MAX_WIDTH));
        let mut width = px(MIN_WIDTH);
        let mut last_group = None;
        for row in &self.menu.rows {
            let mut text = measure(&row.title, 13.);
            if let Some(subtitle) = row.subtitle() {
                text += measure(subtitle, 12.);
            }
            if row.key.is_some() {
                if last_group != Some(&row.group) {
                    text = text.max(measure(&row.group, 13.));
                    last_group = Some(&row.group);
                }
                text += px(STAR_WIDTH);
            }
            width = width.max(px(ROW_PADDING_AND_CHECK) + text);
            if width >= limit {
                return limit;
            }
        }
        width.ceil().min(limit)
    }
}

impl Render for ModelPicker {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let search = self.kind().placeholder();
        let limit = self.height_limit(window, px(MAX_HEIGHT));
        let status = match self.discovery {
            Discovery::Loading { .. } => Some("Loading other models…"),
            Discovery::Failed => Some("Couldn’t load other models. Reopen to retry."),
            Discovery::Complete => None,
        };
        let announce = window.is_a11y_active() && self.focus_handle(cx).is_focused(window);
        keys::bindings(column(), cx)
            .id("model-picker-content")
            .role(Role::Group)
            .aria_label(search)
            .when(announce, |view| {
                choices::announce(view, "model-picker-status", self.results.announcement())
            })
            .w_full()
            .min_w_0()
            .min_h_0()
            .max_h(limit)
            .text_size(px(13.))
            .pt(px(6.))
            .pb(px(4.))
            .pl(px(6.))
            .pr(px(4.))
            .gap(px(4.))
            .child(choices::picker_search(&self.search, search, cx))
            .when_some(status, |view, label| {
                view.child(
                    row()
                        .id("model-discovery")
                        .role(Role::Status)
                        .aria_label(label)
                        .flex_none()
                        .px(px(8.))
                        .py(px(4.))
                        .gap(px(6.))
                        .text_size(px(12.))
                        .text_color(cx.theme().muted_foreground)
                        .when(matches!(self.discovery, Discovery::Loading { .. }), |row| {
                            row.child(Spinner::new().xsmall())
                        })
                        .child(div().min_w_0().child(label)),
                )
            })
            .when(
                status.is_none() || !self.results.visible.is_empty(),
                |view| view.child(self.list(cx)),
            )
            .when(self.results.has_footer(), |view| {
                view.child(self.footer(cx))
            })
    }
}

impl ModelPicker {
    fn list(&self, cx: &Context<Self>) -> impl IntoElement + use<> {
        let count = self.results.visible.len();
        let list = list(
            self.scroll.clone(),
            cx.processor(|this, index, _, cx| this.item(index, cx).into_any_element()),
        )
        .size_full();
        let empty = match self.kind() {
            PickerKind::Models if self.results.menu.rows.is_empty() => "No models available",
            PickerKind::Models => "No matching models",
            PickerKind::Parameters => "No matching parameters",
            PickerKind::Modes => "No matching modes",
        };
        column()
            .id("model-results")
            .role(Role::ListBox)
            .aria_label(self.kind().placeholder())
            .aria_value(choices::result_count(count))
            .relative()
            .w_full()
            .h(self.results.list_height())
            .min_h_0()
            .overflow_hidden()
            .justify_center()
            .when(count > 0, |view| {
                view.child(list).child(Scrollbar::vertical(&self.scroll))
            })
            .when(count == 0, |view| {
                view.child(
                    div()
                        .text_center()
                        .text_color(cx.theme().muted_foreground)
                        .child(empty),
                )
            })
    }

    fn item(&self, index: usize, cx: &Context<Self>) -> Div {
        let Some(entry) = self.results.row(index) else {
            return div();
        };
        let favorite = self.results.visible[index].favorite;
        let active = self.results.index() == Some(index);
        let label = entry.accessible_label();
        let option = self
            .option(index, label.clone(), cx)
            .aria_selected(entry.selected)
            .aria_value(if favorite { "Favorite" } else { "" })
            .child(
                div()
                    .w(px(14.))
                    .pb(px(2.))
                    .flex_none()
                    .when(entry.selected, |d| {
                        d.child(
                            system_icon("checkmark", IconName::Check, 14)
                                .points(12)
                                .weight(FontWeight::SEMIBOLD)
                                .natural_size()
                                .color(choices::menu_label(cx)),
                        )
                    }),
            )
            .child(div().min_w_0().truncate().child(entry.title.clone()))
            .child(div().flex_1())
            .when_some(entry.subtitle(), |d, subtitle| {
                d.child(
                    div()
                        .max_w(relative(0.44))
                        .truncate()
                        .text_size(px(12.))
                        .text_color(cx.theme().muted_foreground)
                        .child(subtitle.to_owned()),
                )
            });
        let option = if let Some(key) = &entry.key {
            let (action, image) = star_action(favorite);
            let key = key.clone();
            let weak = cx.weak_entity();
            option
                .child(
                    self.star(key.clone(), active, image, action, cx)
                        .aria_description(label),
                )
                .context_menu(move |menu, _, _| {
                    let weak = weak.clone();
                    let key = key.clone();
                    menu.item(PopupMenuItem::new(action).on_click(move |_, w, cx| {
                        let _ = weak.update(cx, |this, cx| this.toggle(key.clone(), w, cx));
                    }))
                })
                .into_any_element()
        } else {
            option.into_any_element()
        };
        column()
            .w_full()
            .when(self.results.divider(index), |d| {
                d.child(
                    div()
                        .h(px(DIVIDER))
                        .pl(px(31.))
                        .pr(px(11.))
                        .py(px(5.))
                        .child(div().h(px(1.)).bg(choices::picker_separator(cx))),
                )
            })
            .when_some(self.results.heading(index), |d, heading| {
                d.child(
                    div()
                        .id(("picker-heading", index))
                        .role(Role::Heading)
                        .aria_label(heading.to_owned())
                        .h(px(HEADING))
                        .pl(px(31.))
                        .pt(px(6.))
                        .truncate()
                        .text_size(px(12.))
                        .font_weight(FontWeight::NORMAL)
                        .text_color(choices::group_label(cx))
                        .child(heading.to_owned()),
                )
            })
            .child(option)
    }

    fn option(&self, index: usize, label: SharedString, cx: &Context<Self>) -> Stateful<Div> {
        let active = self.results.index() == Some(index);
        let action = self.results.action(index);
        let id = match self.results.row(index).map(|row| &row.action) {
            Some(PickerEvent::Model(model)) => {
                ElementId::from((ElementId::from(model.harness.clone()), model.value.clone()))
            }
            Some(PickerEvent::Setting { id, value }) => {
                ElementId::from((ElementId::from(id.clone()), value.clone()))
            }
            Some(PickerEvent::Mode(id)) => ElementId::from(id.clone()),
            Some(PickerEvent::Manage(Some(id))) => ElementId::from(id.clone()),
            _ => ElementId::from("manage-harnesses"),
        };
        row()
            .id(id)
            .role(Role::ListBoxOption)
            .aria_label(label.clone())
            .tooltip(move |w, cx| Tooltip::new(label.clone()).build(w, cx))
            .w_full()
            .min_w_0()
            .h(px(ROW))
            .pt(px(2.))
            .flex_none()
            .font_weight(FontWeight::NORMAL)
            .when(!active, |d| d.text_color(choices::menu_label(cx)))
            .pl(px(11.))
            .pr(px(2.))
            .gap(px(6.))
            .rounded(px(6.))
            .cursor_pointer()
            .when(active, |d| d.bg(cx.theme().list_active))
            .when(active && !self.results.star_focused, |d| {
                d.aria_active_descendant()
            })
            .on_hover(cx.listener(move |this, inside, w, cx| this.hover(index, *inside, w, cx)))
            .on_click(cx.listener(move |this, _, _, cx| {
                if this.results.action(index) == action {
                    this.choose(index, cx);
                }
            }))
    }

    fn star(
        &self,
        key: ModelKey,
        active: bool,
        image: IconName,
        action: &'static str,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        let shortcut = if cx.platform_info().is_mac() {
            "⌘⇧F"
        } else {
            "Ctrl+Shift+F"
        };
        row()
            .id("model-favorite")
            .role(Role::Button)
            .aria_label(action)
            .aria_keyshortcuts(shortcut)
            .tooltip(move |w, cx| Tooltip::new(format!("{action} ({shortcut})")).build(w, cx))
            .size(px(STAR_WIDTH))
            .flex_none()
            .justify_center()
            .rounded(px(5.))
            .when(!active, |d| d.opacity(0.))
            .when(active && self.results.star_focused, |d| {
                d.border_1()
                    .border_color(cx.theme().primary)
                    .aria_active_descendant()
            })
            .hover(|style| style.bg(cx.theme().foreground.opacity(0.10)))
            .child(icon(image, 13.))
            .on_click(cx.listener(move |this, _, w, cx| {
                cx.stop_propagation();
                this.toggle(key.clone(), w, cx);
            }))
    }

    fn footer(&self, cx: &Context<Self>) -> Div {
        let action = MANAGE;
        div()
            .border_t_1()
            .border_color(if cx.theme().is_dark() {
                choices::picker_separator(cx)
            } else {
                cx.theme().border
            })
            .pt(px(4.))
            .flex_none()
            .child(
                self.option(self.results.visible.len(), action.into(), cx)
                    .role(Role::Button)
                    .child(div().w(px(14.)).flex_none())
                    .child(action),
            )
    }
}
