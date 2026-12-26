use super::{Action, Choices, Div, Live, SettingsPane, Ui, choices::Retention, permissions};
use gpui::ParentElement;

pub(super) fn sections(mut view: Div, ui: &Ui, live: Option<&Live>) -> Div {
    if live.is_none() && ui.pane.loading.is_some() {
        return view
            .child(ui.empty("Loading privacy and chat retention…"))
            .child(permissions(ui));
    }
    let local = ui.pane.preferences.offline_choices;
    let current = local.visible(live.map(|source| source.choices));
    let pending = local.pending;
    let mut rows = Vec::new();
    match live {
        Some(source) if !pending.empty() => {
            let machine = ui
                .pane
                .machine
                .as_ref()
                .map(|m| m.name.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or("this machine");
            let review = review(source, pending, machine);
            rows.push(
                ui.line(
                    "Review offline changes",
                    format!("Review your saved choices before syncing through {machine}."),
                )
                .child(ui.button("review-offline", "Review…", review)),
            );
        }
        None if ui.pane.client().is_some() => {
            rows.push(
                ui.line(
                    "Couldn’t load shared settings",
                    "Changes made here are saved locally for review.",
                )
                .child(ui.button(
                    "retry-sync",
                    "Retry",
                    Action::new(SettingsPane::refresh),
                )),
            );
        }
        None => {
            let detail = if local.last_seen.is_some() {
                "Showing the last known settings with your local changes. Connect to review and sync."
            } else {
                "Showing defaults with your local changes. Connect to review and sync."
            };
            rows.push(ui.connect(detail));
        }
        Some(_) => {}
    }
    if !rows.is_empty() {
        view = view.child(ui.section("Privacy and Chat Retention", rows));
    }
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
    let view = view
        .child(retention(
            ui,
            current.archived_chat_retention.unwrap_or_default(),
            &edit,
            local,
        ))
        .child(permissions(ui))
        .child(privacy(ui, current, &edit, local));
    if pending.empty() {
        view
    } else {
        view.child(ui.actions().child(ui.button(
            "discard-offline",
            "Discard Offline Changes…",
            discard(pending),
        )))
    }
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
    ui.section(
        "Archived Chats",
        vec![ui.line("Delete archived chats", "").child(ui.menu(
            "retention",
            selected.label(),
            items,
        ))],
    )
    .child(ui.note(note))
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
    ui.section("Privacy", rows).child(ui.note(note))
}
