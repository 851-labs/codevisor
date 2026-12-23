use super::{Desk, groups::Id};
use crate::profile::{Grouping, RowDetail};
use desktop_core::navigation::Attention;
use gpui::{Context, WeakEntity, Window};
use gpui_component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName;
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct Menu(WeakEntity<Desk>);

impl Menu {
    pub fn new(cx: &Context<Desk>) -> Self {
        Self(cx.weak_entity())
    }

    // Native web views sit above GPUI overlays. An open submenu can
    // extend out of the sidebar, even when its trigger is entirely inside.
    fn cover_browser(&self, cx: &mut Context<PopupMenu>) {
        let menu = cx.entity();
        let id = menu.entity_id();
        let _ = self.0.update(cx, |desk, cx| {
            desk.sidebar_menu = Some(id);
            cx.notify();
        });
        let owner = self.0.clone();
        let clear = move |cx: &mut gpui::App| {
            let _ = owner.update(cx, |desk, cx| {
                if desk.sidebar_menu == Some(id) {
                    desk.sidebar_menu = None;
                    cx.notify();
                }
            });
        };
        let dismiss = clear.clone();
        cx.subscribe(&menu, move |_, _, _: &gpui::DismissEvent, cx| dismiss(cx))
            .detach();
        cx.on_release(move |_, cx| clear(cx)).detach();
    }

    fn item(
        &self,
        label: impl Into<gpui::SharedString>,
        action: impl Fn(&mut Desk, &mut Window, &mut Context<Desk>) + 'static,
    ) -> PopupMenuItem {
        let owner = self.0.clone();
        PopupMenuItem::new(label).on_click(move |_, window, cx| {
            let _ = owner.update(cx, |desk, cx| action(desk, window, cx));
        })
    }

    fn create(&self, moving: Option<String>) -> PopupMenuItem {
        self.item("New Section…", move |desk, window, cx| {
            desk.section_prompt(None, moving.clone(), window, cx)
        })
        .icon(IconName::FolderPlus)
    }

    pub fn sidebar(
        &self,
        menu: PopupMenu,
        w: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        self.cover_browser(cx);
        let desk = owner.read(cx);
        let selected = desk.state.grouping;
        let details = desk.state.row_details.clone();
        let grouping = self.clone();
        let rows = self.clone();
        menu.item(self.create(None).disabled(!desk.editable()))
            .separator()
            .submenu("Grouping", w, cx, move |mut menu, _, _| {
                for (option, title) in [
                    (Grouping::Flat, "None"),
                    (Grouping::Project, "Project"),
                    (Grouping::Machine, "Machine"),
                ] {
                    menu = menu.item(
                        grouping
                            .item(title, move |desk, _, cx| {
                                desk.state.grouping = option;
                                desk.state.collapsed.remove(&Id::List.key());
                                desk.save(cx);
                                cx.notify();
                            })
                            .checked(selected == option),
                    );
                }
                menu
            })
            .submenu("Row Details", w, cx, move |mut menu, _, _| {
                for detail in RowDetail::ALL {
                    let label = match detail {
                        RowDetail::PullRequest => "PR",
                        RowDetail::Machine => "Machine",
                        RowDetail::Status => "Status",
                        RowDetail::Project => "Project",
                        RowDetail::Branch => "Branch",
                        RowDetail::Handle => "Handle",
                    };
                    if detail == RowDetail::Status {
                        menu = menu.separator();
                    }
                    menu = menu.item(
                        rows.item(label, move |desk, _, cx| {
                            if !desk.state.row_details.remove(&detail) {
                                desk.state.row_details.insert(detail);
                            }
                            desk.save(cx);
                            cx.notify();
                        })
                        .checked(details.contains(&detail)),
                    );
                }
                menu
            })
    }

    pub fn workspace(
        &self,
        id: &str,
        mut menu: PopupMenu,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        self.cover_browser(cx);
        let desk = owner.read(cx);
        let Some(ws) = desk.nav.workspace(id) else {
            return menu;
        };
        let archive = !ws.is_archived;
        if archive {
            let ws_id = id.to_owned();
            menu = menu
                .item(
                    self.item("New Tab", move |desk, w, cx| {
                        if desk.nav.workspace(&ws_id).is_some_and(|w| !w.is_archived) {
                            desk.pick_workspace(&ws_id, w, cx);
                            desk.new_tab(None, w, cx);
                        }
                    })
                    .icon(IconName::Plus),
                )
                .separator();
            if let Some(session) = desk.nav.main_session(ws)
                && let Some(attention) = session.attention()
            {
                menu = menu.item(self.mark(session.id.clone(), attention));
            }
            let ws_id = id.to_owned();
            let pinned = desk.state.pinned.contains(id);
            menu = menu.item(
                self.item(if pinned { "Unpin" } else { "Pin" }, move |desk, _, cx| {
                    desk.pin(ws_id.clone(), cx)
                })
                .icon(IconName::Pin)
                .disabled(!desk.listing().tree.can_pin(id)),
            );
            if desk.editable() {
                let sections = desk.sections.data.items.clone();
                let current = desk.sections.data.membership(id);
                let ws_id = id.to_owned();
                let entries = self.clone();
                menu = menu.submenu_with_icon(
                    Some(IconName::Folder.into()),
                    "Move to Section",
                    window,
                    cx,
                    move |mut menu, _, _| {
                        let target = |title: String, custom: Option<Uuid>| {
                            let ws_id = ws_id.clone();
                            entries
                                .item(title, move |desk, _, cx| {
                                    desk.place_workspace(
                                        ws_id.clone(),
                                        custom.map_or(Id::List, Id::Custom),
                                        None,
                                        cx,
                                    )
                                })
                                .checked(!pinned && current == custom)
                        };
                        menu = menu.item(target("No Section".into(), None)).separator();
                        for section in &sections {
                            menu = menu.item(target(section.name.clone(), Some(section.id)));
                        }
                        menu.separator().item(entries.create(Some(ws_id.clone())))
                    },
                );
            }
        }
        let rename = id.to_string();
        let workspace = id.to_string();
        menu.item(
            self.item("Rename…", move |desk, w, cx| {
                desk.rename_workspace(&rename, w, cx)
            })
            .icon(IconName::Pencil),
        )
        .separator()
        .item(
            self.item(
                if archive { "Archive…" } else { "Restore" },
                move |desk, w, cx| {
                    if desk
                        .nav
                        .workspace(&workspace)
                        .is_some_and(|ws| ws.is_archived != archive)
                    {
                        desk.change_archive(workspace.clone(), archive, w, cx);
                    }
                },
            )
            .icon(IconName::Archive),
        )
    }

    pub fn mark(&self, session: String, attention: Attention) -> PopupMenuItem {
        let (label, icon) = if attention.unread {
            ("Mark as Read", IconName::MailOpen)
        } else {
            ("Mark as Unread", IconName::Mail)
        };
        self.item(label, move |desk, _, cx| desk.mark(&session, attention, cx))
            .icon(icon)
    }

    pub fn section(&self, id: Uuid, mut menu: PopupMenu, cx: &mut Context<PopupMenu>) -> PopupMenu {
        let Some(owner) = self.0.upgrade() else {
            return menu;
        };
        self.cover_browser(cx);
        let desk = owner.read(cx);
        let sections = &desk.sections.data.items;
        let Some(i) = sections.iter().position(|s| s.id == id) else {
            return menu;
        };
        if !desk.editable() {
            return menu.label("Sections unavailable");
        }
        menu = menu.item(
            self.item("Rename Section…", move |desk, w, cx| {
                desk.section_prompt(Some(id), None, w, cx)
            })
            .icon(IconName::Pencil),
        );
        for (label, delta, disabled) in [
            ("Move Up", -1, i == 0),
            ("Move Down", 1, i + 1 == sections.len()),
        ] {
            menu = menu.item(
                self.item(label, move |desk, _, cx| {
                    let data = &desk.sections.data;
                    if let Some(index) = data.items.iter().position(|s| s.id == id) {
                        desk.commit_sections(
                            data.reorder(id, index.saturating_add_signed(delta)),
                            None,
                            None,
                            cx,
                        );
                    }
                })
                .disabled(disabled),
            );
        }
        menu.separator().item(
            self.item("Delete Section", move |desk, _, cx| {
                let changes = desk.sections.data.delete(id);
                desk.commit_sections(Ok(changes), None, None, cx);
            })
            .icon(IconName::Trash)
            .danger(),
        )
    }
}

impl Desk {
    pub(in crate::desk) fn mark(&mut self, id: &str, attention: Attention, cx: &mut Context<Self>) {
        if self.nav.session(id).and_then(|s| s.attention()) != Some(attention) {
            return;
        }
        let id = id.to_owned();
        self.manual_unread = (!attention.unread
            && self.current().and_then(|p| p.session_id()) == Some(id.as_str()))
        .then(|| (id.clone(), attention.sequence));
        let client = self.client.clone();
        desktop_ui::run(
            cx,
            async move { attention.toggle(&id, &client).await },
            |desk, result, _| {
                if let Err(e) = result {
                    desk.manual_unread = None;
                    desk.notice = Some(e.to_string());
                }
                desk.refresh();
            },
        )
        .detach();
    }
}
