use super::{Desk, Entry, Group, HashSet, Id, Listing, ServerState, Source, Workspace, tree};
use crate::desk::{DeskEvent, settings};
use desktop_core::navigation::archive_order;
use desktop_machines::CloudArchive;
use gpui::{Context, Window};
use std::rc::Rc;

#[cfg(test)]
mod tests;

pub(super) enum Row<'a, T = CloudArchive> {
    Machine(&'a Workspace),
    Cloud(&'a T),
}

impl<'a> Row<'a> {
    pub(super) fn entry<'p>(&self) -> Entry<'a, 'p> {
        match *self {
            Self::Machine(ws) => Entry::Workspace(ws),
            Self::Cloud(item) => Entry::CloudArchive(item),
        }
    }
}

impl Desk {
    pub(crate) fn set_cloud_archives(
        &mut self,
        items: &Rc<[CloudArchive]>,
        cx: &mut Context<Self>,
    ) {
        if self.can_connect_draft() {
            if !Rc::ptr_eq(items, &self.cloud_archives) {
                self.cloud_archives = items.clone();
                cx.notify();
            }
        } else if !self.cloud_archives.is_empty() {
            self.cloud_archives = Rc::default();
            cx.notify();
        }
    }

    fn archive_visible(&self, item: &CloudArchive) -> bool {
        self.can_connect_draft()
            && self
                .cloud
                .as_ref()
                .is_some_and(|session| item.belongs_to(session))
    }

    pub(in crate::desk::sidebar) fn open_cloud_archive(
        &mut self,
        item: &CloudArchive,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.archive_visible(item)
            && self
                .cloud_archives
                .iter()
                .any(|cached| cached.same_archive(item))
            && !self.sidebar_desks(cx).any(|desk| {
                desk.nav
                    .workspaces
                    .iter()
                    .any(|ws| ws.id.eq_ignore_ascii_case(item.workspace_id()))
            })
        {
            self.show_settings(settings::Request::Archive(item.clone()), w, cx);
        } else {
            self.notice = Some("The archive changed. Check the current workspace list.".into());
            cx.emit(DeskEvent::CheckCloudArchives);
            cx.notify();
        }
    }
}

impl<'a> Listing<'a> {
    pub(super) fn archive_rows(&self, group: &Group<'_>) -> &[Row<'a>] {
        if group.id == Id::Archive {
            &self.archived
        } else {
            &[]
        }
    }

    pub(super) fn merge_kept(
        &mut self,
        desk: &'a Desk,
        sources: &[Source<'a>],
        state: &ServerState,
        limit: usize,
    ) {
        let held = sources
            .iter()
            .flat_map(|source| source.nav.workspaces.iter())
            .map(|ws| ws.id.to_ascii_lowercase())
            .collect::<HashSet<_>>();
        let kept = desk
            .cloud_archives
            .iter()
            .filter(|item| desk.archive_visible(item))
            .map(|item| (item.workspace_id(), item.archived_at(), item));
        let Some((page, more)) = combined(&self.tree.archived, kept, &held, self.selected, limit)
        else {
            return;
        };
        let mut archive = Group::new(Id::Archive, "Archived", state);
        archive.more = more;
        self.groups.retain(|group| group.id != Id::Archive);
        self.groups.push(archive);
        self.archived = page;
    }
}

fn combined<'a, T: 'a>(
    existing: &[&'a Workspace],
    kept: impl Iterator<Item = (&'a str, &'a str, &'a T)>,
    held: &HashSet<String>,
    selected: Option<tree::Key<'_>>,
    limit: usize,
) -> Option<(Vec<Row<'a, T>>, bool)> {
    let mut items = kept
        .filter(|(id, _, _)| !held.contains(*id))
        .map(|(id, when, item)| (archive_order(id, when), Row::Cloud(item)))
        .peekable();
    items.peek()?;
    let mut records = existing
        .iter()
        .map(|&ws| {
            let time = ws.archived_at.as_deref().unwrap_or(&ws.created_at);
            (archive_order(&ws.id, time), Row::Machine(ws))
        })
        .chain(items)
        .collect::<Vec<_>>();
    records.sort_by(|a, b| a.0.cmp(&b.0));
    let reveal = selected.and_then(|key| {
        records
            .iter()
            .position(|(_, row)| matches!(row, Row::Machine(ws) if tree::key(ws) == key))
    });
    let count = limit.max(reveal.map_or(0, |index| index + 1));
    let more = records.len() > count;
    Some((
        records
            .into_iter()
            .take(count)
            .map(|(_, row)| row)
            .collect(),
        more,
    ))
}
