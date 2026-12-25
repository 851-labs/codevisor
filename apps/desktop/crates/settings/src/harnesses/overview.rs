use super::*;
use desktop_ui::choices::Item;

impl Harness {
    fn can_add(&self) -> bool {
        !self.installed() && valid_id(&self.id) && !self.name.trim().is_empty()
    }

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

impl chooser::Source for Harnesses {
    fn items(&self) -> Vec<(String, Item)> {
        self.all
            .iter()
            .filter(|h| h.can_add())
            .map(|h| {
                let item = Item::new(&h.name, "")
                    .terms(&h.id)
                    .icon(desktop_icons::harness(&h.id, 15.));
                (h.id.clone(), item)
            })
            .collect()
    }

    fn select(&self, page: &Page, id: &str) -> Option<Action> {
        let mut matches = self.all.iter().filter(|h| h.id == id);
        (matches!(page, Page::Tab(SettingsTab::Harnesses))
            && matches.next()?.can_add()
            && matches.next().is_none())
        .then(|| Action::go(Page::Harness(id.to_owned())))
    }
}

impl Screen for Harnesses {
    fn choices(&self) -> Option<&dyn chooser::Source> {
        Some(self)
    }
    fn in_progress(&self) -> bool {
        self.all.iter().any(Harness::busy)
    }
    fn body(&self, ui: &Ui) -> Div {
        let scan = Call::Post("/v1/harnesses/rescan".into(), json!({})).save();
        let refresh = Call::Post("/v1/harnesses/auth/refresh?mode=settle".into(), json!({})).save();
        let available = self.all.iter().any(Harness::can_add);
        let show_available = !ui.query.is_empty() || !self.all.iter().any(Harness::installed);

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
                    .child(chooser::add_harness(ui, available)),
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

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(state: &str, installed: Option<bool>) -> Harness {
        serde_json::from_value(json!({
            "id":"muse-code","name":"Muse","enabled":true,"symbolName":"sparkles",
            "settings":{"global":{"installed":installed}},
            "readiness":{"state":state}
        }))
        .unwrap()
    }

    #[test]
    fn add_harness_respects_the_installation_preference_before_local_availability() {
        for (state, installed, visible) in [
            ("ready", None, false),
            ("unavailable", None, true),
            ("ready", Some(false), true),
            ("unavailable", Some(true), false),
        ] {
            assert_eq!(fixture(state, installed).can_add(), visible);
        }
    }

    #[test]
    fn a_blank_label_or_invalid_id_cannot_open_an_installation() {
        let mut harness = fixture("unavailable", None);
        harness.id = "..".into();
        assert!(!harness.can_add());
        harness.id = "valid".into();
        harness.name = "  ".into();
        assert!(!harness.can_add());
    }
}
