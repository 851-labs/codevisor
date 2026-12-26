use super::{Owner, Worktree};
use crate::{profile::Preferences, shell::Shell};
use gpui::Context;
use gpui_component::{Disableable, button::Button};

#[derive(Clone, Copy)]
enum Selection {
    Connect,
    Focus,
    Forget,
}

impl Preferences {
    fn local_selection(&mut self, owner: &Owner, selection: Selection) -> bool {
        match selection {
            Selection::Connect if owner.is_packaged() => {
                if self.packaged_server.as_ref() == Some(owner) && self.last_server.is_none() {
                    return false;
                }
                self.packaged_server = Some(owner.clone());
                self.last_server = None;
            }
            Selection::Forget
                if owner.is_packaged() && self.packaged_server.as_ref() == Some(owner) =>
            {
                self.packaged_server = None;
            }
            Selection::Focus if self.packaged_server.is_some() => {
                let Some(origin) = owner.direct_origin() else {
                    return false;
                };
                self.packaged_server = None;
                self.last_server = Some(origin.to_owned());
            }
            _ => return false,
        }
        true
    }
}

impl Shell {
    fn update_local_selection(&self, owner: &Owner, selection: Selection, cx: &mut Context<Self>) {
        self.profile.update(cx, |profile, _| {
            if profile.preferences.local_selection(owner, selection) {
                profile.save();
            }
        });
    }

    pub(in crate::shell::connections) fn remember_local_selection(&self, cx: &mut Context<Self>) {
        let Some(index) = self.current else { return };
        if self.profile.read(cx).preferences.packaged_server.is_none() {
            return;
        }
        let owner = self.desks[index].desk.read(cx).owner().clone();
        self.update_local_selection(&owner, Selection::Focus, cx);
    }

    pub(in crate::shell::connections) fn remember_packaged(
        &self,
        machine: &desktop_core::navigation::Machine,
        cx: &mut Context<Self>,
    ) {
        let owner = Owner::new(machine, super::Route::Packaged);
        self.update_local_selection(&owner, Selection::Connect, cx);
    }

    pub(in crate::shell::connections) fn forget_packaged(
        &self,
        owner: &Owner,
        cx: &mut Context<Self>,
    ) {
        self.update_local_selection(owner, Selection::Forget, cx);
    }

    pub(in crate::shell) fn show_local_button(&self, tree: &Worktree, cx: &Context<Self>) -> bool {
        !tree.is_packaged()
            || !self
                .desks
                .iter()
                .any(|server| server.desk.read(cx).owner().is_packaged())
    }

    pub(in crate::shell) fn packaged_choice(
        &self,
        desk: Option<&gpui::Entity<crate::desk::Desk>>,
        cx: &Context<Self>,
    ) -> Option<Button> {
        if !self.worktree.as_ref().is_some_and(Worktree::is_packaged) {
            return None;
        }
        let saved = self.profile.read(cx).preferences.packaged_server.as_ref();
        let owner = match desk {
            Some(desk) => desk.read(cx).owner(),
            None => saved?,
        };
        if !owner.is_packaged() {
            return None;
        }
        let (label, hint, action) = if saved == Some(owner) {
            (
                "Forget",
                "Stop opening this server automatically and keep your projects and chats",
                Selection::Forget,
            )
        } else {
            (
                "Remember",
                "Open this server automatically next time",
                Selection::Connect,
            )
        };
        let owner = owner.clone();
        let connection = desk.map(|desk| desk.entity_id());
        Some(
            Button::new("save-local")
                .label(label)
                .tooltip(hint)
                .disabled(self.connecting.is_some())
                .on_click(cx.listener(move |this, _, _, cx| {
                    if this.connecting.is_some() || this.resetting {
                        return;
                    }
                    if let Some(id) = connection
                        && !this.desks.iter().any(|server| {
                            server.desk.entity_id() == id && server.desk.read(cx).owner() == &owner
                        })
                    {
                        return;
                    }
                    this.update_local_selection(&owner, action, cx);
                    cx.notify();
                })),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::sidebar::Route;

    fn owner(route: Route) -> Owner {
        serde_json::from_value(serde_json::json!({"server":"test","instance":"one","route":route}))
            .unwrap()
    }

    #[test]
    fn returning_to_an_open_server_does_not_reverse_forget() {
        let local = owner(Route::Packaged);
        let mut prefs = Preferences::default();
        assert!(prefs.local_selection(&local, Selection::Connect));
        let other: Owner = serde_json::from_value(serde_json::json!({
            "server":"test","instance":"replaced","route":Route::Packaged
        }))
        .unwrap();
        assert!(!prefs.local_selection(&other, Selection::Forget));
        assert_eq!(prefs.packaged_server.as_ref(), Some(&local));
        assert!(prefs.local_selection(&local, Selection::Forget));
        assert!(!prefs.local_selection(&local, Selection::Focus));
        assert_eq!(prefs.packaged_server, None);
        assert!(prefs.local_selection(&local, Selection::Connect));
        assert!(!prefs.local_selection(&local, Selection::Focus));
        assert_eq!(prefs.packaged_server, Some(local));
    }

    #[test]
    fn only_the_packaged_installation_replaces_the_remembered_direct_origin() {
        let saved = "https://existing.example";
        let mut prefs = Preferences::default();
        prefs.last_server = Some(saved.into());
        let local = owner(Route::Packaged);
        assert!(prefs.local_selection(&local, Selection::Connect));
        assert_eq!(prefs.last_server, None);
        assert_eq!(prefs.packaged_server.as_ref(), Some(&local));
        assert!(!prefs.local_selection(&local, Selection::Connect));
        assert!(!prefs.local_selection(&owner(Route::Development), Selection::Focus));
        assert!(!prefs.local_selection(
            &owner(Route::Relay {
                account: "account".into(),
                device: "device".into()
            }),
            Selection::Focus
        ));
        let json = serde_json::to_string(&prefs).unwrap();
        assert!(!json.contains("127.0.0.1"));
        let mut restored: Preferences = serde_json::from_str(&json).unwrap();
        assert_eq!(restored.packaged_server, Some(local));
        assert!(restored.local_selection(&owner(Route::Direct(saved.into())), Selection::Focus));
        assert_eq!(restored.last_server.as_deref(), Some(saved));
        assert_eq!(restored.packaged_server, None);
    }
}
