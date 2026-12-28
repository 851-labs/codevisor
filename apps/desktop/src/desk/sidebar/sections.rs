use super::{
    Desk,
    drag::Target,
    groups::{Id, PAGE},
    roster,
};
use crate::profile::ServerState;
use desktop_core::{
    navigation::{Navigation, Workspace},
    sections::{Changes, Namespace, Order, Sections},
};
use desktop_ui::run;
use gpui::{Context, Task, Window};
use std::time::SystemTime;
use uuid::Uuid;

pub(super) enum Placement {
    Drop(Id),
    Assign(Option<Uuid>),
}

impl Placement {
    fn target(&self) -> Id {
        match self {
            Self::Drop(target) => target.clone(),
            Self::Assign(section) => section.map_or(Id::List, Id::Custom),
        }
    }
}

pub(in crate::desk) struct SectionState {
    pub(super) data: Sections,
    pub(super) roster: Option<roster::Scope>,
    device: Uuid,
    read: Option<Task<()>>,
    refresh_pending: bool,
    check_archives: bool,
    writing: bool,
    ready: bool,
    pub(super) limit: usize,
    pub(in crate::desk) reveal: super::reveal::Reveal,
    pub(super) scroll: gpui::ScrollHandle,
    pub(super) keyboard: std::cell::RefCell<super::keyboard::Keyboard>,
    pub(super) drop_target: Option<(Target, bool)>,
}

impl SectionState {
    pub(in crate::desk) fn awaiting_order(&self) -> bool {
        self.read.is_some() && !self.ready
    }
}

impl Default for SectionState {
    fn default() -> Self {
        Self {
            data: Sections::default(),
            roster: None,
            device: Uuid::new_v4(),
            read: None,
            refresh_pending: false,
            check_archives: false,
            writing: false,
            ready: false,
            limit: PAGE,
            reveal: Default::default(),
            scroll: gpui::ScrollHandle::new(),
            keyboard: Default::default(),
            drop_target: None,
        }
    }
}

impl Desk {
    pub(in crate::desk) fn refresh_sections(&mut self, cx: &mut Context<Self>) {
        if self.client.is_runner() {
            return;
        }
        self.sections.refresh_pending = true;
        self.sections.check_archives = true;
        self.resume_sections(cx);
    }

    pub(super) fn load_sections(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
        let scope = self.roster_scope();
        self.sections.refresh_pending = false;
        self.sections.read = Some(run(
            cx,
            async move {
                let data = Sections::load(&client, Namespace::Workspaces);
                Ok(tokio::join!(data, roster::load(&client, scope)))
            },
            |this, result, cx| {
                this.sections.read = None;
                let (data, roster) = result.unwrap_or_else(|error| (Err(error), None));
                this.sections.ready = data.is_ok();
                match data {
                    Ok(data) => this.sections.data = data,
                    Err(error) => eprintln!("Could not load workspace sections: {error}"),
                }
                let changed = this.update_roster(roster, cx);
                if changed || this.sections.ready {
                    cx.emit(crate::desk::fleet::PeerUpdate::Sidebar);
                }
                this.resume_sections(cx);
            },
        ));
    }

    pub(super) fn editable(&self) -> bool {
        self.sections.ready && !self.sections.writing && self.offline.is_none()
    }

    pub(in crate::desk) fn forget_archived_sections(&mut self, cx: &mut Context<Self>) {
        self.sections.check_archives = true;
        self.resume_sections(cx);
    }

    fn resume_sections(&mut self, cx: &mut Context<Self>) {
        if self.sections.writing || self.sections.read.is_some() {
            return;
        }
        if self.sections.refresh_pending {
            self.load_sections(cx);
            return;
        }
        if !self.sections.check_archives || !self.editable() {
            return;
        }

        self.sections.check_archives = false;
        let data = self.sidebar_sections(cx);
        let changes = archived_memberships(&data, &self.nav.workspaces, |id| {
            self.unambiguous_member(id, cx)
        });
        if !changes.is_empty() {
            self.write_sections(changes, None, None, cx);
        }
    }

    pub(super) fn section_prompt(
        &mut self,
        editing: Option<Uuid>,
        moving: Option<super::Row>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !moving
            .as_ref()
            .map_or(Some(&*self), |row| row.owner(self, cx))
            .is_some_and(Desk::editable)
        {
            self.refresh_sections(cx);
            self.notice = Some("Sections are unavailable. Try again after reconnecting.".into());
            cx.notify();
            return;
        }
        let (title, submit, initial) = if let Some(id) = editing {
            let data = self.sidebar_sections(cx);
            let Some(s) = data.get(id) else {
                return;
            };
            ("Rename Section", "Rename", s.name.clone())
        } else {
            ("New Section", "Create", String::new())
        };
        self.name_dialog(
            title,
            submit,
            initial,
            window,
            cx,
            move |this, name, window, cx| {
                if let Some(id) = editing {
                    let changes = this.sidebar_sections(cx).rename(id, name);
                    this.commit_sections(changes, None, None, cx);
                } else if let Some(row) = &moving {
                    row.perform(
                        super::Action::CreateSection(name.to_owned()),
                        this,
                        window,
                        cx,
                    );
                } else {
                    this.create_section(name, None, cx);
                }
            },
        );
    }

    pub(super) fn create_section(
        &mut self,
        name: &str,
        moving: Option<String>,
        cx: &mut Context<Self>,
    ) {
        if moving
            .as_ref()
            .is_some_and(|id| !self.unambiguous_member(id, cx))
        {
            return;
        }
        let id = Uuid::new_v4();
        let changes = self
            .sidebar_sections(cx)
            .create(id, name, moving.as_deref());
        self.commit_sections(
            changes,
            None,
            moving.map(|ws| (ws, Placement::Assign(Some(id)))),
            cx,
        );
    }

    pub(super) fn place_workspace(
        &mut self,
        id: String,
        placement: Placement,
        order: Option<Order>,
        cx: &mut Context<Self>,
    ) {
        let target = placement.target();
        if target == Id::Archive || !self.nav.workspace(&id).is_some_and(|w| !w.is_archived) {
            return;
        }
        let data = self.sidebar_sections(cx);
        if let Some(s) = target.section()
            && data.get(s).is_none()
        {
            return;
        }
        if target != Id::Pinned
            && !self.unambiguous_member(&id, cx)
            && (matches!(placement, Placement::Assign(_))
                || target.section().is_some()
                || data.membership(&id).is_some())
        {
            return;
        }
        let changes = if target == Id::Pinned {
            Changes::default()
        } else {
            data.move_member(&id, target.section())
        };
        self.commit_sections(Ok(changes), order, Some((id, placement)), cx);
    }

    pub(super) fn commit_sections(
        &mut self,
        changes: anyhow::Result<Changes>,
        order: Option<Order>,
        placement: Option<(String, Placement)>,
        cx: &mut Context<Self>,
    ) {
        if !self.editable() {
            self.notice = Some("Wait for workspace sections to finish syncing.".into());
            cx.notify();
            return;
        }
        let changes = match changes {
            Ok(out) => out,
            Err(e) => {
                self.notice = Some(e.to_string());
                cx.notify();
                return;
            }
        };
        let data = self.sidebar_sections(cx);
        self.sections.data.observe(&data);
        self.write_sections(vec![changes], order, placement, cx);
    }

    fn confirm_placement(&mut self, ws: String, placement: Placement, cx: &mut Context<Self>) {
        let target = placement.target();
        let section = target.key();
        let nested = target.nested();
        if !apply_placement(&mut self.state, &self.nav, ws, placement) {
            return;
        }
        let collapsed = &self.sidebar_host(cx).state.collapsed;
        if collapsed.contains(&section) || (nested && collapsed.contains(&Id::List.key())) {
            self.edit_sidebar(cx, |state| expand_target(state, &section, nested));
        }
    }

    fn write_sections(
        &mut self,
        mut changes: Vec<Changes>,
        order: Option<Order>,
        placement: Option<(String, Placement)>,
        cx: &mut Context<Self>,
    ) {
        let now = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        for change in &mut changes {
            self.sections.data.stamp(change, now, self.sections.device);
        }
        self.sections.refresh_pending |= self.sections.read.take().is_some();
        self.sections.writing = true;
        let client = self.client.clone();
        let reorder = order.is_some();
        run(
            cx,
            async move {
                if let Some(order) = order {
                    order.save(&client).await?;
                }
                let mut merged = None;
                for change in changes {
                    merged = change.save(&client, Namespace::Workspaces).await?;
                }
                Ok(merged)
            },
            move |this, result, cx| {
                this.sections.writing = false;
                if reorder {
                    this.refresh();
                }
                match result {
                    Ok(merged) => {
                        if let Some(data) = merged {
                            this.sections.data = data;
                        }
                        if let Some((ws, target)) = placement {
                            this.confirm_placement(ws, target, cx);
                        }
                        let sections = this.sidebar_sections(cx);
                        this.state.collapsed.retain(|key| {
                            key.strip_prefix("section:")
                                .and_then(|s| s.parse().ok())
                                .is_none_or(|id| sections.get(id).is_some())
                        });
                        this.save_sidebar(cx);
                    }
                    Err(e) => {
                        this.notice = Some(e.to_string());
                        this.sections.refresh_pending = true;
                    }
                }
                this.resume_sections(cx);
            },
        )
        .detach();
        cx.notify();
    }
}

fn apply_placement(
    state: &mut ServerState,
    nav: &Navigation,
    ws: String,
    placement: Placement,
) -> bool {
    if nav.workspace(&ws).is_none_or(|w| w.is_archived) {
        return false;
    }
    let target = placement.target();
    match placement {
        Placement::Assign(_) if state.pinned.contains(&ws) => return false,
        Placement::Assign(_) => {}
        Placement::Drop(Id::Pinned) => {
            state.pinned.insert(ws);
        }
        Placement::Drop(_) => {
            state.pinned.remove(&ws);
        }
    }
    expand_target(state, &target.key(), target.nested());
    true
}

fn expand_target(state: &mut ServerState, section: &str, nested: bool) {
    state.collapsed.remove(section);
    if nested {
        state.collapsed.remove(&Id::List.key());
    }
}

fn archived_memberships(
    sections: &Sections,
    workspaces: &[Workspace],
    unique: impl Fn(&str) -> bool,
) -> Vec<Changes> {
    if sections.items.is_empty() {
        return Vec::new();
    }
    workspaces
        .iter()
        .filter(|ws| ws.is_archived && sections.membership(&ws.id).is_some() && unique(&ws.id))
        .map(|ws| sections.move_member(&ws.id, None))
        .filter(|changes| !changes.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn navigation() -> Navigation {
        let mut nav = Navigation::default();
        for id in ["live", "archived", "unassigned", "also-archived"] {
            nav.workspaces.push(
                serde_json::from_value(json!({
                    "id": id, "name": id, "handle": id, "projectId": "p",
                    "serverId": "host", "isArchived": id != "live", "createdAt": ""
                }))
                .unwrap(),
            );
        }
        nav
    }

    #[test]
    fn cleanup_removes_only_confirmed_archived_memberships() {
        let section = Uuid::from_u128(1);
        let stamp = json!({"wallMs": 1, "counter": 0});
        let mut entries = vec![json!({
            "key": format!("section:{section}"), "timestamp": stamp,
            "value": {"name": "In progress", "position": "1111111111111"}
        })];
        for id in ["live", "archived", "also-archived", "absent"] {
            entries.push(json!({
                "key": format!("member:{id}"), "timestamp": stamp, "value": {"section": section}
            }));
        }
        let sections: Sections = serde_json::from_value(json!({"entries": entries})).unwrap();
        let changes = archived_memberships(&sections, &navigation().workspaces, |_| true);
        let changes = serde_json::to_value(changes).unwrap();
        assert_eq!(
            changes,
            json!([
                {"entries": [{"key": "member:archived", "deleted": true, "value": null}]},
                {"entries": [{"key": "member:also-archived", "deleted": true, "value": null}]}
            ])
        );
    }

    #[test]
    fn reveal_waits_only_for_the_first_section_order() {
        let mut state = SectionState {
            read: Some(Task::ready(())),
            ..Default::default()
        };
        assert!(state.awaiting_order());
        assert!(!SectionState::default().awaiting_order());
        state.ready = true;
        assert!(!state.awaiting_order());
    }

    #[test]
    fn assigning_section_membership_never_changes_a_local_pin() {
        let nav = navigation();
        let mut state = ServerState::default();
        let id = Uuid::from_u128(34);
        let key = Id::Custom(id).key();
        state.pinned.insert("live".into());
        state.collapsed.insert(key.clone());
        apply_placement(&mut state, &nav, "live".into(), Placement::Assign(Some(id)));
        assert!(state.pinned.contains("live"));
        assert!(state.collapsed.contains(&key));
        apply_placement(&mut state, &nav, "live".into(), Placement::Assign(None));
        assert!(state.pinned.contains("live"));
        apply_placement(
            &mut state,
            &nav,
            "live".into(),
            Placement::Drop(Id::Custom(id)),
        );
        assert!(!state.pinned.contains("live"));
        assert!(!state.collapsed.contains(&key));
        state.collapsed.insert(key.clone());
        apply_placement(&mut state, &nav, "live".into(), Placement::Assign(Some(id)));
        assert!(!state.pinned.contains("live"));
        assert!(!state.collapsed.contains(&key));
    }

    #[test]
    fn a_late_drop_cannot_repin_an_archived_workspace_or_expand_its_target() {
        let nav = navigation();
        let mut state = ServerState::default();
        state.collapsed.insert(Id::Pinned.key());
        apply_placement(
            &mut state,
            &nav,
            "archived".into(),
            Placement::Drop(Id::Pinned),
        );
        assert!(state.pinned.is_empty());
        assert!(state.collapsed.contains(&Id::Pinned.key()));
        apply_placement(&mut state, &nav, "live".into(), Placement::Drop(Id::Pinned));
        assert!(state.pinned.contains("live"));
        assert!(!state.collapsed.contains(&Id::Pinned.key()));
    }
}
