use super::*;
use actions::Job;
use gpui::{Anchor, FontWeight, SharedString};
use gpui_component::{
    button::Button, clipboard::Clipboard, popover::Popover, progress::Progress, spinner::Spinner,
};
use gpui_kit_assets::IconName as Glyph;
use status::{Phase, Subject};

impl AccessIssue {
    pub(super) fn guidance(self, signed_in: bool) -> (&'static str, &'static str) {
        match self {
            Self::Direct => (
                "Codevisor can’t verify this machine over a direct network connection",
                if signed_in {
                    "Use your local server, or open Account and choose Connect under Machines. Then open Settings → Updates on the connected machine."
                } else {
                    "Use your local server, or sign in to Codevisor Cloud and choose Connect under Machines in Account. Then open Settings → Updates on the connected machine."
                },
            ),
            Self::Disconnected => (
                "This machine isn’t connected for updates",
                "Reconnect through your account. If the machine’s key changed, choose Review Changed Key… in Machines to verify it first.",
            ),
            Self::Unverified => (
                "Couldn’t verify this machine",
                "Check the connection in Machines, then try again. Updates are paused until Codevisor can verify the machine’s identity.",
            ),
        }
    }
}

impl Screen for AccessIssue {
    fn update_count(&self) -> Option<usize> {
        Some(0)
    }

    fn body(&self, ui: &Ui) -> Div {
        let signed_in = ui.pane.cloud.is_some();
        let (title, reason) = self.guidance(signed_in);
        let account = if signed_in {
            "Account…"
        } else {
            "Sign In…"
        };
        let account_first = !signed_in || *self == Self::Direct;
        let buttons = ui
            .actions()
            .when(*self == Self::Unverified, |row| {
                row.child(ui.button(
                    "retry-updates",
                    "Try Again",
                    Action::new(SettingsPane::refresh),
                ))
            })
            .child(
                ui.button(
                    "updates-account",
                    account,
                    Action::event(SettingsEvent::Account),
                )
                .when(account_first, |button| button.primary()),
            )
            .child(
                ui.button(
                    "updates-machines",
                    "Machines…",
                    Action::go(Page::Tab(SettingsTab::Machines)),
                )
                .when(!account_first, |button| button.primary()),
            );
        let explanation = row()
            .gap(px(12.))
            .child(icon(Glyph::TriangleAlert, 18.).text_color(ui.cx.theme().warning))
            .child(ui.line(title, reason).flex_1().min_w_0());
        ui.stack().child(ui.section("", vec![explanation, buttons]))
    }
}

impl Updates {
    pub(super) fn view(&self, ui: &Ui) -> Div {
        if self.all().next().is_none() && self.notices.is_empty() {
            let empty = ui
                .line(
                    "No running sandboxes",
                    "Only running sandboxes can receive updates.",
                )
                .child(ui.button(
                    "updates-sandboxes",
                    "Sandboxes…",
                    Action::go(Page::Tab(SettingsTab::Sandboxes)),
                ));
            return ui.stack().child(ui.section("", vec![empty]));
        }
        let active = self.in_progress();
        let mut body = ui.stack().child(self.summary_section(ui, active));
        for machine in &self.machines {
            body = body.child(machine.section(active, ui));
        }
        if !self.sandboxes.is_empty() {
            let rows = self
                .sandboxes
                .iter()
                .map(|group| group.row(active, ui))
                .collect();
            body = body.child(ui.section("Sandboxes", rows));
        }
        body
    }

    fn summary_section(&self, ui: &Ui, active: bool) -> Div {
        let title = label(self.count(), active).unwrap_or_else(|| {
            if self.incomplete() {
                "No updates found"
            } else {
                "Everything is up to date"
            }
            .into()
        });
        let checked = self
            .all()
            .filter_map(|m| m.state.checked_at.as_deref())
            .max();
        let detail = checked.and_then(checked_time).unwrap_or_else(|| {
            if self.incomplete() {
                "Couldn’t check all versions"
            } else {
                "Checked connected machines"
            }
            .into()
        });
        let jobs = self.all().filter_map(Job::all).collect::<Vec<_>>();
        let summary = ui
            .line(title, detail)
            .child(
                ui.button("check-updates", "Check Again", actions::check())
                    .loading(ui.pane.loading.is_some() && !active)
                    .disabled(ui.busy() || active),
            )
            .when(!jobs.is_empty(), |row| {
                row.child(
                    ui.button("update-all", "Update All", actions::batch(jobs, None))
                        .primary()
                        .disabled(ui.busy() || active),
                )
            });
        let review = self
            .machines
            .iter()
            .flat_map(|m| &m.state.harnesses)
            .any(|item| item.available() && item.version.notes.is_some());
        let note =
            "Updates with release notes need individual review and are skipped by Update All.";
        column()
            .gap(px(6.))
            .child(ui.section("", vec![summary]))
            .when(review, |col| col.child(ui.note(note)))
            .children(self.notices.iter().map(|notice| warning(notice, ui)))
    }
}

pub(crate) fn checked_time(checked: &str) -> Option<String> {
    let (date, time) = checked.strip_suffix('Z')?.split_once('T')?;
    let clock = time.get(..5)?;
    Some(format!("Last checked {date} at {clock} UTC"))
}

fn warning(message: &str, ui: &Ui) -> Div {
    row()
        .gap(px(8.))
        .child(icon(Glyph::TriangleAlert, 14.).text_color(ui.cx.theme().warning))
        .child(ui.note(message.to_owned()).flex_1().min_w_0())
}

impl Machine {
    fn section(&self, active: bool, ui: &Ui) -> Div {
        let mut rows = vec![];
        let mut pause = self.state.pause.as_ref();
        let machine = &self.host.peer.id;
        for item in self.state.components().filter(|item| item.visible()) {
            let (id, glyph) = match &item.subject {
                Subject::Server(_) => (format!("update/{machine}/server"), Glyph::Server),
                Subject::Harness(id) => (format!("update/{machine}/harness/{id}"), Glyph::Brain),
            };
            let entry = Entry {
                id,
                glyph,
                title: &item.title,
                machine: &self.host.name,
                detail: item.phase.detail(item.version.detail()),
                phase: &item.phase,
            };
            let update = item.available().then(|| actions::single(&self.host, item));
            let mut line = entry.row(ui, update, active || !self.state.can_install());
            if let Subject::Harness(id) = &item.subject
                && item.phase.active()
                && pause.is_some_and(|p| p.includes(id))
                && let Some(pausing) = pause.take()
            {
                line = line.child(self.cancel(pausing, ui));
            }
            rows.push(line);
        }

        if self.state.in_progress()
            && (pause.is_some() || !self.state.components().any(|c| c.phase.active()))
        {
            let (status, _) = self.state.activity();
            rows.push(
                ui.line("Update in progress", status)
                    .child(Spinner::new().small())
                    .when_some(pause, |line, value| line.child(self.cancel(value, ui))),
            );
        }
        rows.extend(
            self.state
                .notices
                .iter()
                .map(|message| warning(message, ui)),
        );
        if rows.is_empty() {
            rows.push(
                row()
                    .gap(px(8.))
                    .child(icon(Glyph::CircleCheck, 16.).text_color(ui.cx.theme().muted_foreground))
                    .child(ui.note("Everything is up to date.")),
            );
        }
        ui.section(self.host.name.clone(), rows)
    }

    fn cancel(&self, pause: &status::Pause, ui: &Ui) -> desktop_ui::ActionButton {
        ui.button(
            format!("cancel-update/{}", self.host.peer.id),
            "Cancel",
            actions::cancel(&self.host, pause),
        )
        .accessibility_label(format!("Cancel updates on {}", self.host.name))
    }
}

impl Group {
    fn row(&self, active: bool, ui: &Ui) -> Div {
        let (phase, detail) = self.status();
        let jobs: Vec<_> = self.machines.iter().filter_map(Job::all).collect();
        let update = (!jobs.is_empty()).then(|| actions::batch(jobs, Some(&self.title)));
        let mut entry = Entry {
            id: self.id.clone(),
            glyph: Glyph::Package,
            title: &self.title,
            machine: "Sandboxes",
            detail,
            phase: &phase,
        }
        .row(ui, update, active);
        if phase == Phase::Idle && !self.available() && !self.unchecked() {
            entry = entry
                .child(icon(Glyph::CircleCheck, 16.).text_color(ui.cx.theme().muted_foreground));
        }
        column()
            .gap(px(5.))
            .child(entry)
            .children(self.machines.iter().flat_map(|machine| {
                machine
                    .state
                    .notices
                    .iter()
                    .map(move |message| warning(&format!("{} · {message}", machine.host.name), ui))
            }))
    }
}

struct Entry<'a> {
    id: String,
    glyph: Glyph,
    title: &'a str,
    machine: &'a str,
    detail: String,
    phase: &'a Phase,
}

impl Entry<'_> {
    fn row(self, ui: &Ui, action: Option<Action>, disabled: bool) -> Div {
        let failed = self.phase.failure().is_some();
        let mut line = row()
            .gap(px(10.))
            .child(icon(self.glyph, 16.).text_color(ui.cx.theme().muted_foreground))
            .child(
                column()
                    .min_w_0()
                    .flex_1()
                    .gap(px(2.))
                    .child(div().truncate().child(self.title.to_owned()))
                    .child(
                        ui.note(self.detail.clone())
                            .when(failed, |detail| detail.text_color(ui.cx.theme().danger))
                            .when(*self.phase != Phase::Idle, |detail| detail.truncate()),
                    ),
            );
        match self.phase {
            Phase::Working(_, Some(percent)) => {
                let progress = Progress::new(format!("{}/progress", self.id))
                    .small()
                    .value(*percent)
                    .accessibility_label(format!("Updating {}", self.title));
                return line.child(div().w(px(96.)).child(progress));
            }
            Phase::Working(..) => return line.child(Spinner::new().small()),
            Phase::Failed(message) => {
                line = line.child(self.details(message, ui));
            }
            Phase::Idle => {}
        }
        if let Some(action) = action {
            let text = if failed { "Try Again" } else { "Update" };
            line = line.child(
                ui.button(self.id, text, action)
                    .accessibility_label(format!("{text} {} on {}", self.title, self.machine))
                    .disabled(ui.busy() || disabled),
            );
        }
        line
    }

    fn details(&self, message: &str, ui: &Ui) -> Popover {
        let message = SharedString::from(message.to_owned());
        let trigger = Button::new(format!("{}/details", self.id))
            .small()
            .compact()
            .label("Details…")
            .accessibility_label(format!("{} update details on {}", self.title, self.machine));
        let heading = row()
            .gap(px(8.))
            .child(
                div()
                    .flex_1()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(format!("{} couldn’t update", self.title)),
            )
            .child(
                Clipboard::new(format!("{}/copy", self.id))
                    .small()
                    .label("Copy")
                    .accessibility_label("Copy update details")
                    .value(message.clone()),
            );
        let output = div()
            .id(format!("{}/output", self.id))
            .max_h(px(220.))
            .overflow_y_scroll()
            .font_family(ui.cx.theme().mono_font_family.clone())
            .text_size(px(12.))
            .child(message);
        Popover::new(format!("{}/failure", self.id))
            .anchor(Anchor::BottomRight)
            .trigger(trigger)
            .arrow(true)
            .p(px(12.))
            .w(px(380.))
            .child(
                column()
                    .gap(px(8.))
                    .child(heading)
                    .child(ui.note(self.machine.to_owned()))
                    .child(output),
            )
    }
}
