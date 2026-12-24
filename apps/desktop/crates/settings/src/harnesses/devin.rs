use super::*;
use credentials::{Change, Document, Revision, Source};
use gpui_kit_assets::IconName;

pub(super) struct Credentials {
    revision: Revision,
    configured: bool,
}

impl Credentials {
    pub async fn load(host: &Host) -> Result<Self> {
        let document = Document::load(host).await?;
        Ok(Self {
            revision: document.revision(Source::Devin),
            configured: document
                .content(&Source::Devin)?
                .is_some_and(|s| !s.trim().is_empty()),
        })
    }

    pub fn body(&self, ui: &Ui, host: &Host) -> Div {
        let mut line = if self.configured {
            let remove = Document::edit(host, vec![self.revision.clone()], |_| {
                Ok(vec![Change::remove(Source::Devin)])
            }).confirm(
                "Remove shared Devin credentials?",
                format!("This can remove the synced credentials.toml on {} and other machines that use this sign-in.", host.name),
                "Remove Credential",
            );
            ui.line("Devin", "Credential file").child(ui.button(
                "devin-remove",
                "Remove Credential…",
                remove,
            ))
        } else {
            ui.line("Not signed in", "Import your Devin credentials to sign in.")
        };
        let paste = ui.button("devin-paste", "Paste credentials.toml…", self.paste(host));
        line = line.child(paste);
        let item = row()
            .gap(px(10.))
            .child(icon(IconName::KeyRound, 16.).text_color(ui.cx.theme().muted_foreground))
            .child(line.flex_1().min_w_0());
        ui.stack().child(ui.section("Devin", vec![item]))
            .child(ui.note("Copy the contents of Devin’s credentials.toml, then paste here to review the import. Codevisor won’t display the key."))
    }

    fn paste(&self, host: &Host) -> Action {
        let revision = self.revision.clone();
        let configured = self.configured;
        let host = host.clone();
        Action::new(move |pane, cx| {
            if !host.connected() || pane.loading.is_some() {
                return;
            }
            let read = cx.read_from_clipboard_async();
            let revision = revision.clone();
            let host = host.clone();
            let page = pane.history.current.clone();
            pane.loading = Some(cx.spawn(async move |weak, cx| {
                let content = read.await.ok().flatten().and_then(|item| item.text());
                let _ = weak.update(cx, move |pane, cx| {
                    pane.loading = None;
                    if pane.history.current != page || !host.connected() {
                        return;
                    }
                    let Some(content) = content.filter(|value| supported(value)) else {
                        pane.error = Some("Paste the contents of Devin’s credentials.toml with a windsurf_api_key and the standard Devin server.".into());
                        cx.notify();
                        return;
                    };
                    let import = Document::edit(&host, vec![revision], move |_| {
                        Ok(vec![Change::put(Source::Devin, content.clone())])
                    });
                    let detail = format!(
                        "This sends the pasted credentials to {} for credential sync. They can replace the Devin sign-in on machines that sync these credentials.",
                        host.name
                    );
                    let review = if configured {
                        import.confirm("Replace shared Devin credentials?", detail, "Replace")
                    } else {
                        import.review("Import Devin credentials?", detail, "Import")
                    };
                    review.invoke(pane, cx);
                });
            }));
        })
    }
}

fn supported(content: &str) -> bool {
    let mut key = false;
    let mut endpoint = false;
    for line in content.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let Some((name, value)) = line.split_once('=') else {
            return false;
        };
        let Some(value) = quoted(value.trim()) else {
            return false;
        };
        match name.trim() {
            "windsurf_api_key"
                if !key && !value.is_empty() && !value.contains(char::is_whitespace) =>
            {
                key = true
            }
            "api_server_url"
                if !endpoint
                    && matches!(value, "https://api.devin.ai" | "https://api.devin.ai/") =>
            {
                endpoint = true
            }
            _ => return false,
        }
    }
    key
}

fn quoted(value: &str) -> Option<&str> {
    let text = value
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .or_else(|| value.strip_prefix('\'')?.strip_suffix('\''))?;
    (!text.contains(['"', '\'', '\\']) && !text.contains(char::is_control)).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn devin_accepts_the_server_file_format_but_refuses_other_clipboard_content_or_origins() {
        let key = "windsurf_api_key = \"fixture\"";
        assert!(supported(key));
        assert!(supported(&format!(
            "{key}\r\napi_server_url = 'https://api.devin.ai'\r\n"
        )));
        for input in [
            "",
            "credentials.toml",
            "windsurf_api_key = \"\"",
            "windsurf_api_key = 'unterminated",
            "api_server_url = 'https://api.devin.ai'",
            "other = 'fixture'",
        ] {
            assert!(!supported(input));
        }
        for suffix in [
            "api_server_url = 'https://api.devin.ai.example.test'",
            "api_server_url = 'http://api.devin.ai'",
            "api_server_url = 'https://api.devin.ai@other.example.test'",
            "password = 'fixture'",
            key,
        ] {
            assert!(!supported(&format!("{key}\n{suffix}")));
        }
    }
}
