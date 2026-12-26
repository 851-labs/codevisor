use super::{Edit, Entry, Tree, paths, scope};
use desktop_core::ConnectionId;
use gpui::{AppContext, Context, Entity, EntityId, EventEmitter, Global, Subscription};
use std::sync::Arc;

pub(super) enum Change {
    Removed(Vec<Arc<Entry>>),
    Renamed { from: String, to: String },
}

struct Update {
    source: EntityId,
    connection: ConnectionId,
    change: Change,
}

struct Updates;
impl EventEmitter<Update> for Updates {}

struct TreeUpdates(Entity<Updates>);
impl Global for TreeUpdates {}

impl Change {
    fn affects(&self, root: &str) -> bool {
        let directory = if paths::windows(root) {
            root.trim_end_matches(['/', '\\'])
        } else {
            root.trim_end_matches('/')
        };
        let overlaps = |path: &str| {
            scope::relative(root, path).is_some()
                || scope::same_folder(root, path)
                || scope::relative(path, directory).is_some()
        };
        match self {
            Self::Removed(entries) => entries.iter().any(|entry| overlaps(&entry.path)),
            Self::Renamed { from, .. } => overlaps(from),
        }
    }

    fn apply(&self, tree: &mut Tree) {
        tree.observation.reset();
        let removed = match self {
            Self::Removed(entries) => tree
                .model
                .invalidate(entries.iter().map(|entry| entry.path.as_str())),
            Self::Renamed { from, to } => tree.model.renamed(from, to),
        };
        tree.retire(&removed);
    }
}

impl Tree {
    pub(super) fn retire(&mut self, removed: &scope::Subtrees) {
        if removed.is_empty() {
            return;
        }
        if let Some(picker) = &mut self.picker {
            picker.retire(removed);
        }
        self.form.take_if(|edit| match edit {
            Edit::Rename(path) | Edit::File(path) | Edit::Folder(path) => removed.contains(path),
        });
    }

    pub(super) fn observe_changes(cx: &mut Context<Self>) -> Subscription {
        let events = if let Some(updates) = cx.try_global::<TreeUpdates>() {
            updates.0.clone()
        } else {
            let events = cx.new(|_| Updates);
            cx.set_global(TreeUpdates(events.clone()));
            events
        };
        cx.subscribe(&events, |tree, _, event: &Update, cx| {
            if event.source == cx.entity_id() || event.connection != tree.client.connection_id() {
                return;
            }
            if event.change.affects(&tree.model.root) {
                event.change.apply(tree);
                tree.update_picker();
                if matches!(event.change, Change::Renamed { .. })
                    || !tree.loading.is_empty()
                    || tree.query_task.is_some()
                {
                    tree.refresh(cx);
                } else {
                    cx.notify();
                }
            }
        })
    }

    pub(super) fn changed(&mut self, change: Change, cx: &mut Context<Self>) {
        change.apply(self);
        let event = Update {
            source: cx.entity_id(),
            connection: self.client.connection_id(),
            change,
        };
        let events = cx.global::<TreeUpdates>().0.clone();
        events.update(cx, |_, cx| cx.emit(event));
    }
}

#[cfg(test)]
mod tests {
    use super::Change;

    #[test]
    fn a_change_reaches_overlapping_trees_without_matching_sibling_prefixes() {
        let change = Change::Renamed {
            from: r"C:\repo\src".into(),
            to: r"C:\repo\lib".into(),
        };
        for root in ["C:/", "C:/Repo", "c:/repo/src/", "C:/repo/SRC/nested/"] {
            assert!(change.affects(root), "{root}");
        }
        for root in ["C:/repo/src2", "C:/repo/docs", "D:/repo/src", "/repo"] {
            assert!(!change.affects(root), "{root}");
        }
    }
}
