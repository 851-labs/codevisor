use super::{
    Desk, Entry, Group, HashSet, Id, Listing, Offer, Saved, ServerState, Source, Workspace, tree,
};
use crate::desk::{DeskEvent, settings};
use desktop_core::navigation::archive_order;
use desktop_machines::CloudArchive;
use gpui::{Context, Window};
use std::rc::Rc;

#[cfg(test)]
mod tests;

pub(super) enum Row<'a, T = CloudArchive> {
    Machine(&'a Workspace),
    Saved(Saved<'a>),
    Cloud(&'a T),
}

impl<'a> Row<'a> {
    pub(super) fn entry(&self) -> Entry<'a, '_> {
        match self {
            Self::Saved(saved) => Entry::Saved(saved),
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

    pub(super) fn archive_visible(&self, item: &CloudArchive) -> bool {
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
    pub(in crate::desk::sidebar) fn next_archive_limit(&self) -> Option<usize> {
        let group = self
            .groups
            .iter()
            .find(|group| group.id == Id::Archive && group.more && !group.closed)?;
        Some(self.visible_rows(group).count() + super::PAGE)
    }

    pub(super) fn archive_rows(&self, group: &Group<'_>) -> &[Row<'a>] {
        if group.id == Id::Archive {
            &self.archived
        } else {
            &[]
        }
    }

    pub(super) fn append_archives(
        &mut self,
        sources: &[Source<'a>],
        state: &ServerState,
        limit: usize,
        kept: impl Iterator<Item = &'a CloudArchive>,
        saved: impl Iterator<Item = &'a Offer>,
    ) {
        let mut kept = kept.peekable();
        let held = if kept.peek().is_some() {
            sources
                .iter()
                .flat_map(|source| source.nav.workspaces.iter())
                .map(|ws| ws.id.to_ascii_lowercase())
                .collect()
        } else {
            HashSet::new()
        };
        let kept = kept.map(|item| (item.workspace_id(), item.archived_at(), item));
        let existing = &self.tree.archived;
        let mut archive = Group::new(Id::Archive, "Archived", state);
        if let Some((page, more)) = combined(existing, kept, saved, &held, self.selected, limit) {
            self.archived = page;
            archive.more = more;
        } else if !existing.is_empty() {
            let reveal = self
                .selected
                .and_then(|id| existing.iter().position(|ws| tree::key(ws) == id));
            let count = limit.max(reveal.map_or(0, |i| i + 1));
            archive.roots.extend(existing.iter().take(count));
            archive.more = existing.len() > count;
        } else {
            return;
        }
        self.groups.push(archive);
    }
}

fn combined<'a, T: 'a>(
    existing: &[&'a Workspace],
    kept: impl Iterator<Item = (&'a str, &'a str, &'a T)>,
    saved: impl Iterator<Item = &'a Offer>,
    held: &HashSet<String>,
    selected: Option<tree::Key<'_>>,
    limit: usize,
) -> Option<(Vec<Row<'a, T>>, bool)> {
    let offline = saved.flat_map(|offer| {
        offer.archives().map(move |(id, when, request)| {
            (
                archive_order(id, when),
                Row::Saved(Saved { offer, request }),
            )
        })
    });
    let mut items = kept
        .filter(|(id, _, _)| !held.contains(*id))
        .map(|(id, when, item)| (archive_order(id, when), Row::Cloud(item)))
        .chain(offline)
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
