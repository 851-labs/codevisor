use super::*;
use desktop_core::{navigation::Machine, sync};
use gpui_component::{button::Button, menu::ContextMenuExt};
use gpui_kit_assets::IconName;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use uuid::Uuid;

pub(super) struct Automations {
    machine: Arc<Machine>,
    items: Vec<Subscription>,
    titles: ChatTitles,
}

#[derive(Deserialize)]
struct Navigation {
    sessions: Vec<Chat>,
}

#[derive(Deserialize)]
struct Chat {
    id: String,
    title: String,
}

#[derive(Default)]
struct ChatTitles(HashMap<Uuid, Option<String>>);

impl ChatTitles {
    fn from_navigation(items: &[Subscription], navigation: Navigation) -> Self {
        let wanted: HashSet<_> = items.iter().filter_map(Subscription::chat_id).collect();
        let mut titles = HashMap::new();
        for chat in navigation.sessions {
            let Ok(id) = Uuid::parse_str(&chat.id) else {
                continue;
            };
            if wanted.contains(&id) {
                titles
                    .entry(id)
                    .and_modify(|title| *title = None)
                    .or_insert(Some(chat.title));
            }
        }
        Self(titles)
    }

    fn get(&self, item: &Subscription) -> Option<&str> {
        let title = self.0.get(&item.chat_id()?)?.as_deref()?.trim();
        (!title.is_empty()).then_some(title)
    }
}

impl Automations {
    pub(super) async fn load(client: &Client, id: &str) -> Result<Self> {
        let machine: Machine = client.get("/v1/info").await?;
        let (items, navigation) = tokio::join!(
            subscriptions(client, id),
            client.get::<Navigation>("/v1/navigation")
        );
        let items = items?;
        sync::verify_machine(client.clone(), &machine).await?;
        let titles = navigation
            .map(|nav| ChatTitles::from_navigation(&items, nav))
            .unwrap_or_default();
        Ok(Self {
            machine: Arc::new(machine),
            items,
            titles,
        })
    }

    fn remove(&self, item: &Subscription, chat: Option<&str>) -> Action {
        let machine = self.machine.clone();
        let id = item.id.clone();
        let event = item.event_title.as_ref().unwrap_or(&item.event);
        let target = chat.map_or_else(|| "the chat".into(), |title| format!("“{title}”"));
        let remove = Action::with_client(move |pane, client, cx| {
            let machine = machine.clone();
            let id = id.clone();
            pane.run(
                cx,
                async move {
                    anyhow::ensure!(routes::valid_id(&id), "Invalid automation");
                    sync::verify_machine(client.clone(), &machine).await?;
                    let path = format!("/v1/plugins/events/subscriptions/{}", segment(&id));
                    client.delete::<Value>(&path).await
                },
                |pane, _, cx| pane.saved(cx),
            );
        });
        let destination = format!("{target} on {}", self.machine.name);
        remove.confirm(
            format!("Remove “{}”?", item.title()),
            format!("This stops delivery of “{event}” to {destination}. Existing messages will stay in the chat."),
            "Remove Automation",
        )
    }

    fn row(&self, ui: &Ui, item: &Subscription) -> Option<Div> {
        let chat = self.titles.get(item);
        if !item.matches(chat, &self.machine.name, |text| ui.matches(text)) {
            return None;
        }
        let remove = self.remove(item, chat);
        let remove_item = ui.context_item("Remove Automation…", remove.clone());
        let button = Button::new(format!("remove-{}", item.id))
            .small()
            .ghost()
            .icon(IconName::CircleMinus)
            .accessibility_label(match chat {
                Some(title) => format!("Remove automation {} in {title}", item.title()),
                None => format!("Remove automation {}", item.title()),
            })
            .tooltip("Remove Automation")
            .disabled(ui.busy())
            .on_click(
                ui.cx
                    .listener(move |pane, _, _, cx| remove.invoke(pane, cx)),
            );
        let row = row()
            .id(format!("automation-{}", item.id))
            .gap(px(10.))
            .child(item.label(ui, chat))
            .child(button)
            .context_menu(move |menu, _, _| menu.item(remove_item().danger()));
        Some(div().child(row))
    }
}

impl Screen for Automations {
    fn body(&self, ui: &Ui) -> Div {
        if let Some(host) = ui.pane.current_host()
            && host.id != self.machine.id
        {
            return ui.empty("This machine changed. Refresh to reload automations.");
        }
        let rows = self
            .items
            .iter()
            .filter_map(|item| self.row(ui, item))
            .collect();
        list_body(ui, &self.machine.name, rows, "No automations")
    }
}

impl Subscription {
    fn chat_id(&self) -> Option<Uuid> {
        Uuid::parse_str(self.session_id.as_deref()?).ok()
    }

    fn matches(&self, chat: Option<&str>, machine: &str, matches: impl Fn(&str) -> bool) -> bool {
        [
            Some(self.title()),
            Some(&self.event),
            self.event_title.as_deref(),
            Some(&self.explained),
            self.label.as_deref(),
            self.paused_reason.as_deref(),
            self.paused_reason.as_ref().map(|_| "Paused"),
            self.once.then_some("Once"),
            chat,
            Some(machine),
        ]
        .into_iter()
        .flatten()
        .any(matches)
    }

    fn label(&self, ui: &Ui, chat: Option<&str>) -> Div {
        let title = self.title();
        let mut label = column()
            .flex_1()
            .min_w_0()
            .gap(px(2.))
            .child(div().child(title.to_owned()));
        if self.explained != title && !self.explained.trim().is_empty() {
            label = label.child(ui.note(self.explained.clone()));
        }
        if let Some(chat) = chat {
            label = label.child(
                caption(IconName::MessageSquare, chat).text_color(ui.cx.theme().muted_foreground),
            );
        }
        if let Some(reason) = &self.paused_reason {
            let text = if reason.trim().is_empty() {
                "Paused"
            } else {
                reason
            };
            label = label.child(caption(IconName::Pause, text).text_color(ui.cx.theme().warning));
        }
        label
    }
}

fn caption(glyph: IconName, text: &str) -> Div {
    row()
        .gap(px(4.))
        .text_size(px(12.))
        .line_height(px(16.))
        .child(icon(glyph, 12.))
        .child(div().min_w_0().child(text.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHAT: &str = "01234567-89ab-cdef-0123-456789abcdef";

    fn subscription() -> Subscription {
        serde_json::from_value(json!({
            "id":"alert","plugin":"example","event":"build","sessionId":CHAT,
            "note":"Build notification","explained":"When a build fails",
            "pausedReason":"Account disconnected","once":false
        }))
        .unwrap()
    }

    #[test]
    fn the_same_chat_id_resolves_only_in_the_supplied_machine_snapshot() {
        let item = subscription();
        let lookup = |title: &str| {
            let nav = serde_json::from_value(json!({
                "sessions":[{"id":CHAT.to_uppercase(),"title":title}],
                "panes":[{"resourceId":CHAT,"resourceServerId":"peer","title":"Other pane"}]
            }))
            .unwrap();
            ChatTitles::from_navigation(std::slice::from_ref(&item), nav)
        };
        let local = lookup("Local build");
        let peer = lookup("Remote build");
        assert_eq!(local.get(&item), Some("Local build"));
        assert_eq!(peer.get(&item), Some("Remote build"));
        for term in [
            "Remote build",
            "Builder",
            "Account disconnected",
            "When a build fails",
        ] {
            assert!(item.matches(peer.get(&item), "Builder", |s| s == term));
        }
        assert!(!item.matches(peer.get(&item), "Builder", |s| s == "Local build"));
    }

    #[test]
    fn missing_ambiguous_and_blank_titles_leave_the_automation_unlabelled_by_chat() {
        let item = subscription();
        for sessions in [
            json!([]),
            json!([{"id":CHAT,"title":"  "}]),
            json!([{"id":CHAT,"title":"One"},{"id":CHAT.to_uppercase(),"title":"Two"}]),
        ] {
            let nav = serde_json::from_value(json!({"sessions":sessions})).unwrap();
            let titles = ChatTitles::from_navigation(std::slice::from_ref(&item), nav);
            assert_eq!(titles.get(&item), None);
            assert!(item.matches(None, "Builder", |s| s == "Build notification"));
        }
    }
}
