use super::{Command, Machines, Queue, writer};
use gpui::{App, Global};
use std::{path::Path, rc::Rc};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct MachineFavorites {
    ids: Vec<String>,
    scope: Rc<()>,
    queue: Option<Queue>,
    loading: Option<Loading>,
}

struct Loading {
    ticket: Rc<()>,
    edits: Vec<Edit>,
}

#[derive(Clone)]
pub(super) struct Edit {
    id: String,
    favorite: bool,
}

impl Global for MachineFavorites {}

impl MachineFavorites {
    pub fn install(profile_dir: &Path, cx: &mut App) {
        let writer = writer(profile_dir, cx);
        Self::attach(&writer.queue, cx);
    }

    pub(crate) fn scope(cx: &mut App) -> std::rc::Weak<()> {
        Rc::downgrade(&cx.default_global::<Self>().scope)
    }

    pub fn ids(cx: &App) -> &[String] {
        cx.try_global::<Self>()
            .map_or(&[], |favorites| favorites.ids.as_slice())
    }

    pub fn toggle(id: &str, cx: &mut App) {
        cx.default_global::<Self>().toggle_id(id);
    }

    pub(super) fn initialize(queue: &Queue, cx: &mut App) {
        if cx
            .try_global::<Self>()
            .is_none_or(|favorites| favorites.queue.is_none())
        {
            Self::attach(queue, cx);
        }
    }

    pub(super) fn invalidate_menus(queue: &Queue, cx: &mut App) {
        if Self::uses(queue, cx) {
            cx.global_mut::<Self>().scope = Rc::default();
        }
    }

    fn attach(queue: &Queue, cx: &mut App) {
        if Self::uses(queue, cx) {
            return;
        }
        let (reply, receive) = oneshot::channel();
        let _ = queue.send(Command::Favorites(reply));
        let ticket = cx.default_global::<Self>().begin_load(queue);
        cx.spawn(async move |cx| {
            let ids = receive.await.unwrap_or_default();
            cx.update(|cx| cx.global_mut::<Self>().finish_load(&ticket, ids));
        })
        .detach();
    }

    pub(super) fn reset(queue: &Queue, machine: Option<&str>, cx: &mut App) {
        if Self::uses(queue, cx) {
            cx.global_mut::<Self>().forget(machine);
        }
    }

    fn uses(queue: &Queue, cx: &App) -> bool {
        cx.try_global::<Self>()
            .and_then(|f| f.queue.as_ref())
            .is_some_and(|active| active.same_channel(queue))
    }

    fn begin_load(&mut self, queue: &Queue) -> Rc<()> {
        let ticket = Rc::new(());
        self.scope = Rc::default();
        self.ids.clear();
        self.queue = Some(queue.clone());
        self.loading = Some(Loading {
            ticket: ticket.clone(),
            edits: Vec::new(),
        });
        ticket
    }

    fn finish_load(&mut self, ticket: &Rc<()>, mut ids: Vec<String>) {
        let Some(load) = &self.loading else { return };
        if !Rc::ptr_eq(&load.ticket, ticket) {
            return;
        }
        for edit in &load.edits {
            edit.apply(&mut ids);
        }
        self.ids = ids;
        self.loading = None;
    }

    fn toggle_id(&mut self, id: &str) {
        let edit = Edit::new(id, !self.ids.iter().any(|key| key == id));
        if let Some(queue) = &self.queue {
            let _ = queue.send(Command::Favorite(edit.clone()));
        }
        self.apply(edit);
    }

    fn forget(&mut self, machine: Option<&str>) {
        self.scope = Rc::default();
        if let Some(id) = machine {
            self.apply(Edit::new(id, false));
        } else {
            self.ids.clear();
            self.loading = None;
        }
    }

    fn apply(&mut self, edit: Edit) {
        edit.apply(&mut self.ids);
        if let Some(load) = &mut self.loading {
            load.edits.push(edit);
        }
    }
}

impl Edit {
    pub(super) fn new(id: &str, favorite: bool) -> Self {
        Self {
            id: id.to_owned(),
            favorite,
        }
    }

    fn apply(&self, ids: &mut Vec<String>) -> bool {
        let existing = ids.iter().position(|id| *id == self.id);
        match (existing, self.favorite) {
            (None, true) => ids.push(self.id.clone()),
            (Some(index), false) => {
                ids.remove(index);
            }
            _ => return false,
        }
        true
    }

    pub(super) fn persist(&self, machines: &mut Machines) -> bool {
        let mut ids = ordered(machines);
        if !self.apply(&mut ids) {
            return false;
        }
        if !self.favorite
            && let Some(record) = machines.get_mut(&self.id)
        {
            record.favorite_rank = None;
        }
        for (rank, id) in ids.into_iter().enumerate() {
            machines.entry(id).or_default().favorite_rank = Some(rank);
        }
        true
    }
}

pub(super) fn ordered(machines: &Machines) -> Vec<String> {
    let mut ranked: Vec<_> = machines
        .iter()
        .filter_map(|(id, record)| record.favorite_rank.map(|rank| (rank, id.clone())))
        .collect();
    ranked.sort_by_key(|(rank, _)| *rank);
    ranked.into_iter().map(|(_, id)| id).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::sync::mpsc;

    #[test]
    fn starring_during_a_profile_read_preserves_existing_favorites_and_their_order() {
        let (queue, mut commands) = mpsc::unbounded_channel();
        let mut favorites = MachineFavorites::default();
        let ticket = favorites.begin_load(&queue);
        let mut stored: Machines = serde_json::from_value(json!({
            "laptop": {"favoriteRank": 0},
            "desktop": {"favoriteRank": 1},
            "sandbox:laptop": {"favoriteRank": 2}
        }))
        .unwrap();
        let snapshot = ordered(&stored);

        for id in [
            "new",
            "laptop",
            "sandbox:laptop",
            "sandbox:laptop",
            "sandbox:new",
        ] {
            favorites.toggle_id(id);
        }
        let expected = ["laptop", "desktop", "new", "sandbox:new"];
        while let Ok(Command::Favorite(edit)) = commands.try_recv() {
            edit.persist(&mut stored);
        }
        assert_eq!(ordered(&stored), expected);
        favorites.finish_load(&ticket, snapshot);
        assert_eq!(favorites.ids, expected);
        assert!(commands.is_empty());
    }

    #[test]
    fn a_return_to_the_same_profile_ignores_both_superseded_reads() {
        let (first, _first_commands) = mpsc::unbounded_channel();
        let (second, _second_commands) = mpsc::unbounded_channel();
        let mut favorites = MachineFavorites::default();
        let old = favorites.begin_load(&first);
        let old_menu = Rc::downgrade(&favorites.scope);
        favorites.toggle_id("first");
        let other = favorites.begin_load(&second);
        assert!(favorites.ids.is_empty());
        favorites.toggle_id("second");
        let current = favorites.begin_load(&first);
        assert!(old_menu.upgrade().is_none());
        favorites.toggle_id("sandbox:current");

        favorites.finish_load(&old, vec!["stale".into()]);
        favorites.finish_load(&other, vec!["second".into()]);
        assert_eq!(favorites.ids, ["sandbox:current"]);
        favorites.finish_load(&current, vec!["first".into()]);
        assert_eq!(favorites.ids, ["first", "sandbox:current"]);
    }

    #[test]
    fn resets_during_load_do_not_restore_forgotten_ids_or_drop_later_edits() {
        let (queue, _commands) = mpsc::unbounded_channel();
        let mut favorites = MachineFavorites::default();
        let ticket = favorites.begin_load(&queue);
        favorites.toggle_id("current");
        favorites.forget(Some("old"));
        favorites.finish_load(&ticket, vec!["old".into(), "sandbox:old".into()]);
        assert_eq!(favorites.ids, ["sandbox:old", "current"]);
        favorites.forget(Some("current"));
        assert_eq!(favorites.ids, ["sandbox:old"]);

        let ticket = favorites.begin_load(&queue);
        favorites.toggle_id("before");
        favorites.forget(None);
        favorites.toggle_id("after");
        favorites.finish_load(&ticket, vec!["old".into()]);
        assert_eq!(favorites.ids, ["after"]);
    }
}
