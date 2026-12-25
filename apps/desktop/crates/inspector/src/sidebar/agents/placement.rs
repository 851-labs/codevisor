use super::{AgentHost, Agents, ChildAgents, Inspector, Route, Target};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Workspace},
};
use gpui::{App, Context, EntityId, WeakEntity, Window};
use gpui_component::menu::PopupMenu;
use std::rc::Rc;

type BuildMenu =
    dyn Fn(AgentWorkspace, PopupMenu, &mut Window, &mut Context<PopupMenu>) -> PopupMenu;

pub struct AgentWorkspaceMenu(Rc<BuildMenu>);

impl AgentWorkspaceMenu {
    pub fn new(
        build: impl Fn(AgentWorkspace, PopupMenu, &mut Window, &mut Context<PopupMenu>) -> PopupMenu
        + 'static,
    ) -> Self {
        Self(Rc::new(build))
    }
}

impl Inspector {
    pub fn with_agent_workspace_menu(mut self, menu: AgentWorkspaceMenu) -> Self {
        self.agents.placement = Some(menu);
        self
    }
}

impl ChildAgents {
    pub fn with_agent_workspace_menu(mut self, menu: AgentWorkspaceMenu) -> Self {
        self.agents.placement = Some(menu);
        self
    }
}

pub struct AgentWorkspace {
    route: Rc<Route>,
    host: EntityId,
    current: Rc<dyn Fn(&App) -> bool>,
}

impl AgentWorkspace {
    pub fn connection(&self) -> ConnectionId {
        self.route.client.connection_id()
    }

    pub fn host(&self) -> EntityId {
        self.host
    }

    pub fn current(&self, cx: &App) -> bool {
        (self.current)(cx)
    }

    pub fn workspace<'a>(&self, machine: &str, nav: &'a Navigation) -> Option<&'a Workspace> {
        self.route.workspace_in(machine, nav)
    }

    pub(super) fn append<T: AgentHost>(
        route: &Rc<Route>,
        host: &WeakEntity<T>,
        menu: PopupMenu,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> PopupMenu {
        let Some(owner) = host.upgrade() else {
            return menu;
        };
        let agents = owner.read(cx).agent_list();
        let Some(placement) = agents
            .placement
            .as_ref()
            .filter(|_| agents.can_place(route))
        else {
            return menu;
        };
        let build = placement.0.clone();
        let host = host.clone();
        let route = route.clone();
        let target = Self {
            route: route.clone(),
            host: owner.entity_id(),
            current: Rc::new(move |cx| {
                host.upgrade()
                    .is_some_and(|view| view.read(cx).agent_list().can_place(&route))
            }),
        };
        build(target, menu, window, cx)
    }
}

impl Agents {
    pub(super) fn can_place(&self, route: &Rc<Route>) -> bool {
        self.pending.is_none()
            && matches!(route.target, Target::Workspace(_))
            && route.bot.is_none()
            && self.current(route).is_some()
    }
}

impl Route {
    pub(super) fn workspace_in<'a>(
        &self,
        machine: &str,
        nav: &'a Navigation,
    ) -> Option<&'a Workspace> {
        let Target::Workspace(id) = &self.target else {
            return None;
        };
        let expected = self.workspace.as_ref()?;
        let ws = nav.workspace(id)?;
        let chat = nav.session(&self.id)?;
        let main = ws
            .main_session_id
            .as_deref()
            .or_else(|| nav.panes_for(&ws.id).find_map(|pane| pane.session_id()))?;
        (self.server == machine
            && ws.server_id == machine
            && !ws.is_archived
            && !chat.is_archived
            && !nav.project(&ws.project_id)?.is_bot
            && self.bot.is_none()
            && ws.id == expected.id
            && ws.created_at == expected.created_at
            && ws.main_session_id == expected.main
            && main.eq_ignore_ascii_case(&self.id)
            && chat.created_at == self.created_at
            && chat.project_id == self.project
            && ws.project_id.eq_ignore_ascii_case(&self.project)
            && chat.server_id.as_deref().is_none_or(|id| id == machine)
            && chat
                .workspace_id
                .as_deref()
                .is_none_or(|id| id.eq_ignore_ascii_case(&ws.id)))
        .then_some(ws)
    }
}
