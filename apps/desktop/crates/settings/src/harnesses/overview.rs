use super::*;

impl Harness {
    fn row(&self, ui: &Ui, fleet: &Fleet) -> Div {
        let go = Action::go(Page::Harness(self.id.clone()));
        let show_machines = self.installed() && self.on() && fleet.machines.len() > 1;
        let accounts = self
            .current_accounts(ui)
            .filter(|_| self.installed() && (!show_machines || self.shared_accounts()));
        let details = accounts.is_some();
        let (label, action) = match accounts {
            Some(entry) => entry,
            None if !self.installed() => ("Add…", go.clone()),
            None => ("Details…", go.clone()),
        };
        let mut line = ui
            .line(self.name.clone(), self.status())
            .when(details, |r| {
                r.child(
                    ui.button(format!("details-{}", self.id), "Details…", go)
                        .accessibility_label(format!("{} details and machines", self.name))
                        .ghost(),
                )
            })
            .child(
                ui.button(self.id.clone(), label, action)
                    .accessibility_label(format!("{} {label}", self.name)),
            )
            .when(self.installed(), |r| r.child(self.toggle(ui)));
        if show_machines {
            return column().gap(px(6.)).child(line).children(
                fleet
                    .machines
                    .iter()
                    .map(|machine| self.machine_row(ui, fleet, machine, true).pl(px(12.))),
            );
        }
        if self.installed()
            && self.on()
            && let [machine] = fleet.machines.as_slice()
        {
            line = self.explain(ui, fleet, machine, line);
        }
        line
    }
}

impl Screen for Harnesses {
    fn in_progress(&self) -> bool {
        self.all.iter().any(Harness::busy)
    }
    fn body(&self, ui: &Ui) -> Div {
        let scan = Call::Post("/v1/harnesses/rescan".into(), json!({})).save();
        let refresh = Call::Post("/v1/harnesses/auth/refresh?mode=settle".into(), json!({})).save();
        let available: Vec<_> = self
            .all
            .iter()
            .filter(|h| !h.installed())
            .map(|h| {
                (
                    h.name.clone(),
                    false,
                    Action::go(Page::Harness(h.id.clone())),
                )
            })
            .collect();
        let show_available = !ui.query.is_empty() || available.len() == self.all.len();
        let mut view = ui
            .stack()
            .when_some(
                self.question
                    .as_ref()
                    .and_then(|question| question.section(ui)),
                |view, section| view.child(section),
            )
            .child(
                ui.actions()
                    .child(ui.button("scan", "Rescan", scan))
                    .child(ui.button("refresh-auth", "Refresh Accounts", refresh))
                    .child(ui.menu("add-harness", "Add Harness", available)),
            )
            .child(ui.search());
        let mut any = false;
        for (title, installed) in [("Harnesses", true), ("Add Harness", false)] {
            if !installed && !show_available {
                continue;
            }
            let rows: Vec<_> = self
                .all
                .iter()
                .filter(|h| h.installed() == installed && ui.matches(&h.name))
                .map(|h| h.row(ui, &self.fleet))
                .collect();
            if !rows.is_empty() {
                view = view.child(ui.section(title, rows));
                any = true;
            }
        }
        view.when(!any, |col| col.child(ui.empty("No matching harnesses")))
    }
}
