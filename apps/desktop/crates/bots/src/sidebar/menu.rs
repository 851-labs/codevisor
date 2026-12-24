use super::{BotSidebar, dialogs::SectionPrompt};
use crate::{editor::Target, sections::Section};
use gpui::{Context, WeakEntity, Window};
use gpui_component::menu::{PopupMenu, PopupMenuItem};
use gpui_kit_assets::IconName;
use std::rc::{Rc, Weak};
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct Menu {
    owner: WeakEntity<BotSidebar>,
    generation: Weak<()>,
}

#[derive(Clone, Copy)]
enum BotAction {
    Edit,
    Fork,
    Archive,
    Restore,
    Delete,
}

impl Menu {
    pub fn new(sidebar: &BotSidebar, cx: &Context<BotSidebar>) -> Self {
        Self {
            owner: cx.weak_entity(),
            generation: Rc::downgrade(&sidebar.generation),
        }
    }

    pub fn bot(
        &self,
        id: &str,
        mut menu: PopupMenu,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        if self.generation.upgrade().is_none() {
            return menu;
        }
        let Some(owner) = self.owner.upgrade() else {
            return menu;
        };
        let sidebar = owner.read(cx);
        let Some(conversation) = sidebar.roster.by_id(id) else {
            return menu;
        };
        if sidebar.writing.is_some()
            || sidebar
                .server(&conversation.bot.server_id)
                .is_none_or(|server| !server.available())
        {
            return menu.label("Updating…");
        }
        if conversation.bot.is_archived {
            return menu
                .item(self.action(
                    id,
                    "Unarchive",
                    IconName::ArchiveRestore,
                    BotAction::Restore,
                ))
                .separator()
                .item(
                    self.action(id, "Delete…", IconName::Trash, BotAction::Delete)
                        .danger(),
                );
        }

        if let Some(attention) = conversation.attention {
            let key = id.to_owned();
            let (label, icon) = if attention.unread {
                ("Mark as Read", IconName::MailOpen)
            } else {
                ("Mark as Unread", IconName::Mail)
            };
            menu = menu
                .item(self.item(label, icon, move |sidebar, _, cx| {
                    sidebar.mark(&key, attention, cx);
                }))
                .separator();
        }
        menu = menu
            .item(self.action(id, "Edit", IconName::Pencil, BotAction::Edit))
            .item(self.action(id, "Fork…", IconName::GitFork, BotAction::Fork));
        if sidebar.can_edit_sections() && !sidebar.roster.ambiguous_member(&conversation.bot) {
            let sections = sidebar.roster.sections.items.clone();
            let current = sidebar.roster.sections.membership(&conversation.bot.id);
            let moving = id.to_owned();
            let actions = self.clone();
            menu = menu.separator().submenu_with_icon(
                Some(IconName::Folder.into()),
                "Move to Section",
                window,
                cx,
                move |menu, _, _| actions.move_to(menu, &moving, &sections, current),
            );
        }
        menu.separator()
            .item(self.action(id, "Archive", IconName::Archive, BotAction::Archive))
    }

    fn action(
        &self,
        id: &str,
        label: &'static str,
        icon: IconName,
        action: BotAction,
    ) -> PopupMenuItem {
        let id = id.to_owned();
        self.item(label, icon, move |sidebar, window, cx| {
            let Some(conversation) = sidebar.roster.by_id(&id) else {
                return;
            };
            let bot = conversation.bot.clone();
            if bot.is_archived != matches!(action, BotAction::Restore | BotAction::Delete) {
                return;
            }
            match action {
                BotAction::Edit => sidebar.edit(Target::Edit(bot), window, cx),
                BotAction::Fork => sidebar.edit(Target::Fork(bot), window, cx),
                BotAction::Archive => sidebar.archive(bot, true, cx),
                BotAction::Restore => sidebar.archive(bot, false, cx),
                BotAction::Delete => sidebar.confirm_delete(&bot, window, cx),
            }
        })
    }

    fn move_to(
        &self,
        mut menu: PopupMenu,
        id: &str,
        sections: &[Section],
        current: Option<Uuid>,
    ) -> PopupMenu {
        let target = |label: String, to: Option<Uuid>| {
            let id = id.to_owned();
            let owner = self.owner.clone();
            let generation = self.generation.clone();
            PopupMenuItem::new(label)
                .checked(current == to)
                .on_click(move |_, _, cx| {
                    if generation.upgrade().is_none() {
                        return;
                    }
                    let _ = owner.update(cx, |sidebar, cx| {
                        if let Some(changes) = sidebar.roster.move_bot(&id, to) {
                            sidebar.change_sections(Some(&id), Ok(changes), cx);
                        }
                    });
                })
        };
        menu = menu.item(target("No Section".into(), None)).separator();
        for section in sections {
            menu = menu.item(target(section.name.clone(), Some(section.id)));
        }
        menu.separator().item(self.new_section(Some(id.to_owned())))
    }

    pub fn section(&self, id: Uuid, menu: PopupMenu, cx: &Context<PopupMenu>) -> PopupMenu {
        if self.generation.upgrade().is_none() {
            return menu;
        }
        let Some(owner) = self.owner.upgrade() else {
            return menu;
        };
        let sidebar = owner.read(cx);
        let sections = &sidebar.roster.sections.items;
        let Some(index) = sections.iter().position(|s| s.id == id) else {
            return menu;
        };
        if sidebar.writing.is_some() {
            return menu.label("Updating…");
        }
        if !sidebar.can_edit_sections() {
            return menu.label("Sections unavailable");
        }
        menu.item(self.item(
            "Rename Section…",
            IconName::Pencil,
            move |sidebar, window, cx| {
                sidebar.prompt(SectionPrompt::Rename(id), window, cx);
            },
        ))
        .item(
            self.move_section(id, "Move Up", IconName::ArrowUp, -1)
                .disabled(index == 0),
        )
        .item(
            self.move_section(id, "Move Down", IconName::ArrowDown, 1)
                .disabled(index + 1 == sections.len()),
        )
        .separator()
        .item(
            self.item("Delete Section", IconName::Trash, move |sidebar, _, cx| {
                let changes = sidebar.roster.sections.delete(id);
                sidebar.change_sections(None, Ok(changes), cx);
            })
            .danger(),
        )
    }

    fn move_section(
        &self,
        id: Uuid,
        label: &'static str,
        icon: IconName,
        delta: isize,
    ) -> PopupMenuItem {
        self.item(label, icon, move |sidebar, _, cx| {
            let sections = &sidebar.roster.sections;
            if let Some(index) = sections.items.iter().position(|section| section.id == id) {
                sidebar.change_sections(
                    None,
                    sections.reorder(id, index.saturating_add_signed(delta)),
                    cx,
                );
            }
        })
    }

    pub fn new_section(&self, moving: Option<String>) -> PopupMenuItem {
        self.item(
            "New Section…",
            IconName::FolderPlus,
            move |sidebar, window, cx| {
                sidebar.prompt(
                    SectionPrompt::Create {
                        moving: moving.clone(),
                    },
                    window,
                    cx,
                );
            },
        )
    }

    fn item(
        &self,
        label: &'static str,
        icon: IconName,
        action: impl Fn(&mut BotSidebar, &mut Window, &mut Context<BotSidebar>) + Clone + 'static,
    ) -> PopupMenuItem {
        let menu = self.clone();
        PopupMenuItem::new(label)
            .icon(icon)
            .on_click(move |_, window, cx| {
                let menu = menu.clone();
                let action = action.clone();
                window.defer(cx, move |window, cx| {
                    if menu.generation.upgrade().is_none() {
                        return;
                    }
                    let _ = menu.owner.update(cx, |sidebar, cx| {
                        if window.focused(cx).is_none() && sidebar.focus.is_rendered(window) {
                            sidebar.focus.focus(window, cx);
                        }
                        action(sidebar, window, cx);
                    });
                });
            })
    }
}
