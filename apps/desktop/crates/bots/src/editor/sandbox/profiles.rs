use super::{BotSandboxProfile, Editor, Result, Route};
use crate::search::Choice;
use anyhow::ensure;
use gpui::{Context, Task};
use gpui_kit_assets::IconName;
use std::collections::HashSet;

#[derive(Default)]
pub(in crate::editor) struct Profiles {
    items: Vec<BotSandboxProfile>,
    pub(in crate::editor) selected: Option<BotSandboxProfile>,
    pub(in crate::editor) loading: Option<Task<()>>,
    pub(in crate::editor) error: Option<String>,
}

impl Profiles {
    pub(in crate::editor) fn choices(&self) -> impl Iterator<Item = Choice> {
        self.items.iter().map(|profile| Choice {
            id: format!("sandbox:{}", profile.id),
            name: profile.name.clone(),
            machine: Some(
                profile
                    .unavailable
                    .clone()
                    .or_else(|| profile.detail.clone())
                    .unwrap_or_else(|| format!("New {}", profile.machine_noun)),
            ),
            icon: IconName::Box,
            mascot: None,
            enabled: true,
            checked: self.selected.as_ref() == Some(profile),
        })
    }

    pub(in crate::editor) fn can_save(&self) -> bool {
        self.selected.as_ref().is_none_or(|profile| {
            self.loading.is_none()
                && self.error.is_none()
                && profile.unavailable.is_none()
                && self.items.contains(profile)
        })
    }

    fn replace(&mut self, result: Result<Vec<BotSandboxProfile>>) {
        self.loading = None;
        self.items.clear();
        self.error = None;
        match result.and_then(validate) {
            Ok(items) => self.items = items,
            Err(error) => self.error = Some(error.to_string()),
        }
        if let Some(selected) = &mut self.selected {
            selected.unavailable = match self.items.iter().find(|p| p.id == selected.id) {
                Some(profile)
                    if selected.name == profile.name
                        && selected.detail == profile.detail
                        && selected.machine_noun == profile.machine_noun =>
                {
                    profile.unavailable.clone()
                }
                _ => Some("Choose a sandbox profile again.".into()),
            };
        }
    }
}

fn validate(items: Vec<BotSandboxProfile>) -> Result<Vec<BotSandboxProfile>> {
    let mut seen = HashSet::new();
    for profile in &items {
        ensure!(
            [&profile.id, &profile.name, &profile.machine_noun]
                .into_iter()
                .all(|text| !text.trim().is_empty() && !text.contains(char::is_control))
                && seen.insert(&profile.id),
            "The sandbox profiles couldn’t be verified."
        );
    }
    Ok(items)
}

impl Editor {
    fn supports_profiles(&self) -> bool {
        self.target.edited().is_none()
            && (self.destination.is_none() || self.peer_client().is_some())
    }

    pub(super) fn composer(&self) -> Result<Route> {
        ensure!(
            self.supports_profiles(),
            "Connect to this machine to use sandbox profiles."
        );
        let route = self.model_route()?;
        route.require_registered()?;
        Ok(route)
    }

    pub(in crate::editor) fn load_profiles(&mut self, cx: &mut Context<Self>) {
        if self.operation.is_some() || self.profiles.loading.is_some() {
            return;
        }
        let Some(bridge) = self.config.sandboxes.clone() else {
            return;
        };
        if !self.supports_profiles() {
            return;
        }
        let route = match self.composer() {
            Ok(route) => route,
            Err(error) => {
                self.profiles.replace(Err(error));
                cx.notify();
                return;
            }
        };
        self.profiles.loading = Some(desktop_ui::run(
            cx,
            async move {
                let profiles = bridge.profiles(route.verified().await?.clone()).await?;
                route.check()?;
                Ok(profiles)
            },
            |editor, result, cx| {
                editor.profiles.replace(result);
                if let (Some(menu), Some(current)) = (&editor.machine_menu, &editor.machine) {
                    menu.update(cx, |menu, cx| {
                        menu.replace(editor.machine_choices(current), cx)
                    });
                }
            },
        ));
        cx.notify();
    }

    pub(in crate::editor) fn select_profile(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.operation.is_some() {
            return;
        }
        let Some(profile) = self.profiles.items.iter().find(|item| item.id == id) else {
            return;
        };
        if let Err(error) = self.composer() {
            self.fail(error);
        } else {
            self.profiles.selected = Some(profile.clone());
            self.error = None;
        }
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile() -> BotSandboxProfile {
        BotSandboxProfile {
            id: "studio".into(),
            name: "Studio".into(),
            machine_noun: "sandbox".into(),
            detail: Some("Local".into()),
            unavailable: None,
        }
    }

    #[test]
    fn full_profiles_can_be_inspected_but_only_the_same_available_target_can_save() {
        let mut profiles = Profiles::default();
        let mut full = profile();
        full.unavailable = Some("No room".into());
        profiles.replace(Ok(vec![full.clone()]));
        let row = profiles.choices().next().unwrap();
        assert_eq!(row.id, "sandbox:studio");
        assert_eq!(row.machine.as_deref(), Some("No room"));
        assert!(row.enabled);
        assert!(profiles.can_save());

        profiles.selected = Some(full);
        assert!(!profiles.can_save());
        profiles.replace(Ok(vec![profile()]));
        assert!(profiles.can_save());
        let mut changed = profile();
        changed.detail = Some("Remote".into());
        profiles.replace(Ok(vec![changed]));
        assert!(!profiles.can_save());
        profiles.replace(Ok(vec![]));
        assert!(!profiles.can_save());
        assert!(profiles.selected.is_some());
    }

    #[test]
    fn ambiguous_profiles_cannot_replace_a_selection_or_disable_direct_destinations() {
        let mut profiles = Profiles {
            selected: Some(profile()),
            ..Default::default()
        };
        profiles.replace(Ok(vec![profile(), profile()]));
        assert!(profiles.error.is_some());
        assert_eq!(profiles.choices().count(), 0);
        assert!(!profiles.can_save());
        profiles.selected = None;
        assert!(profiles.can_save());
    }
}
