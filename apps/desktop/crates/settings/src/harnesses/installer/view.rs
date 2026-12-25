use super::*;

impl Detail {
    pub(in crate::harnesses) fn installer(&self, ui: &Ui) -> Option<Div> {
        let harness = &self.harness;
        let methods = harness.methods();
        let preference = ui.pane.preferences.harness_install_methods.get(&harness.id);
        let choice = Harness::selection(
            &methods,
            ui.pane.install_method.as_deref(),
            preference.map(String::as_str),
        );
        let mut rows = Vec::new();
        if let Some(method) = choice {
            let item = |option: &&Install| {
                let id = option.id.clone();
                let page = Page::Harness(harness.id.clone());
                let choose = Action::new(move |pane, _| {
                    if pane.history.current == page && !pane.busy() {
                        pane.install_method = Some(id.clone());
                        pane.message = None;
                        pane.error = None;
                    }
                });
                (option.label.clone(), method.id == option.id, choose)
            };
            let detail = if method.recommended {
                "Recommended"
            } else {
                ""
            };
            let row = ui.line("Install using", detail);
            rows.push(if methods.len() > 1 && !harness.busy() {
                row.child(ui.named_menu(
                    "install-method",
                    method.label.clone(),
                    "Install using",
                    methods.iter().map(item).collect(),
                ))
            } else {
                row.child(method.label.clone())
            });
            rows.push(command_row(ui, &method.command));
            if let Some(target) = Target::for_detail(self, ui.pane) {
                let row = ui.line("Install on", target.name.clone());
                let label = if harness.lifecycle.as_ref().is_some_and(|l| {
                    l.phase == "failed" && l.failed_phase.as_deref() == Some("installing")
                }) {
                    "Try Again…"
                } else {
                    "Install…"
                };
                let name = format!(
                    "Install {} using {} on {}",
                    harness.name, method.label, target.name
                );
                let action = Review::new(harness, method).action(target);
                rows.push(
                    row.child(
                        ui.button("install", label, action)
                            .primary()
                            .accessibility_label(name)
                            .disabled(harness.busy()),
                    ),
                );
            } else {
                rows.push(ui.note("Reconnect to the machine to review this installation."));
            }
        } else if let Some(hint) = harness.install_hint.as_deref().filter(|s| displayable(s)) {
            rows.push(command_row(ui, hint));
        } else if !harness.install_methods.is_empty() {
            rows.push(ui.note("No installer is available on the connected machine."));
        }
        if let Some(detail) = &harness.readiness.detail
            && !detail.trim().is_empty()
            && Some(detail) != harness.install_hint.as_ref()
        {
            rows.push(ui.note(detail.clone()));
        }
        (!rows.is_empty()).then(|| ui.section("Installation", rows))
    }
}

fn command_row(ui: &Ui, command: &str) -> Div {
    let copy = Action::copy(command.to_owned(), "Copied the install command.");
    row()
        .gap(px(10.))
        .child(
            div()
                .min_w_0()
                .flex_1()
                .font_family(ui.cx.theme().mono_font_family.clone())
                .text_size(px(12.))
                .line_height(px(17.))
                .child(command.to_owned()),
        )
        .child(
            ui.button("copy-install", "Copy", copy)
                .accessibility_label("Copy install command")
                .ghost(),
        )
}
