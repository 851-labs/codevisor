use super::{Navigation, Session, Workspace};

impl Navigation {
    pub fn bot_helper_home<'a>(
        &self,
        server: &str,
        workspace: &Workspace,
        active: impl IntoIterator<Item = &'a str>,
    ) -> Option<&Session> {
        let project = unique(
            self.projects
                .iter()
                .filter(|p| p.id.eq_ignore_ascii_case(&workspace.project_id)),
        )?;
        if !project.is_bot || server.trim().is_empty() {
            return None;
        }
        let main = workspace.main_session_id.as_deref()?;
        let helper = self.unique_main(server, main, &project.id, workspace.is_archived)?;
        if helper.is_detached
            || !helper
                .workspace_id
                .as_deref()?
                .eq_ignore_ascii_case(&workspace.id)
            || !attached(server, helper)
        {
            return None;
        }
        let mut owners = active.into_iter().filter(|id| {
            self.sessions.iter().any(|chat| {
                chat.id.eq_ignore_ascii_case(id)
                    && chat.project_id.eq_ignore_ascii_case(&project.id)
            })
        });
        let owner = owners.next()?;
        if owners.next().is_some() || owner.eq_ignore_ascii_case(main) {
            return None;
        }
        let home = self.unique_main(server, owner, &project.id, false)?;
        (!home
            .workspace_id
            .as_deref()?
            .eq_ignore_ascii_case(&workspace.id))
        .then_some(home)
    }

    fn unique_main(
        &self,
        server: &str,
        id: &str,
        project: &str,
        archived: bool,
    ) -> Option<&Session> {
        if id.trim().is_empty() {
            return None;
        }
        let chat = unique(
            self.sessions
                .iter()
                .filter(|s| s.id.eq_ignore_ascii_case(id)),
        )?;
        let workspace = chat.workspace_id.as_deref()?;
        let ws = unique(self.workspaces.iter().filter(|ws| {
            ws.id.eq_ignore_ascii_case(workspace)
                || ws
                    .main_session_id
                    .as_deref()
                    .is_some_and(|main| main.eq_ignore_ascii_case(id))
        }))?;
        let valid = chat.is_archived == archived
            && ws.is_archived == archived
            && !workspace.trim().is_empty()
            && ws.id.eq_ignore_ascii_case(workspace)
            && ws.main_session_id.as_deref()?.eq_ignore_ascii_case(id)
            && ws.server_id == server
            && chat
                .server_id
                .as_deref()
                .is_none_or(|owner| owner == server)
            && ws.project_id.eq_ignore_ascii_case(project)
            && chat.project_id.eq_ignore_ascii_case(project);
        valid.then_some(chat)
    }
}

fn unique<T>(mut items: impl Iterator<Item = T>) -> Option<T> {
    let item = items.next()?;
    items.next().is_none().then_some(item)
}

fn attached(server: &str, chat: &Session) -> bool {
    chat.created_by_agent_machine_id
        .as_deref()
        .zip(chat.created_by_agent_id.as_deref())
        .or_else(|| {
            chat.forked_from_agent_machine_id
                .as_deref()
                .zip(chat.forked_from_agent_id.as_deref())
        })
        .is_some_and(|(machine, id)| {
            !machine.trim().is_empty()
                && !id.trim().is_empty()
                && (machine != server || !id.eq_ignore_ascii_case(&chat.id))
        })
}
