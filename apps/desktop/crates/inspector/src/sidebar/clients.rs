use super::{ChildAgentEvent, Inspector, InspectorEvent, Tab};
use desktop_core::{Client, ConnectionId};
use gpui::Context;

#[derive(Clone)]
pub struct InspectorClients {
    pub(super) workspace: Client,
    pub(super) chat: Client,
    tasks: Option<(Client, TaskRoute)>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct TaskRoute {
    connection: ConnectionId,
    pub(super) session: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) enum Scope {
    Workspace,
    Chat,
    Tasks(TaskRoute),
}

impl InspectorClients {
    pub fn new(workspace: Client, chat: Client) -> Self {
        Self {
            workspace,
            chat,
            tasks: None,
        }
    }

    pub(super) fn split(&self) -> bool {
        self.workspace.connection_id() != self.chat.connection_id()
    }

    pub(super) fn client(&self, scope: &Scope) -> Option<Client> {
        match scope {
            Scope::Workspace => Some(self.workspace.clone()),
            Scope::Chat => Some(self.chat.clone()),
            Scope::Tasks(route) => self
                .tasks
                .as_ref()
                .filter(|(_, current)| current == route)
                .map(|(client, _)| client.clone()),
        }
    }

    pub(super) fn task_route(&self) -> Option<&TaskRoute> {
        self.tasks.as_ref().map(|(_, route)| route)
    }

    pub(super) fn replace_tasks(&mut self, source: Option<(Client, String)>) -> bool {
        let next = source
            .filter(|(_, id)| !id.trim().is_empty())
            .map(|(client, session)| {
                let connection = client.connection_id();
                (
                    client,
                    TaskRoute {
                        connection,
                        session,
                    },
                )
            });
        if self.task_route() == next.as_ref().map(|(_, route)| route) {
            return false;
        }
        self.tasks = next;
        true
    }
}

impl From<Client> for InspectorClients {
    fn from(client: Client) -> Self {
        Self::new(client.clone(), client)
    }
}

impl Inspector {
    pub fn set_task_source(&mut self, source: Option<(Client, String)>, cx: &mut Context<Self>) {
        if !self.clients.replace_tasks(source) {
            return;
        }
        self.loading.remove("Tasks");
        self.errors.remove("Tasks");
        self.data.tasks.clear();
        if self
            .detail
            .as_ref()
            .is_some_and(|key| matches!(key.scope, Scope::Tasks(_)))
        {
            self.close_activity();
        }
        if self.tab == Tab::Info {
            self.load_background_tasks(cx);
        }
        cx.notify();
    }

    pub(super) fn emit_scoped(&self, scope: Scope, event: InspectorEvent, cx: &mut Context<Self>) {
        let Some(client) = self.clients.client(&scope) else {
            return;
        };
        let connection = client.connection_id();
        if connection == self.clients.workspace.connection_id() {
            cx.emit(event);
        } else {
            cx.emit(ChildAgentEvent { connection, event });
        }
    }
}
