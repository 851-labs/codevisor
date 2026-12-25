use super::*;
use desktop_core::ConnectionId;
use std::collections::HashSet;

#[cfg(test)]
mod tests;
mod view;

fn displayable(text: &str) -> bool {
    valid_id(text)
        && !text.contains(['\u{061c}', '\u{200e}', '\u{200f}'])
        && !text
            .chars()
            .any(|ch| matches!(ch, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

impl Harness {
    fn methods(&self) -> Vec<&Install> {
        let mut seen = HashSet::new();
        let mut duplicates = HashSet::new();
        for method in &self.install_methods {
            if !seen.insert(&method.id) {
                duplicates.insert(&method.id);
            }
        }
        self.install_methods
            .iter()
            .filter(|method| {
                method.available
                    && !duplicates.contains(&method.id)
                    && displayable(&method.id)
                    && displayable(&method.label)
                    && displayable(&method.command)
            })
            .collect()
    }

    fn selection<'a>(
        methods: &[&'a Install],
        selected: Option<&str>,
        saved: Option<&str>,
    ) -> Option<&'a Install> {
        let find = |id: &str| methods.iter().copied().find(|m| m.id == id);
        selected
            .and_then(find)
            .or_else(|| saved.and_then(find))
            .or_else(|| methods.iter().copied().find(|m| m.recommended))
            .or_else(|| methods.first().copied())
    }

    pub(super) fn installing(&self, method_id: Option<&str>) -> String {
        match method_id {
            Some("brew") => "Installing via Homebrew…".into(),
            Some("npm") => "Installing via npm…".into(),
            _ => "Installing…".into(),
        }
    }
}

#[derive(Clone)]
struct Target {
    connection: ConnectionId,
    id: String,
    name: String,
    host: Option<Host>,
}

impl Target {
    fn for_detail(detail: &Detail, pane: &SettingsPane) -> Option<Self> {
        let client = pane.client()?;
        let id = client.verified_server_id()?;
        let machine = detail
            .fleet
            .machines
            .iter()
            .find(|m| m.is_current && m.id == id);
        let target = Self {
            connection: client.connection_id(),
            id: id.to_owned(),
            name: machine
                .map(|m| m.name.as_str())
                .filter(|name| displayable(name))
                .unwrap_or(id)
                .to_owned(),
            host: pane.current_host(),
        };
        target.matches(client).then_some(target)
    }

    fn matches(&self, client: &Client) -> bool {
        self.connection == client.connection_id()
            && Some(self.id.as_str()) == client.verified_server_id()
            && !client.is_runner()
            && match &self.host {
                Some(host) => {
                    host.id == self.id && host.current() && host.belongs_to(self.connection)
                }
                None => !client.is_relayed(),
            }
    }
}

#[derive(Clone)]
struct Review {
    id: String,
    name: String,
    method: Install,
}

#[derive(Deserialize)]
struct Receipt {
    accepted: bool,
}

impl Review {
    fn new(harness: &Harness, method: &Install) -> Self {
        Self {
            id: harness.id.clone(),
            name: harness.name.clone(),
            method: method.clone(),
        }
    }

    fn request(&self, current: &Harness) -> Option<Call> {
        (current.id == self.id
            && current.name == self.name
            && !current.ready()
            && !current.busy()
            && current
                .methods()
                .into_iter()
                .any(|method| method == &self.method))
        .then(|| {
            Call::Post(
                format!("{}/install", current.path()),
                json!({"methodId":self.method.id}),
            )
        })
    }

    async fn submit(&self, client: &Client, target: &Target) -> Result<Option<Receipt>> {
        if !target.matches(client) {
            return Ok(None);
        }
        let current = Harness::find(client, &self.id).await?;
        let Some(request) = self.request(&current) else {
            return Ok(None);
        };
        client.verify_connection().await?;
        if !target.matches(client) {
            return Ok(None);
        }
        Ok(Some(request.send(client).await?))
    }

    fn action(self, target: Target) -> Action {
        let title = format!("Install {}?", self.name);
        let message = format!(
            "This runs {} on {} and enables {} on machines using global settings.\n\n{}",
            self.method.label, target.name, self.name, self.method.command
        );
        Action::with_client(move |pane, client, cx| {
            if pane.history.current != Page::Harness(self.id.clone()) || !target.matches(&client) {
                pane.error = Some(
                    "The connection changed. Refresh and review the installation again.".into(),
                );
                return;
            }
            let review = self.clone();
            let destination = target.clone();
            pane.run(
                cx,
                async move {
                    let receipt = review.submit(&client, &destination).await?;
                    Ok((review, receipt))
                },
                |pane, (review, receipt), cx| match review.remember(receipt, &mut pane.preferences)
                {
                    Ok(()) => pane.saved(cx),
                    Err(message) => pane.error = Some(message.into()),
                },
            );
        })
        .review(title, message, "Install")
    }

    fn remember(
        self,
        receipt: Option<Receipt>,
        preferences: &mut SettingsPreferences,
    ) -> Result<(), &'static str> {
        let Some(receipt) = receipt else {
            return Err(
                "The machine or installer changed. Refresh and review the installation again.",
            );
        };
        if !receipt.accepted {
            return Err("The machine didn’t start the installation. Refresh and try again.");
        }
        preferences
            .harness_install_methods
            .insert(self.id, self.method.id);
        Ok(())
    }
}
