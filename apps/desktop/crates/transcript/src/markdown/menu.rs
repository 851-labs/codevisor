use crate::{
    OpenMarkdownLink, TranscriptPane, media,
    model::Turn,
    rows::{Kind, Row},
};
use desktop_browser::{BrowserLink, BrowserLinkDestination as Destination};
use gpui::{App, ClickEvent, Context, MouseButton, Pixels, Point, WeakEntity, Window, prelude::*};
use gpui_component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName;
use std::sync::{Arc, Weak};

#[derive(Clone)]
pub(super) struct Message {
    owner: WeakEntity<TranscriptPane>,
    id: String,
    turn: Weak<Turn>,
}

pub(super) enum Trigger<'a> {
    Link(&'a str),
    Pointer(Point<Pixels>),
    Keyboard,
}

impl Message {
    pub fn new(row: &Row, cx: &Context<TranscriptPane>) -> Self {
        Self {
            owner: cx.weak_entity(),
            id: row.id.clone(),
            turn: Arc::downgrade(&row.turn),
        }
    }

    fn current<'a>(&self, pane: &'a TranscriptPane) -> Option<(usize, &'a Row)> {
        let index = pane.rows.iter().position(|line| line.id() == self.id)?;
        let row = pane.rows[index].message()?;
        self.turn
            .ptr_eq(&Arc::downgrade(&row.turn))
            .then_some((index, row))
    }

    pub fn click(&self, url: &str, event: &ClickEvent, window: &mut Window, cx: &mut App) {
        match event {
            ClickEvent::Mouse(click) if click.up.button == MouseButton::Right => {
                return self.show(Trigger::Link(url), window, cx);
            }
            ClickEvent::Mouse(click)
                if !matches!(click.up.button, MouseButton::Left | MouseButton::Middle) =>
            {
                return;
            }
            ClickEvent::Touch(click) if click.long_press => return,
            _ => {}
        }
        let _ = self.owner.update(cx, |pane, cx| {
            let Some((_, message)) = self.current(pane) else {
                return;
            };
            if pane.selection.anchor.is_some() && pane.selection.extent.is_some() {
                return;
            }
            if message.kind == Kind::User && url.starts_with(crate::quote::PREFIX) {
                if let Some(turn) = self.turn.upgrade()
                    && let Some(markup) = crate::quote::linked_markup(&turn.item.text, url)
                {
                    pane.reveal_quote(markup, cx);
                }
            } else {
                pane.open_link(&self.id, url, window, cx);
            }
        });
    }

    pub fn show(&self, trigger: Trigger<'_>, window: &mut Window, cx: &mut App) {
        let Some(pane) = self.owner.upgrade() else {
            return;
        };
        let focus = window
            .focused(cx)
            .unwrap_or_else(|| pane.read(cx).focus.clone());
        let menu = PopupMenu::build(window, cx, |menu, window, cx| {
            self.build(menu.action_context(focus), trigger, window, cx)
        });
        if !menu.read(cx).is_empty() {
            pane.update(cx, |pane, cx| pane.present_file_menu(menu, window, cx));
        }
    }

    pub fn build(
        &self,
        menu: PopupMenu,
        trigger: Trigger<'_>,
        window: &mut Window,
        cx: &mut App,
    ) -> PopupMenu {
        let Some(pane) = self.owner.upgrade() else {
            return menu;
        };
        pane.update(cx, |pane, cx| {
            let Some((index, message)) = self.current(pane) else {
                return menu;
            };
            if let Some(doc) = pane.documents.cache.get(&self.id)
                && doc.turn.ptr_eq(&self.turn)
                && !doc.state.read(cx).is_parsing()
            {
                let state = doc.state.read(cx);
                let target = match trigger {
                    Trigger::Link(url) => Some(url),
                    Trigger::Pointer(point) => doc.links.target_at(state, point),
                    Trigger::Keyboard => doc
                        .links
                        .selected_target(state)
                        .or_else(|| doc.links.target_at(state, window.mouse_position())),
                };
                if let Some(target) = target {
                    if let Some(file) = pane.inline_file(&self.id, target) {
                        return pane.row_file_actions(&self.id, cx).build(
                            menu,
                            Some(&self.id),
                            &file,
                        );
                    }
                    if let Some(url) = web_address(target) {
                        return web_links(
                            menu,
                            (!pane.client.is_runner()).then_some(&self.owner),
                            url,
                        );
                    }
                }
            }

            let target = match trigger {
                Trigger::Pointer(point) => {
                    let Some(target) = pane.pointer_target(index, point, window, cx) else {
                        return menu;
                    };
                    target
                }
                _ => pane.action_target(index, message, window, cx),
            };
            let owner = self.owner.clone();
            let action = move |add, window: &mut Window, cx: &mut App| {
                let _ = owner.update(cx, |pane, cx| pane.message_action(&target, add, window, cx));
            };
            let copy = action.clone();
            menu.item(
                PopupMenuItem::new("Copy").on_click(move |_, window, cx| copy(false, window, cx)),
            )
            .when(pane.interactive(), |menu| {
                menu.item(
                    PopupMenuItem::new("Add to Chat")
                        .on_click(move |_, window, cx| action(true, window, cx)),
                )
            })
        })
    }
}

const DESTINATIONS: [(&str, IconName, Destination); 3] = [
    (
        "Open Link in New Tab",
        IconName::SquarePlus,
        Destination::ForegroundTab,
    ),
    (
        "Open Link in New Window",
        IconName::PanelsTopLeft,
        Destination::Window,
    ),
    (
        "Open Link in Split",
        IconName::Columns2,
        Destination::SplitRight,
    ),
];

fn web_address(target: &str) -> Option<String> {
    let address = BrowserLink::parse(target)?.into_address();
    (!address.starts_with(media::ATTACHMENTS)).then_some(address)
}

pub(crate) fn web_menu(
    target: &str,
    in_app: Option<&WeakEntity<TranscriptPane>>,
    window: &mut Window,
    cx: &mut App,
) -> Option<gpui::Entity<PopupMenu>> {
    let url = web_address(target)?;
    Some(PopupMenu::build(window, cx, |menu, _, _| {
        web_links(menu, in_app, url)
    }))
}

fn web_links(
    mut menu: PopupMenu,
    in_app: Option<&WeakEntity<TranscriptPane>>,
    url: String,
) -> PopupMenu {
    if let Some(owner) = in_app {
        for (label, icon, destination) in DESTINATIONS {
            let owner = owner.clone();
            let event = OpenMarkdownLink {
                url: url.clone(),
                destination,
            };
            menu = menu.item(
                PopupMenuItem::new(label)
                    .icon(icon)
                    .on_click(move |_, _, cx| {
                        let _ = owner.update(cx, |_, cx| cx.emit(event.clone()));
                    }),
            );
        }
        menu = menu.separator();
    }
    let address = url.clone();
    menu.item(
        PopupMenuItem::new("Open Link in Default Browser")
            .icon(IconName::Globe)
            .on_click(move |_, _, cx| cx.open_url(&url)),
    )
    .separator()
    .item(
        PopupMenuItem::new("Copy Link Address")
            .icon(IconName::Link)
            .on_click(move |_, _, cx| media::copy_text(address.clone(), cx)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_destinations_keep_the_path_query_and_fragment_and_exclude_internal_links() {
        let url = "https://example.org/folder/a%20b?view=one#section";
        assert_eq!(web_address(url).as_deref(), Some(url));
        assert_eq!(
            web_address("http://localhost:8100").as_deref(),
            Some("http://localhost:8100/")
        );
        for target in [
            "https://ATTACHMENTS.codevisor.invalid/id?name=a.txt",
            "codevisor-quote:1",
            "file:///example.md",
            "src/lib.rs#L2",
            "#heading",
            "javascript:alert(1)",
            "mailto:example@example.org",
        ] {
            assert!(web_address(target).is_none(), "{target}");
        }
    }
}
