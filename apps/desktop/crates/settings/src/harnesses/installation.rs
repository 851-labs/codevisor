use super::*;

#[cfg(test)]
mod tests;

impl SettingsPane {
    pub(crate) fn load_harness(&mut self, client: Client, id: String, cx: &mut Context<Self>) {
        self.loading = Some(desktop_ui::run(
            cx,
            async move { Detail::load(&client, &id).await },
            |pane, result, cx| {
                pane.loading = None;
                match result {
                    Ok(mut detail) => {
                        let h = &detail.harness;
                        if !h.busy()
                            && let Some(client) = pane.client()
                        {
                            detail.bundled = pane.update_routes.bundled_app(client, &h.id, cx);
                        }
                        pane.display(Box::new(detail), cx);
                    }
                    Err(error) => pane.error = Some(action::failure(&error, "load these settings")),
                }
            },
        ));
    }
}

fn present(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|v| !v.is_empty())
}

impl Harness {
    fn origin(&self) -> Option<&'static str> {
        let source = present(self.update_info.as_ref()?.install_origin.as_deref())?;
        Some(match source {
            "brew" => "Homebrew",
            "npm" => "npm",
            "curl" => "Installer script",
            "uv" => "uv",
            "standalone" => "Standalone binary",
            "appBundle" => "Desktop app",
            _ => "Unknown",
        })
    }

    fn binary_version(&self) -> Option<&str> {
        present(self.readiness.version.as_deref()).or_else(|| {
            present(
                self.update_info
                    .as_ref()?
                    .version
                    .installed_version
                    .as_deref(),
            )
        })
    }

    fn checked(&self) -> Option<String> {
        updates::checked_time(self.update_info.as_ref()?.checked_at.as_deref()?)
    }

    fn checked_current(&self) -> bool {
        let Some(info) = &self.update_info else {
            return false;
        };
        let Some(installed) = present(info.version.installed_version.as_deref()) else {
            return false;
        };
        !info.version.update_available
            && present(info.version.latest_version.as_deref()).is_some()
            && (self.binary_version() == Some(installed)
                || info.install_origin.as_deref() == Some("appBundle"))
    }
}

impl Detail {
    pub(super) fn installation(&self, rows: &mut Vec<Div>, ui: &Ui) {
        let h = &self.harness;
        if let Some(version) = h
            .binary_version()
            .or_else(|| h.ready().then_some("Unknown"))
        {
            let status = if h.checked_current() {
                match h.checked() {
                    Some(checked) => format!("Up to date · {checked}"),
                    None => "Up to date".into(),
                }
            } else {
                String::new()
            };
            rows.push(ui.line("Version", status).child(version.to_owned()));
        }
        if let Some(source) = h.origin() {
            rows.push(ui.line("Installed via", "").child(source));
        }
        if let Some(path) = present(h.readiness.path.as_deref()) {
            rows.push(
                ui.line("Executable", path.to_owned()).child(
                    ui.button(
                        "copy-executable",
                        "Copy Path",
                        Action::copy(path.into(), "Copied the executable path."),
                    )
                    .accessibility_label("Copy executable path")
                    .ghost(),
                ),
            );
        }
        if let Some(update) = h.update_info.as_ref().map(|i| &i.version)
            && update.update_available
        {
            let latest = present(update.latest_version.as_deref()).unwrap_or("latest");
            let review = ui
                .pane
                .client()
                .is_some_and(|client| ui.pane.update_routes.can_review_harness(client));
            let (title, accessible, action) = if review {
                (
                    "Update…",
                    format!("Update {}", h.name),
                    updates::install(&h.id, &h.name),
                )
            } else {
                (
                    "How to Update…",
                    format!("How to update {}", h.name),
                    Action::new(|pane, cx| pane.show(SettingsTab::Updates, cx)),
                )
            };
            let guidance = (!review)
                .then(|| "Updates require a local or verified Cloud connection.".to_string());
            let detail = [h.checked(), guidance, update.notes.clone()]
                .into_iter()
                .flatten()
                .collect::<Vec<_>>()
                .join("\n");
            rows.push(
                ui.line(format!("Update to {latest}"), detail).child(
                    ui.button("update", title, action)
                        .accessibility_label(accessible)
                        .disabled(ui.busy() || h.busy()),
                ),
            );
        }
        if let Some(Ok(Some(app))) = self.bundled.as_ref().and_then(|lookup| lookup.get())
            && let Some(row) = app.row(h.readiness.path.as_deref(), ui)
        {
            rows.push(row);
        }
    }
}
