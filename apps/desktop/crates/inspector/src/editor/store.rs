use super::{Client, Location, SharedDocument};
use crate::{FilePane, InspectorProfile, paths};
use desktop_core::ConnectionId;
use gpui::{App, AppContext, Entity, EntityId, Global, WeakEntity};
use std::{cell::RefCell, collections::HashMap, rc::Rc};

#[derive(Clone, Default)]
pub(crate) struct Documents {
    open: Rc<RefCell<HashMap<String, WeakEntity<SharedDocument>>>>,
    pending: Rc<RefCell<HashMap<EntityId, Entity<SharedDocument>>>>,
}

#[derive(Default)]
struct Connections(HashMap<ConnectionId, Documents>);

impl Global for Connections {}

impl InspectorProfile {
    pub fn has_unsaved_edits(profile: Option<&Self>, connection: ConnectionId, cx: &App) -> bool {
        let documents = profile
            .map(|p| &p.documents)
            .or_else(|| cx.try_global::<Connections>()?.0.get(&connection));
        documents.is_some_and(|store| {
            store
                .open
                .borrow()
                .values()
                .filter_map(WeakEntity::upgrade)
                .any(|doc| needs_protection(doc.read(cx)))
        })
    }
}

fn needs_protection(doc: &SharedDocument) -> bool {
    let buffer = &doc.content.buffer;
    buffer.dirty
        || buffer.saving
        || doc.backup_work.is_some()
        || doc.backup_error.is_some()
        || doc.rename.pending()
}

impl Documents {
    fn scope(profile: Option<&InspectorProfile>, client: &Client, cx: &mut App) -> Self {
        if let Some(profile) = profile {
            return profile.documents.clone();
        }
        let stores = &mut cx.default_global::<Connections>().0;
        stores.retain(|_, store| {
            store
                .open
                .borrow()
                .values()
                .any(|doc| doc.upgrade().is_some())
        });
        stores.entry(client.connection_id()).or_default().clone()
    }

    pub(crate) fn open(
        profile: Option<&InspectorProfile>,
        client: &Client,
        location: &Location,
        cx: &mut App,
    ) -> Entity<SharedDocument> {
        let create = |cx: &mut App| {
            let draft = profile
                .filter(|_| !location.saved())
                .map(|p| p.draft(&location.path));
            cx.new(|cx| SharedDocument::new(client.clone(), location.clone(), draft, cx))
        };
        if location.saved() {
            return create(cx);
        }
        let store = Self::scope(profile, client, cx);
        let key = key(&location.path);
        let mut documents = store.open.borrow_mut();
        documents.retain(|_, doc| doc.upgrade().is_some());
        if let Some(document) = documents.get(&key).and_then(WeakEntity::upgrade) {
            return document;
        }
        let document = create(cx);
        documents.insert(key, document.downgrade());
        if profile.is_some() {
            store.retain_unsaved(&document, cx);
        }
        document
    }

    fn retain_unsaved(&self, document: &Entity<SharedDocument>, cx: &mut App) {
        let pending = Rc::downgrade(&self.pending);
        cx.observe(document, move |document, cx| {
            let Some(pending) = pending.upgrade() else {
                return;
            };
            let doc = document.read(cx);
            let id = document.entity_id();
            if needs_protection(doc) && doc.draft.as_ref().is_some_and(|file| file.active()) {
                pending.borrow_mut().entry(id).or_insert(document);
            } else {
                pending.borrow_mut().remove(&id);
            }
        })
        .detach();
    }

    pub(crate) fn rename(
        profile: Option<&InspectorProfile>,
        document: &Entity<SharedDocument>,
        from: &str,
        to: &Location,
        cx: &mut App,
    ) -> bool {
        let doc = document.read(cx);
        if profile.is_some_and(|p| !p.active()) {
            return false;
        }
        let moved = !FilePane::same_path(from, &doc.location.path);
        if doc.location.path == to.path
            || moved && FilePane::same_path(&doc.location.path, &to.path)
        {
            return true;
        }
        let client = doc.client.clone();
        let store = Self::scope(profile, &client, cx);
        let mut documents = store.open.borrow_mut();
        let from = key(from);
        let dest = key(&to.path);
        if documents.get(&from).and_then(WeakEntity::upgrade).as_ref() != Some(document)
            || documents
                .get(&dest)
                .and_then(WeakEntity::upgrade)
                .is_some_and(|other| other != *document)
        {
            return false;
        }
        documents.remove(&from);
        documents.insert(dest, document.downgrade());
        drop(documents);
        let draft = profile.map(|p| p.draft(&to.path));
        document.update(cx, |doc, cx| doc.follow_rename(to.clone(), draft, cx));
        true
    }

    pub(crate) fn clear(&self) {
        self.open.borrow_mut().clear();
        self.pending.borrow_mut().clear();
    }
}

fn key(path: &str) -> String {
    if paths::windows(path) {
        path.replace('/', "\\").to_ascii_lowercase()
    } else {
        path.to_owned()
    }
}

impl FilePane {
    pub fn resolve_path(root: &str, path: &str) -> String {
        Location::new(root, path).path
    }

    pub fn same_path(left: &str, right: &str) -> bool {
        left == right || paths::windows(left) && paths::same_windows_path(left, right)
    }

    pub fn renamed_path(path: &str, from: &str, to: &str) -> Option<String> {
        if Location::new("", path).saved() {
            return None;
        }
        paths::renamed(path, from, to)
    }

    pub fn file_name(path: &str) -> String {
        let file = Location::new("", path);
        match file.name() {
            "" => "Open File".to_owned(),
            name => name.to_owned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::key;

    #[test]
    fn document_identity_follows_the_machine_path_conventions() {
        assert_eq!(key(r"C:\Work\Note.md"), key("c:/work/note.md"));
        assert_eq!(
            key(r"\\Server\share\Note.md"),
            key(r"\\server\SHARE/note.md")
        );
        assert_ne!(key("/Work/Note.md"), key("/work/note.md"));
        assert_ne!(key(r"/work/a\b"), key("/work/a/b"));
    }
}
