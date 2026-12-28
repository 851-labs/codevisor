use super::{
    Action, Menu, Row,
    rows::{Availability, Mark},
};
use crate::desk::sidebar::workspace::pin_menu_item;
use desktop_ui::{row, system_icon};
use gpui::{
    App, FontWeight, IntoElement, ParentElement, SharedString, Styled, Window, div, px, rems,
};
use gpui_component::{ActiveTheme, Icon, kbd::Kbd, menu::PopupMenuItem};
use gpui_kit_assets::IconName;

const SINGLE_ITEM_HEIGHT: f32 = 34.;

pub(super) enum Item {
    Mark(Mark),
    NewTab(Availability),
    Pin(bool),
    Rename(Row),
    Archive(Availability),
    Restore(bool),
    Keep,
    Close(Availability),
    Divider,
}

impl Item {
    pub(super) fn symbol(&self) -> &'static str {
        match self {
            Self::Mark(mark) if mark.attention.unread => "message",
            Self::Mark(_) => "message.badge",
            Self::NewTab(_) => "plus",
            Self::Pin(true) => "pin.slash",
            Self::Pin(false) | Self::Keep => "pin",
            Self::Rename(_) => "pencil",
            Self::Archive(_) => "archivebox",
            Self::Restore(_) => "arrow.uturn.backward",
            Self::Close(_) => "xmark",
            Self::Divider => "",
        }
    }
}

impl Menu {
    pub(super) fn row_item(&self, target: &Row, item: Item, single: bool) -> PopupMenuItem {
        let symbol = item.symbol();
        let symbol_item = |label: &'static str, icon| button(label, symbol, icon, single);
        let perform = |item, action: Action| {
            let target = target.clone();
            self.bind(item, move |desk, window, cx| {
                target.perform(action.clone(), desk, window, cx)
            })
        };
        match item {
            Item::Mark(mark) => self.mark_item(target, mark, symbol, single),
            Item::NewTab(state) => {
                let item = symbol_item("New Tab", IconName::Plus);
                perform(state.apply(item), Action::NewTab)
            }
            Item::Pin(was_pinned) => {
                let (title, icon) = pin_menu_item(was_pinned);
                perform(symbol_item(title, icon), Action::Pin { was_pinned })
            }
            Item::Rename(row) => {
                let title = if row.pane_id().is_some() {
                    "Rename Chat…"
                } else {
                    "Rename"
                };
                let item = symbol_item(title, IconName::Pencil);
                self.bind(item, move |desk, w, cx| row.rename(desk, w, cx))
            }
            Item::Archive(state) => {
                let target = target.clone();
                let item = symbol_item("Archive", IconName::Archive);
                self.bind(state.apply(item), move |desk, w, cx| {
                    target.archive(desk, w, cx)
                })
            }
            Item::Restore(enabled) => {
                let item = symbol_item("Restore", IconName::ArchiveRestore);
                perform(item.disabled(!enabled), Action::Restore)
            }
            Item::Keep => perform(symbol_item("Keep Tab", IconName::Pin), Action::Keep),
            Item::Close(state) => {
                let item = symbol_item("Close Tab", IconName::X);
                perform(state.apply(item), Action::Close)
            }
            Item::Divider => PopupMenuItem::separator(),
        }
    }

    fn mark_item(
        &self,
        row: &Row,
        mark: Mark,
        symbol: &'static str,
        single: bool,
    ) -> PopupMenuItem {
        let item = self.mark(mark.connection, mark.session.clone(), mark.attention);
        let PopupMenuItem::Item {
            label,
            handler: Some(handler),
            ..
        } = item
        else {
            return item;
        };
        let icon = if mark.attention.unread {
            IconName::MessageSquare
        } else {
            IconName::MessageSquareDot
        };
        let owner = self.0.clone();
        let target = row.clone();
        button(label, symbol, icon, single).on_click(move |event, window, cx| {
            if let Some(source) = owner.upgrade()
                && mark.current(&target, source.read(cx), cx)
            {
                handler(event, window, cx);
            }
        })
    }
}

impl Availability {
    pub(super) fn apply(self, item: PopupMenuItem) -> PopupMenuItem {
        match self {
            Self::Disabled => item.disabled(true),
            Self::Enabled => item,
            Self::Shortcut(command) => item.action(Box::new(command)),
        }
    }
}

pub(super) fn present(item: PopupMenuItem, window: &Window, cx: &App) -> PopupMenuItem {
    let PopupMenuItem::ElementItem {
        action: Some(command),
        handler: Some(handler),
        render,
        icon,
        accessibility_label,
        disabled: false,
        checked,
    } = item
    else {
        return item;
    };
    let shortcut = window
        .focused(cx)
        .and_then(|focus| Kbd::binding_for_action_in(command.as_ref(), &focus, window))
        .or_else(|| Kbd::global_binding_for_action(command.as_ref(), window));
    PopupMenuItem::ElementItem {
        action: None,
        handler: Some(handler),
        render: Box::new(move |window, cx| {
            row()
                .flex_1()
                .justify_between()
                .gap(px(12.))
                .child(render(window, cx))
                .children(shortcut.clone().map(|key| {
                    div()
                        .flex_none()
                        .text_size(px(13.))
                        .text_color(cx.theme().muted_foreground)
                        .child(key.appearance(false))
                }))
                .into_any_element()
        }),
        icon,
        accessibility_label,
        disabled: false,
        checked,
    }
}

fn button(
    label: impl Into<SharedString>,
    symbol: &'static str,
    icon: IconName,
    single: bool,
) -> PopupMenuItem {
    let label = label.into();
    let title = label.clone();
    PopupMenuItem::element(move |window, _| {
        let height = if single {
            px(SINGLE_ITEM_HEIGHT) - window.rem_size() * 0.5
        } else {
            px(24.) - window.rem_size() * 0.125
        };
        row()
            .h(height)
            .gap(px(5.))
            .text_size(px(13.))
            .font_weight(FontWeight::NORMAL)
            .child(system_icon(symbol, icon, 16).points(13))
            .child(title.clone())
    })
    .accessibility_label(label)
    .icon(Icon::empty().size(px(0.)).mr(rems(-0.25)))
}
