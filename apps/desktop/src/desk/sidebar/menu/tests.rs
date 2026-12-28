use super::{
    Entry, Menu, Placement, PopupMenuItem, Row, Tab, Workspace,
    rows::{Availability, Mark, shortcut_target},
};
use crate::{
    desk::{Command, sidebar::groups::tests::connection},
    layout::{Direction, Layout},
};
use desktop_core::{navigation::Session, sections::Sections};
use gpui::{WeakEntity, px};
use serde_json::json;

#[cfg(feature = "ui-frames")]
mod interaction;
mod marks;

pub(super) fn target(archived: bool, tab: bool) -> Row {
    let workspace = serde_json::from_value(json!({
        "id":"ws","name":"Prawn","projectId":"p","serverId":"host",
        "handle":"prawn","createdAt":"start","isArchived":archived
    }))
    .unwrap();
    let pane = tab.then(|| {
        serde_json::from_value(json!({
            "id":"side","title":"Side","workspaceId":"ws","providerId":"codevisor",
            "paneType":"chat","resourceKind":"session","resourceId":"chat",
            "revision":1,"createdAt":"start"
        }))
        .unwrap()
    });
    Row::new(connection(), &workspace, pane.as_ref())
}

pub(super) fn session(unread: bool) -> Session {
    serde_json::from_value(json!({
        "id":"chat","serverId":"host","projectId":"p","workspaceId":"ws",
        "title":"Side","harnessId":"h","createdAt":"start",
        "latestAttentionSequence":7,"unreadCount":u64::from(unread)
    }))
    .unwrap()
}

#[derive(Debug, PartialEq, Eq)]
enum Display {
    Action(String, Option<Command>),
    Disabled(String),
    Divider,
    Move,
}

use Display::{Disabled, Divider, Move};

fn action(title: &str) -> Display {
    Display::Action(title.into(), None)
}

fn shortcut(title: &str, command: Command) -> Display {
    Display::Action(title.into(), Some(command))
}

fn display(row: &Row, entries: Vec<Entry>) -> Vec<Display> {
    let menu = Menu(WeakEntity::new_invalid());
    let single = entries.len() == 1;
    entries
        .into_iter()
        .map(|entry| {
            let Entry::Item(item) = entry else {
                return Move;
            };
            match menu.row_item(row, item, single) {
                PopupMenuItem::Separator => Divider,
                PopupMenuItem::ElementItem {
                    accessibility_label: Some(label),
                    handler: Some(_),
                    disabled,
                    action,
                    ..
                } => {
                    let command =
                        action.map(|a| *a.as_ref().as_any().downcast_ref::<Command>().unwrap());
                    if disabled {
                        assert_eq!(command, None);
                        return Disabled(label.to_string());
                    }
                    Display::Action(label.to_string(), command)
                }
                _ => panic!("Expected a named, keyboard-activatable row action"),
            }
        })
        .collect()
}

fn tab_items(row: &Row, tab: Tab) -> Vec<Display> {
    display(row, tab.entries().into_iter().map(Entry::Item).collect())
}

#[test]
fn rename_stays_with_pin_before_the_optional_section_group() {
    let row = target(false, false);
    let active = Workspace::Active {
        mark: Mark::for_session(row.at.connection, "host", &session(true), false),
        new_tab: Availability::Shortcut(Command::NewTab),
        placement: Placement {
            pin: Some(true),
            sections: Some(Sections::default()),
        },
        rename: Some(row.clone()),
        archive: Some(Availability::Shortcut(Command::Archive)),
    };
    assert_eq!(active.min_width(), px(208.));
    assert_eq!(
        display(&row, active.entries()),
        [
            action("Mark as Read"),
            Divider,
            shortcut("New Tab", Command::NewTab),
            Divider,
            action("Unpin"),
            action("Rename"),
            Divider,
            Move,
            Divider,
            shortcut("Archive", Command::Archive)
        ]
    );

    let inactive = Workspace::Active {
        mark: None,
        new_tab: Availability::Enabled,
        placement: Placement {
            pin: Some(false),
            sections: None,
        },
        rename: Some(row.clone()),
        archive: Some(Availability::Enabled),
    };
    assert_eq!(inactive.min_width(), px(181.));
    assert_eq!(
        display(&row, inactive.entries()),
        [
            action("New Tab"),
            Divider,
            action("Pin"),
            action("Rename"),
            Divider,
            action("Archive")
        ]
    );
}

#[test]
fn a_standalone_move_submenu_does_not_start_with_a_divider() {
    let row = target(false, false);
    let extension = |pin| {
        Placement {
            pin,
            sections: Some(Sections::default()),
        }
        .entries(None)
    };
    assert_eq!(display(&row, extension(None)), [Move]);
    assert_eq!(
        display(&row, extension(Some(false))),
        [action("Pin"), Divider, Move]
    );
}

#[test]
fn archived_workspaces_offer_restore_first_and_only_keep_an_editable_rename() {
    let row = target(true, false);
    let editable = Workspace::Archived {
        restore: true,
        rename: Some(row.clone()),
    };
    assert_eq!(
        display(&row, editable.entries()),
        [action("Restore"), Divider, action("Rename")]
    );

    let pending = Workspace::Archived {
        restore: false,
        rename: None,
    };
    assert_eq!(
        display(&row, pending.entries()),
        [Disabled("Restore".into())]
    );
}

#[test]
fn pending_archive_has_no_shortcut_or_empty_placement_group() {
    let row = target(false, false);
    let workspace = Workspace::Active {
        mark: None,
        new_tab: Availability::Disabled,
        placement: Placement {
            pin: None,
            sections: None,
        },
        rename: None,
        archive: Some(Availability::Disabled),
    };
    assert_eq!(workspace.min_width(), px(181.));
    assert_eq!(
        display(&row, workspace.entries()),
        [
            Disabled("New Tab".into()),
            Divider,
            Disabled("Archive".into())
        ]
    );
}

#[test]
fn chat_actions_precede_close_and_fixed_runner_chats_have_no_dangling_divider() {
    let row = target(false, true);
    let tab = |runner, unread| Tab {
        mark: Mark::for_session(row.at.connection, "host", &session(unread), runner),
        rename: Some(row.clone()),
        preview: false,
        close: (!runner).then_some(Availability::Shortcut(Command::Close)),
    };
    assert_eq!(
        tab_items(&row, tab(false, false)),
        [
            action("Mark as Unread"),
            Divider,
            action("Rename Chat…"),
            Divider,
            shortcut("Close Tab", Command::Close)
        ]
    );
    assert_eq!(
        tab_items(&row, tab(true, true)),
        [action("Mark as Read"), Divider, action("Rename Chat…")]
    );
    assert_eq!(tab_items(&row, tab(true, false)), [action("Rename Chat…")]);
}

#[test]
fn keeping_a_preview_is_separate_from_closing_a_background_tab() {
    let row = target(false, true);
    let tab = |preview| Tab {
        mark: None,
        rename: None,
        preview,
        close: Some(Availability::Enabled),
    };
    assert_eq!(
        tab_items(&row, tab(true)),
        [action("Keep Tab"), Divider, action("Close Tab")]
    );
    assert_eq!(tab_items(&row, tab(false)), [action("Close Tab")]);
}

#[test]
fn active_child_keeps_workspace_shortcuts_but_close_must_target_the_whole_tab() {
    let row = target(false, true);
    let owner = row.at.connection;
    let mut layout = Layout::default();
    layout.reconcile(["main", "side", "file"]);
    layout.select("side");
    let applies = |pane, owner, selected, layout: &Layout| {
        shortcut_target(&row.at, pane, owner, selected, Some(layout))
    };
    assert!(applies(None, owner, Some("ws"), &layout));
    assert!(applies(Some("side"), owner, Some("ws"), &layout));
    assert!(!applies(Some("file"), owner, Some("ws"), &layout));
    assert!(!applies(None, connection(), Some("ws"), &layout));
    assert!(!applies(None, owner, Some("other"), &layout));

    layout.group("file", "side", Direction::Right);
    layout.select("side");
    assert!(!applies(Some("side"), owner, Some("ws"), &layout));
    assert!(applies(None, owner, Some("ws"), &layout));
}

#[test]
fn a_split_tab_mark_stays_with_its_active_chat_even_in_the_background() {
    let mut layout = Layout::default();
    layout.reconcile(["main", "side", "other"]);
    layout.group("other", "side", Direction::Right);
    layout.select("side");
    layout.select("main");
    assert!(Tab::focused(&layout, "side").is_some());
    assert!(Tab::focused(&layout, "other").is_none());

    layout.select("other");
    assert!(Tab::focused(&layout, "side").is_none());
    assert!(Tab::focused(&layout, "other").is_some());
}

#[test]
fn unread_actions_require_the_live_chat_owner_and_an_attention_sequence() {
    let owner = connection();
    let mark = |chat: &Session| Mark::for_session(owner, "host", chat, false);
    let mut chat = session(true);
    assert_eq!(mark(&chat).unwrap().attention.sequence, 7);
    chat.server_id = Some("other".into());
    assert!(mark(&chat).is_none());
    chat.server_id = Some("host".into());
    chat.is_archived = true;
    assert!(mark(&chat).is_none());
    chat.is_archived = false;
    chat.latest_attention_sequence = None;
    assert!(mark(&chat).is_none());
}

#[test]
fn manual_mark_uses_only_explicit_unread_counts_and_errors() {
    let row = target(false, true);
    let mut chat = session(false);
    chat.sidebar_state = "unread".into();
    chat.last_seen_attention_sequence = Some(3);
    let items = |chat: &Session, runner| {
        tab_items(
            &row,
            Tab {
                mark: Mark::for_session(row.at.connection, "host", chat, runner),
                rename: None,
                preview: false,
                close: None,
            },
        )
    };
    assert_eq!(items(&chat, false), [action("Mark as Unread")]);
    assert!(items(&chat, true).is_empty());

    chat.sidebar_state = "idle".into();
    chat.has_unread_error = true;
    assert_eq!(items(&chat, true), [action("Mark as Read")]);
}
