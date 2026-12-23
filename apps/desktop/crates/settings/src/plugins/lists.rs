use super::*;

struct List {
    items: Vec<Value>,
    automations: bool,
}

#[derive(Deserialize)]
struct Subscriptions {
    subscriptions: Vec<Value>,
}

pub(super) async fn subscriptions(client: &Client, id: &str) -> Result<Vec<Value>> {
    let all: Subscriptions = client.get("/v1/plugins/events/subscriptions").await?;
    Ok(all
        .subscriptions
        .into_iter()
        .filter(|item| item["plugin"] == id)
        .collect())
}

pub(crate) async fn list(client: &Client, id: &str, title: &str) -> Result<Box<dyn Screen>> {
    let automations = title == "Automations";
    let items = if automations {
        subscriptions(client, id).await?
    } else {
        let servers: Vec<Server> = client.get("/v1/mcps").await?;
        let Some(mut server) = servers.into_iter().find(|s| s.id == id) else {
            anyhow::bail!("Plugin unavailable")
        };
        if title == "Tools" && server.capabilities.is_null() {
            client.get(&format!("{}/tools", server.path())).await?
        } else {
            serde_json::from_value(server.capabilities[title.to_lowercase()].take())?
        }
    };
    Ok(Box::new(List { items, automations }))
}

impl Screen for List {
    fn body(&self, ui: &Ui) -> Div {
        let mut rows = vec![];
        for item in &self.items {
            let text = |key: &str| item[key].as_str();
            let name = text("title")
                .or_else(|| text("name"))
                .or_else(|| text("label"))
                .or_else(|| text("event"))
                .unwrap_or_default();
            let detail = text("description")
                .or_else(|| text("explained"))
                .unwrap_or_default();
            if !ui.matches(name) && !ui.matches(detail) {
                continue;
            }
            let mut row = ui.line(name.to_owned(), detail.to_owned());
            if self.automations
                && let Some(id) = text("id")
            {
                let remove =
                    Call::Delete(format!("/v1/plugins/events/subscriptions/{}", segment(id)))
                        .save()
                        .confirm(
                            format!("Remove “{name}”?"),
                            "This automation will stop delivering events to the chat.",
                            "Remove",
                        );
                row = row.child(ui.button(id.to_owned(), "Remove…", remove));
            }
            rows.push(row);
        }
        if rows.is_empty() {
            rows.push(ui.empty("No matching items"));
        }
        ui.stack().child(ui.search()).child(ui.section("", rows))
    }
}
