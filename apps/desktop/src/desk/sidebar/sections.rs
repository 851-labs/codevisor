use super::{
    Desk,
    drag::Target,
    groups::{Id, PAGE},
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

pub(in crate::desk) struct SectionState {
    pub(super) data: Sections,
    device: Uuid,
    read: Option<Task<()>>,
    refresh_pending: bool,
    check_archives: bool,
    writing: bool,
    ready: bool,
    pub(super) limit: usize,
    pub(super) drop_target: Option<(Target, bool)>,
}

impl Default for SectionState {
    fn default() -> Self {
        Self {
            data: Sections::default(),
            device: Uuid::new_v4(),
            read: None,
            refresh_pending: false,
            check_archives: false,
            writing: false,
            ready: false,
            limit: PAGE,
            drop_target: None,
        }
    }
}

impl Desk {
    pub(in crate::desk) fn refresh_sections(&mut self, cx: &mut Context<Self>) {
        self.sections.refresh_pending = true;
        self.sections.check_archives = true;
        self.resume_sections(cx);
    }

    fn load_sections(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
        self.sections.refresh_pending = false;
        self.sections.read = Some(run(
            cx,
            async move { Sections::load(&client, Namespace::Workspaces).await },
            |this, result, cx| {
                this.sections.read = None;
                match result {
                    Ok(data) => {
                        this.sections.data = data;
                        this.sections.ready = true;
                    }
                    Err(error) => {
                        this.sections.ready = false;
                        eprintln!("Could not load workspace sections: {error}");
                    }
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
        let changes = archived_memberships(&self.sections.data, &self.nav.workspaces);
        if !changes.is_empty() {
            self.write_sections(changes, None, None, cx);
        }
    }

    pub(in crate::desk) fn section_prompt(
        &mut self,
        editing: Option<Uuid>,
        moving: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.editable() {
            self.refresh_sections(cx);
            self.notice = Some("Sections are unavailable. Try again after reconnecting.".into());
            cx.notify();
            return;
        }
        let (title, submit, initial) = if let Some(id) = editing {
            let Some(s) = self.sections.data.get(id) else {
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
            move |this, name, _, cx| {
                if let Some(id) = &moving
                    && !this.nav.workspace(id).is_some_and(|w| !w.is_archived)
                {
                    return;
                }
                let (result, placement) = match editing {
                    Some(id) => (this.sections.data.rename(id, name), None),
                    None => {
                        let id = Uuid::new_v4();
                        let changes = this.sections.data.create(id, name, moving.as_deref());
                        (changes, moving.clone().map(|ws| (ws, Id::Custom(id))))
                    }
                };
                this.commit_sections(result, None, placement, cx);
            },
        );
    }

    pub(super) fn place_workspace(
        &mut self,
        id: String,
        target: Id,
        order: Option<Order>,
        cx: &mut Context<Self>,
    ) {
        if target == Id::Archive || !self.nav.workspace(&id).is_some_and(|w| !w.is_archived) {
            return;
        }
        if let Some(s) = target.section()
            && self.sections.data.get(s).is_none()
        {
            return;
        }
        let changes = if target == Id::Pinned {
            Changes::default()
        } else {
            self.sections.data.move_member(&id, target.section())
        };
        self.commit_sections(Ok(changes), order, Some((id, target)), cx);
    }

    pub(super) fn commit_sections(
        &mut self,
        changes: anyhow::Result<Changes>,
        order: Option<Order>,
        placement: Option<(String, Id)>,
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
        self.write_sections(vec![changes], order, placement, cx);
    }

    fn write_sections(
        &mut self,
        mut changes: Vec<Changes>,
        order: Option<Order>,
        placement: Option<(String, Id)>,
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
                            apply_placement(&mut this.state, &this.nav, ws, target);
                        }
                        this.state.collapsed.retain(|key| {
                            key.strip_prefix("section:")
                                .and_then(|s| s.parse().ok())
                                .is_none_or(|id| this.sections.data.get(id).is_some())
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

fn apply_placement(state: &mut ServerState, nav: &Navigation, ws: String, target: Id) {
    if nav.workspace(&ws).is_none_or(|w| w.is_archived) {
        return;
    }
    if target == Id::Pinned {
        state.pinned.insert(ws);
    } else {
        state.pinned.remove(&ws);
    }
    state.collapsed.remove(&target.key());
    if target.nested() {
        state.collapsed.remove(&Id::List.key());
    }
}

fn archived_memberships(sections: &Sections, workspaces: &[Workspace]) -> Vec<Changes> {
    if sections.items.is_empty() {
        return Vec::new();
    }
    workspaces
        .iter()
        .filter(|ws| ws.is_archived)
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
        let changes = archived_memberships(&sections, &navigation().workspaces);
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
    fn a_late_drop_cannot_repin_an_archived_workspace_or_expand_its_target() {
        let nav = navigation();
        let mut state = ServerState::default();
        state.collapsed.insert(Id::Pinned.key());
        apply_placement(&mut state, &nav, "archived".into(), Id::Pinned);
        assert!(state.pinned.is_empty());
        assert!(state.collapsed.contains(&Id::Pinned.key()));
        apply_placement(&mut state, &nav, "live".into(), Id::Pinned);
        assert!(state.pinned.contains("live"));
        assert!(!state.collapsed.contains(&Id::Pinned.key()));
    }
}
