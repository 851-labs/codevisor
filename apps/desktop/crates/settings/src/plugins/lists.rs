mod automations;

use super::*;
use automations::Automations;
use std::cell::Cell;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ListKind {
    Tools,
    Skills,
    Events,
    Panes,
    Ingress,
    Automations,
}

impl ListKind {
    pub fn title(self) -> &'static str {
        match self {
            Self::Tools => "Tools",
            Self::Skills => "Skills",
            Self::Events => "Events",
            Self::Panes => "Panes",
            Self::Ingress => "Webhooks",
            Self::Automations => "Automations",
        }
    }
}

#[derive(Clone, Default, Deserialize, PartialEq)]
#[serde(default)]
pub(super) struct Capabilities {
    tools: Vec<Item>,
    skills: Vec<Item>,
    events: Vec<Item>,
    panes: Vec<Item>,
    ingress: Vec<Item>,
}

#[derive(Clone, Deserialize, PartialEq, serde::Serialize)]
pub(super) struct Counts {
    tools: usize,
    skills: usize,
    events: usize,
    panes: usize,
    ingress: usize,
}

#[derive(Clone, Default, Deserialize, PartialEq)]
#[serde(default)]
struct Item {
    name: String,
    title: Option<String>,
    description: Option<String>,
    effects: Option<String>,
    app: bool,
}

struct CapabilityRow<'a> {
    title: &'a str,
    badges: String,
    description: &'a str,
}

impl Capabilities {
    pub fn webhooks(&self) -> bool {
        !self.ingress.is_empty()
    }

    fn lists(&self) -> [(ListKind, &[Item]); 5] {
        [
            (ListKind::Tools, &self.tools),
            (ListKind::Skills, &self.skills),
            (ListKind::Events, &self.events),
            (ListKind::Panes, &self.panes),
            (ListKind::Ingress, &self.ingress),
        ]
    }

    pub fn counts(&self) -> impl Iterator<Item = (ListKind, usize)> + '_ {
        self.lists()
            .into_iter()
            .filter(|(_, items)| !items.is_empty())
            .map(|(kind, items)| (kind, items.len()))
    }

    pub fn totals(&self) -> Counts {
        Counts {
            tools: self.tools.len(),
            skills: self.skills.len(),
            events: self.events.len(),
            panes: self.panes.len(),
            ingress: self.ingress.len(),
        }
    }

    pub fn preview_fields(&self, mut form: Form) -> Form {
        for (kind, items) in self
            .lists()
            .into_iter()
            .filter(|(_, items)| !items.is_empty())
        {
            let label = format!("{} ({})", kind.title(), items.len());
            let mut field = Field::new(format!("preview-{}", kind.title()), label.clone()).button(
                format!("View {}…", kind.title()),
                preview_page(label, items.to_vec()),
            );
            if kind == ListKind::Tools && self.external_writes() {
                field = field.help("Can make changes in external services");
            }
            form = form.field(field);
        }
        form
    }

    pub fn is_empty(&self) -> bool {
        self.counts().next().is_none()
    }

    fn external_writes(&self) -> bool {
        self.tools
            .iter()
            .any(|item| item.effects.as_deref() == Some("external-write"))
    }

    pub fn preview(&self) -> String {
        let mut summary = self
            .counts()
            .map(|(kind, count)| format!("{} ({count})", kind.title()))
            .collect::<Vec<_>>();
        if self.external_writes() {
            summary.push("Can make changes in external services".into());
        }
        summary.join(" · ")
    }
}

fn preview_page(title: String, items: Vec<Item>) -> Action {
    Action::new(move |pane, cx| {
        let Some(form) = pane.form.take() else { return };
        let previous = Cell::new(Some((form, pane.scroll.clone(), pane.message.take())));
        let back = Action::new(move |pane, cx| {
            if let Some((form, scroll, message)) = previous.take() {
                pane.edit(form, cx);
                pane.scroll = scroll;
                pane.message = message;
            }
        });
        let mut page = Form::new(title.clone(), "Back to Setup", move |_| Ok(back.clone()));
        for (index, item) in items.iter().enumerate() {
            let row = item.presentation();
            let field = Field::new(format!("item-{index}"), row.title)
                .help(row.description)
                .info(row.badges);
            page = page.field(field);
        }
        pane.edit(page, cx);
    })
}

impl Server {
    pub fn list_rows(&self, ui: &Ui, automations: Option<usize>) -> Vec<Div> {
        let mut rows = Vec::new();
        let mut add = |kind: ListKind, count: Option<usize>, detail: &str| {
            let title = kind.title();
            let label = count.map_or_else(|| title.to_owned(), |n| format!("{title} ({n})"));
            rows.push(ui.link(
                title,
                label,
                detail.to_owned(),
                Action::go(Page::PluginList(self.id.clone(), kind)),
            ));
        };
        match automations {
            Some(0) => (),
            Some(count) => add(ListKind::Automations, Some(count), ""),
            None => add(
                ListKind::Automations,
                None,
                "Couldn’t load automations. Open to retry.",
            ),
        }
        if self.capabilities.is_empty() {
            add(
                ListKind::Tools,
                (self.tool_count > 0).then_some(self.tool_count),
                "",
            );
        } else {
            for (kind, count) in self.capabilities.counts() {
                add(kind, Some(count), "");
            }
        }
        rows
    }
}

#[derive(Deserialize)]
struct Subscriptions {
    subscriptions: Vec<Subscription>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Subscription {
    id: String,
    session_id: Option<String>,
    plugin: String,
    event: String,
    event_title: Option<String>,
    label: Option<String>,
    note: Option<String>,
    explained: String,
    paused_reason: Option<String>,
    once: bool,
}

pub(super) async fn subscriptions(client: &Client, id: &str) -> Result<Vec<Subscription>> {
    let all: Subscriptions = client.get("/v1/plugins/events/subscriptions").await?;
    Ok(all
        .subscriptions
        .into_iter()
        .filter(|item| item.plugin == id)
        .collect())
}

pub(crate) async fn list(client: &Client, id: &str, kind: ListKind) -> Result<Box<dyn Screen>> {
    if kind == ListKind::Automations {
        return Ok(Box::new(Automations::load(client, id).await?));
    }
    let servers: Vec<Server> = client.get("/v1/mcps").await?;
    let Some(server) = servers.into_iter().find(|s| s.id == id) else {
        anyhow::bail!("Plugin unavailable")
    };
    let items = if kind == ListKind::Tools && server.capabilities.is_empty() {
        client.get(&format!("{}/tools", server.path())).await?
    } else {
        server
            .capabilities
            .lists()
            .into_iter()
            .find(|(k, _)| *k == kind)
            .map(|(_, items)| items.to_vec())
            .unwrap_or_default()
    };
    Ok(Box::new(List(items)))
}

struct List(Vec<Item>);

impl Screen for List {
    fn body(&self, ui: &Ui) -> Div {
        let rows = self.0.iter().filter_map(|item| item.row(ui)).collect();
        list_body(ui, "", rows, "No items available")
    }
}

fn list_body(ui: &Ui, title: &str, rows: Vec<Div>, empty: &'static str) -> Div {
    ui.stack().child(ui.search()).child(if rows.is_empty() {
        ui.empty(if ui.query.is_empty() {
            empty
        } else {
            "No matching items"
        })
    } else {
        ui.section(title.to_owned(), rows)
    })
}

impl Item {
    fn presentation(&self) -> CapabilityRow<'_> {
        let title = self
            .title
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.name);
        let mut detail = Vec::new();
        if self.app {
            detail.push("App");
        }
        match self.effects.as_deref() {
            Some("external-write") => detail.push("Can make external changes"),
            Some("write") => detail.push("Can make changes"),
            Some("read") => detail.push("Read-only"),
            _ => (),
        }
        CapabilityRow {
            title,
            badges: detail.join(" · "),
            description: self.description.as_deref().unwrap_or_default(),
        }
    }

    fn row(&self, ui: &Ui) -> Option<Div> {
        let row = self.presentation();
        let detail = [row.badges.as_str(), row.description]
            .into_iter()
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
        (ui.matches(row.title) || ui.matches(&self.name) || ui.matches(&detail))
            .then(|| ui.line(row.title.to_owned(), detail))
    }
}

impl Subscription {
    fn title(&self) -> &str {
        self.note
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| (!self.explained.trim().is_empty()).then_some(self.explained.as_str()))
            .or(self.label.as_deref().filter(|s| !s.trim().is_empty()))
            .or(self.event_title.as_deref().filter(|s| !s.trim().is_empty()))
            .unwrap_or(&self.event)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automations_use_the_note_then_explanation_before_event_metadata() {
        let mut subscription: Subscription = serde_json::from_value(json!({
            "id":"one","plugin":"test","event":"sent","eventTitle":"Sent","label":"Message",
            "note":"Watch my inbox","explained":"Every new message","once":false
        }))
        .unwrap();
        assert_eq!(subscription.title(), "Watch my inbox");
        subscription.note = None;
        assert_eq!(subscription.title(), "Every new message");
        subscription.explained.clear();
        assert_eq!(subscription.title(), "Message");
    }

    #[test]
    fn catalog_details_group_declared_items_and_describe_each_tools_access() {
        let capabilities: Capabilities = serde_json::from_value(json!({
            "tools":[
                {"name":"list","effects":"read","description":"Read files"},
                {"name":"edit","effects":"write"},
                {"name":"publish","effects":"external-write","description":"Post a message","app":true}
            ],
            "skills":[{"name":"help","description":"Explain options"}],
            "events":[{"name":"sent","description":"After posting"}],
            "panes":[{"title":"Activity","resourceUri":"ui://internal"}],
            "ingress":[{"name":"notify","title":"Incoming messages","route":"/internal"}]
        })).unwrap();
        let rows: Vec<_> = capabilities
            .lists()
            .into_iter()
            .flat_map(|(kind, items)| {
                items.iter().map(move |item| {
                    let row = item.presentation();
                    (kind.title(), row.title, row.badges, row.description)
                })
            })
            .collect();
        assert_eq!(
            rows,
            [
                ("Tools", "list", "Read-only".into(), "Read files"),
                ("Tools", "edit", "Can make changes".into(), ""),
                (
                    "Tools",
                    "publish",
                    "App · Can make external changes".into(),
                    "Post a message"
                ),
                ("Skills", "help", String::new(), "Explain options"),
                ("Events", "sent", String::new(), "After posting"),
                ("Panes", "Activity", String::new(), ""),
                ("Webhooks", "Incoming messages", String::new(), ""),
            ]
        );
    }

    #[test]
    fn empty_capability_digests_fall_back_to_live_tools() {
        let empty: Capabilities = serde_json::from_value(json!({
            "tools":[], "events":[], "skills":[], "panes":[], "ingress":[]
        }))
        .unwrap();
        assert!(empty.is_empty());
        let digest: Capabilities = serde_json::from_value(json!({
            "tools":[{"name":"test","effects":"external-write"}],
            "ingress":[{"name":"messages"}]
        }))
        .unwrap();
        assert!(!digest.is_empty());
        assert!(digest.webhooks());
        assert_eq!(
            digest.counts().collect::<Vec<_>>(),
            [(ListKind::Tools, 1), (ListKind::Ingress, 1)]
        );
        assert!(digest.preview().contains("external services"));
    }
}
