use super::{ChildAgentEvent, Inspector, InspectorEvent, Tab};
use desktop_core::{Client, ConnectionId};
use gpui::Context;

#[derive(Clone)]
pub struct InspectorClients {
    pub(super) workspace: Client,
    pub(super) chat: Client,
    agent_files: Option<Client>,
    workspace_cwd: Option<String>,
    tasks: Option<(Client, TaskRoute)>,
}

#[derive(Debug, Eq, PartialEq)]
pub(super) struct TreeKey {
    workspace: ConnectionId,
    workspace_id: String,
    files: ConnectionId,
    root: String,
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
    Files,
    Tasks(TaskRoute),
}

#[derive(Debug, Eq, PartialEq)]
enum RoutedEvent {
    Workspace(InspectorEvent),
    Agent(ChildAgentEvent),
}

impl InspectorClients {
    pub fn new(workspace: Client, chat: Client) -> Self {
        Self {
            workspace,
            chat,
            agent_files: None,
            workspace_cwd: None,
            tasks: None,
        }
    }

    pub fn with_files(mut self, files: Client) -> Self {
        self.agent_files = Some(files);
        self
    }

    pub fn with_workspace_cwd(mut self, cwd: String) -> Self {
        self.workspace_cwd = Some(cwd);
        self
    }

    pub(super) fn files(&self) -> &Client {
        self.agent_files.as_ref().unwrap_or(&self.workspace)
    }

    pub(super) fn workspace_cwd(&self, files_root: &str) -> String {
        match (&self.workspace_cwd, &self.agent_files) {
            (Some(cwd), _) => cwd.clone(),
            (None, None) => files_root.to_owned(),
            (None, Some(_)) => String::new(),
        }
    }

    pub(super) fn tree_key(&self, workspace_id: &str, root: &str) -> Option<TreeKey> {
        (!workspace_id.is_empty() && !root.is_empty()).then(|| TreeKey {
            workspace: self.workspace.connection_id(),
            workspace_id: workspace_id.to_owned(),
            files: self.files().connection_id(),
            root: root.to_owned(),
        })
    }

    pub(super) fn split(&self) -> bool {
        self.workspace.connection_id() != self.chat.connection_id()
    }

    pub(super) fn client(&self, scope: &Scope) -> Option<Client> {
        match scope {
            Scope::Workspace => Some(self.workspace.clone()),
            Scope::Chat => Some(self.chat.clone()),
            Scope::Files => Some(self.files().clone()),
            Scope::Tasks(route) => self
                .tasks
                .as_ref()
                .filter(|(_, current)| current == route)
                .map(|(client, _)| client.clone()),
        }
    }

    fn route_event(&self, scope: Scope, event: InspectorEvent) -> Option<RoutedEvent> {
        let connection = self.client(&scope)?.connection_id();
        let from_agent_tree = scope == Scope::Files && self.agent_files.is_some();
        if from_agent_tree || connection != self.workspace.connection_id() {
            Some(RoutedEvent::Agent(ChildAgentEvent { connection, event }))
        } else {
            Some(RoutedEvent::Workspace(event))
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
        match self.clients.route_event(scope, event) {
            Some(RoutedEvent::Workspace(event)) => cx.emit(event),
            Some(RoutedEvent::Agent(event)) => cx.emit(event),
            None => {}
        }
    }
}

#[cfg(test)]
mod tests;
