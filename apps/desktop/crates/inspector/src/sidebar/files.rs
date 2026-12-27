use super::{FileRoute, Inspector, InspectorEvent, Scope, Tab, Tree, TreeCallbacks, TreeKey};
use anyhow::Context as _;
use gpui::{App, Context, Entity, Window};
use std::rc::Rc;

pub struct InspectorFiles {
    key: TreeKey,
    tree: Entity<Tree>,
}

impl InspectorFiles {
    pub(super) fn restore(self, key: TreeKey) -> Option<Entity<Tree>> {
        (self.key == key).then_some(self.tree)
    }
}

impl Inspector {
    pub fn files_frame_ready(&self, window: &Window, cx: &App) -> anyhow::Result<bool> {
        let tree = self
            .tree
            .as_ref()
            .filter(|_| self.tab == Tab::Files)
            .context("The inspector is not showing the Files tree.")?;
        tree.read(cx).frame_ready(window)
    }

    pub fn observe_files_while(mut self, live: impl Fn(&App) -> bool + 'static) -> Self {
        self.file_observation = Rc::new(live);
        self
    }

    pub(super) fn poll_files(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(tree) = &self.tree
            && (self.file_observation)(cx)
            && tree.update(cx, |tree, cx| {
                tree.poll_files(self.files_changed, &self.file_observation, window, cx)
            })
        {
            self.files_changed = false;
        }
    }

    pub fn take_files(&mut self) -> Option<InspectorFiles> {
        let key = self
            .clients
            .tree_key(&self.workspace_id, &self.files_root)?;
        let tree = self.tree.take()?;
        self.tree_callbacks = TreeCallbacks::default();
        Some(InspectorFiles { key, tree })
    }

    pub fn hide_files(&mut self, cx: &mut Context<Self>) -> Option<InspectorFiles> {
        let files = self.take_files()?;
        files
            .tree
            .update(cx, |tree, _| tree.hide())
            .then_some(files)
    }

    pub(super) fn bind_tree(
        &mut self,
        tree: Entity<Tree>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let owner = cx.weak_entity();
        tree.update(cx, |tree, cx| {
            let id = cx.entity_id();
            tree.set_activation_guard(move |cx| {
                owner.upgrade().is_some_and(|owner| {
                    let inspector = owner.read(cx);
                    inspector.tab == Tab::Files
                        && inspector
                            .tree
                            .as_ref()
                            .is_some_and(|tree| tree.entity_id() == id)
                        && (inspector.active)(cx)
                })
            });
        });
        let routes = cx.subscribe_in(&tree, window, |this, tree, route: &FileRoute, win, cx| {
            tree.update(cx, |_, cx| {
                this.tree_callbacks.routes.dispatch(route, win, cx)
            });
        });
        let events = cx.subscribe(&tree, |this, _, event: &InspectorEvent, cx| {
            this.emit_scoped(Scope::Files, event.clone(), cx);
        });
        self.tree_callbacks._subscriptions = Some([routes, events]);
        self.tree = Some(tree);
    }
}
