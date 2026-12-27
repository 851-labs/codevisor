use super::{
    Action, Choices, Div, Live, SettingsPane, Ui, choices::Retention, layout, permissions,
};
use desktop_ui::row;
use gpui::{ParentElement, Styled, px};

pub(super) fn sections(view: Div, ui: &Ui, live: Option<&Live>) -> Div {
    if live.is_none() && ui.pane.loading.is_some() {
        return view
            .child(ui.empty("Loading privacy and chat retention…"))
            .child(permissions::section(ui));
    }
    let offline = ui.pane.preferences.offline_choices;
    let current = offline.visible(live.map(|source| source.choices));
    let pending = offline.pending;
    let local = live.is_none() || !pending.empty();
    let edit = |change: Choices| {
        if let Some(live) = live.filter(|_| !local) {
            live.save(change, pending)
        } else {
            Action::preference(move |prefs| {
                let draft = &mut prefs.offline_choices.pending;
                *draft = draft.with(change);
            })
        }
    };
    view.child(retention(
        ui,
        current.archived_chat_retention.unwrap_or_default(),
        &edit,
        local,
    ))
    .child(permissions::section(ui))
    .child(privacy(ui, current, &edit, local))
    .children(sync_notice(ui, live))
}

fn sync_notice(ui: &Ui, live: Option<&Live>) -> Option<Div> {
    let local = ui.pane.preferences.offline_choices;
    let pending = local.pending;
    let notice = match live {
        Some(source) if !pending.empty() => {
            let machine = ui
                .pane
                .machine
                .as_ref()
                .map(|m| m.name.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("this machine");
            let review = review(source, pending, machine);
            ui.line(
                "Review offline changes",
                format!("Review your saved choices before syncing through {machine}."),
            )
            .child(ui.button("review-offline", "Review…", review))
        }
        Some(_) => return None,
        None if ui.pane.client().is_some() => ui
            .line(
                "Couldn’t load shared settings",
                "Changes made here are saved locally for review.",
            )
            .child(ui.button("retry-sync", "Retry", Action::new(SettingsPane::refresh))),
        None => {
            let detail = if local.last_seen.is_some() {
                "Showing the last known settings with your local changes. Connect to review and sync."
            } else {
                "Showing defaults with your local changes. Connect to review and sync."
            };
            ui.connect(detail)
        }
    };
    let mut rows = vec![notice];
    if !pending.empty() {
        rows.push(ui.actions().child(ui.button(
            "discard-offline",
            "Discard Offline Changes…",
            discard(pending),
        )));
    }
    Some(layout::section(ui, "Privacy and Chat Retention", rows, ""))
}

fn discard(pending: Choices) -> Action {
    Action::preference(move |prefs| prefs.offline_choices.discard(pending)).confirm(
        "Discard offline changes?",
        "This removes the privacy and chat retention changes saved on this device. Your machines won’t be changed.",
        "Discard",
    )
}

fn review(live: &Live, pending: Choices, machine: &str) -> Action {
    let title = format!("Apply changes through {machine}?");
    let mut detail = format!(
        "These settings sync across your machines.\n\n{}",
        pending.review(live.choices)
    );
    let save = live.save(pending, pending);
    if pending.shortens(live.choices) {
        detail.push_str("\n\nOlder archived chats and attachments will be permanently deleted. This can’t be undone.");
        save.confirm(title, detail, "Apply Changes")
    } else {
        save.review(title, detail, "Apply Changes")
    }
}

fn retention(ui: &Ui, selected: Retention, edit: &impl Fn(Choices) -> Action, local: bool) -> Div {
    let items = Retention::ALL
        .into_iter()
        .map(|value| {
            let mut action = edit(Choices {
                archived_chat_retention: Some(value),
                ..Choices::default()
            });
            if !local && value < selected {
                action = action.confirm(
                    "Delete archived chats sooner?",
                    format!(
                        "{} on all your machines. Older chats and attachments can’t be recovered.",
                        value.label()
                    ),
                    "Change Retention",
                );
            }
            (value.label().into(), value == selected, action)
        })
        .collect();
    let note = if local {
        "This choice won’t delete anything until you review and apply it on a connected machine."
    } else {
        "Archived chats and their attachments are deleted on all your machines after this long. So are images left in a draft."
    };
    let title = "Delete archived chats";
    let picker = ui.form_menu(
        "retention",
        selected.label(),
        format!("{title}, {}", selected.label()),
        items,
    );
    let control = row().flex_none().h(px(18.)).child(picker);
    let retention = ui.line(title, "").child(control);
    layout::section(ui, "Archived Chats", vec![retention], note)
}

fn privacy(ui: &Ui, current: Choices, edit: &impl Fn(Choices) -> Action, local: bool) -> Div {
    let analytics = current.share_analytics.unwrap_or(true);
    let reports = current.share_crash_reports.unwrap_or(true);
    let choices = [
        (
            "shareAnalytics",
            "Share usage analytics",
            analytics,
            Choices {
                share_analytics: Some(!analytics),
                ..Choices::default()
            },
        ),
        (
            "shareCrashReports",
            "Send crash and error reports",
            reports,
            Choices {
                share_crash_reports: Some(!reports),
                ..Choices::default()
            },
        ),
    ];
    let rows = choices
        .into_iter()
        .map(|(key, title, on, change)| {
            ui.line(title, "")
                .child(ui.toggle(key, title, on, edit(change)))
        })
        .collect();
    let note = if local {
        "These switches show your local choices. Privacy settings on your machines won’t change until you review and apply them."
    } else {
        "Anonymous, and applies to every computer on your account. Prompts, responses, code, file paths, browser content, and terminal commands are never included."
    };
    layout::section(ui, "Privacy", rows, note)
}
