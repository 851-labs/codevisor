use super::{
    Desk,
    drag::Target,
    groups::{Id, PAGE},
};
use desktop_core::sections::{Changes, Namespace, Order, Sections};
use desktop_ui::run;
use gpui::{Context, Task, Window};
use std::time::SystemTime;
use uuid::Uuid;

pub(in crate::desk) struct SectionState {
    pub(super) data: Sections,
    device: Uuid,
    read: Option<Task<()>>,
    pending: bool,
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
            pending: false,
            writing: false,
            ready: false,
            limit: PAGE,
            drop_target: None,
        }
    }
}

impl Desk {
    pub(in crate::desk) fn refresh_sections(&mut self, cx: &mut Context<Self>) {
        if self.sections.writing || self.sections.read.is_some() {
            self.sections.pending = true;
            return;
        }
        let client = self.client.clone();
        self.sections.pending = false;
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
                if this.sections.pending {
                    this.refresh_sections(cx);
                }
            },
        ));
    }

    pub(super) fn editable(&self) -> bool {
        self.sections.ready && !self.sections.writing && self.offline.is_none()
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
        let mut changes = match changes {
            Ok(out) => out,
            Err(e) => {
                self.notice = Some(e.to_string());
                cx.notify();
                return;
            }
        };
        let now = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as i64;
        self.sections
            .data
            .stamp(&mut changes, now, self.sections.device);
        // A response from a read started before this write must never replace
        // the merged document. Coalesce any concurrent sync events into a reload.
        self.sections.pending |= self.sections.read.take().is_some();
        self.sections.writing = true;
        let client = self.client.clone();
        let reorder = order.is_some();
        run(
            cx,
            async move {
                if let Some(order) = order {
                    order.save(&client).await?;
                }
                changes.save(&client, Namespace::Workspaces).await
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
                            if target == Id::Pinned {
                                this.state.pinned.insert(ws);
                            } else {
                                this.state.pinned.remove(&ws);
                            }
                            this.state.collapsed.remove(&target.key());
                            if target.nested() {
                                this.state.collapsed.remove(&Id::List.key());
                            }
                        }
                        this.state.collapsed.retain(|key| {
                            key.strip_prefix("section:")
                                .and_then(|s| s.parse().ok())
                                .is_none_or(|id| this.sections.data.get(id).is_some())
                        });
                        this.save(cx);
                    }
                    Err(e) => {
                        this.notice = Some(e.to_string());
                        this.sections.pending = true;
                    }
                }
                if this.sections.pending {
                    this.refresh_sections(cx);
                }
            },
        )
        .detach();
        cx.notify();
    }
}
