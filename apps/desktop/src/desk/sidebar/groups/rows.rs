use super::{Entry, Group, HashSet, Id, Listing, VisibleRow, Workspace, tree};

impl<'a> Listing<'a> {
    pub(super) fn destinations(&self) -> Vec<&'a Workspace> {
        let mut seen = HashSet::new();
        self.groups
            .iter()
            .filter(|g| g.id != Id::Archive)
            .flat_map(|g| self.tree.rows(&g.roots))
            .filter_map(|(ws, _)| {
                seen.insert((ws.server_id.as_str(), ws.id.to_ascii_lowercase()))
                    .then_some(ws)
            })
            .collect()
    }

    pub(in crate::desk::sidebar) fn visible_rows<'p>(
        &'p self,
        group: &'p Group<'a>,
    ) -> impl Iterator<Item = VisibleRow<'a, 'p>> {
        let pending = self
            .pending
            .get(&group.id)
            .into_iter()
            .flatten()
            .map(|row| (Entry::Pending(row), 0));
        let archives = self.archive_rows(group);
        let roots = if group.closed && self.new_chat_selected || !archives.is_empty() {
            &[][..]
        } else {
            group.roots.as_slice()
        };
        let workspaces = self.tree.rows(roots).into_iter().map(|(ws, depth)| {
            let entry = self
                .replacements
                .get(&tree::key(ws))
                .map_or(Entry::Workspace(ws), Entry::Pending);
            (entry, depth)
        });
        let archived = archives.iter().map(|row| (row.entry(), 0));
        pending
            .chain(workspaces)
            .chain(group.saved.iter().map(|row| (Entry::Saved(row), 0)))
            .chain(archived)
            .filter_map(move |(entry, depth)| {
                let selected = match &entry {
                    Entry::CloudArchive(_) | Entry::Saved(_) => false,
                    Entry::Workspace(ws) => self.selected == Some(tree::key(ws)),
                    Entry::Pending(row) => row.selected,
                };
                (!group.closed || selected).then_some(VisibleRow {
                    entry,
                    depth: if group.closed { 0 } else { depth },
                    selected,
                })
            })
    }

    pub(super) fn sections(&self) -> Vec<Vec<&'a Workspace>> {
        self.groups
            .iter()
            .filter(|group| group.id != Id::Archive)
            .map(|group| {
                self.visible_rows(group)
                    .filter_map(|row| match row.entry {
                        Entry::Workspace(ws) => Some(ws),
                        Entry::Pending(_) | Entry::CloudArchive(_) | Entry::Saved(_) => None,
                    })
                    .collect::<Vec<_>>()
            })
            .filter(|rows| !rows.is_empty())
            .collect()
    }
}
