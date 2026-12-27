use super::{Layout, Tree};
use desktop_core::ConnectionId;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

type ResourceKey<'a> = (Option<ConnectionId>, &'a Resource);
type Location<'a> = (&'a str, Option<&'a str>);

#[derive(Clone, Eq, Hash, PartialEq, Serialize, Deserialize)]
pub(crate) enum Resource {
    Session(Uuid),
    Terminal(String),
}

impl std::fmt::Debug for Resource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Session(_) => "Session",
            Self::Terminal(_) => "Terminal",
        })
    }
}

impl Resource {
    fn persistent(&self) -> bool {
        let Self::Terminal(key) = self else {
            return true;
        };
        let uuid = |part: &str| part.len() == 36 && Uuid::parse_str(part).is_ok();
        match key.split_once(':') {
            Some((session, pane)) => uuid(session) && uuid(pane),
            None => uuid(key),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
struct Link {
    resource: Resource,
    #[serde(skip_serializing_if = "Option::is_none")]
    checkout: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Bindings {
    project: String,
    created_at: String,
    local: BTreeMap<String, Link>,
    #[serde(skip)]
    transient: BTreeMap<String, (Option<ConnectionId>, Link)>,
}

impl Bindings {
    pub(crate) fn new(project: &str, created_at: &str) -> Self {
        Self {
            project: project.into(),
            created_at: created_at.into(),
            local: BTreeMap::new(),
            transient: BTreeMap::new(),
        }
    }

    pub(crate) fn add(
        &mut self,
        pane: &str,
        resource: Resource,
        checkout: Option<&str>,
        peer: Option<ConnectionId>,
    ) {
        let link = Link {
            resource,
            checkout: checkout.map(str::to_owned),
        };
        if peer.is_some() || !link.resource.persistent() {
            self.transient.insert(pane.into(), (peer, link));
        } else {
            self.local.insert(pane.into(), link);
        }
    }

    fn rows(&self) -> impl Iterator<Item = (&str, Option<ConnectionId>, &Link)> {
        self.local
            .iter()
            .map(|(id, link)| (id.as_str(), None, link))
            .chain(
                self.transient
                    .iter()
                    .map(|(id, (peer, link))| (id.as_str(), *peer, link)),
            )
    }

    fn unique(&self) -> HashMap<ResourceKey<'_>, Option<Location<'_>>> {
        let mut unique = HashMap::new();
        for (id, peer, link) in self.rows() {
            unique
                .entry((peer, &link.resource))
                .and_modify(|row| *row = None)
                .or_insert(Some((id, link.checkout.as_deref())));
        }
        unique
    }
}

impl Layout {
    pub(crate) fn bind_resources(
        &mut self,
        next: Option<Bindings>,
        live: &HashSet<&str>,
    ) -> Vec<(String, String)> {
        if self.bindings.as_deref() == next.as_ref() {
            return Vec::new();
        }
        let previous = std::mem::replace(&mut self.bindings, next.map(Box::new));
        let (Some(previous), Some(current)) = (previous, &self.bindings) else {
            return Vec::new();
        };
        if previous.project != current.project
            || previous.created_at != current.created_at
            || !previous.rows().any(|(id, _, _)| !live.contains(id))
        {
            return Vec::new();
        }

        let mut changes = Vec::new();
        let destinations = current.unique();
        for (resource, origin) in previous.unique() {
            let Some((old, checkout)) = origin else {
                continue;
            };
            let Some(Some((new, next_checkout))) = destinations.get(&resource).copied() else {
                continue;
            };
            if live.contains(old)
                || checkout != next_checkout
                || self.tabs.iter().any(|tab| tab.contains(new))
                || !self.tabs.iter().any(|tab| tab.contains(old))
            {
                continue;
            }
            changes.push((old.to_owned(), new.to_owned()));
        }
        for (old, new) in &changes {
            self.replace_leaf(old, new);
        }
        changes
    }

    pub(crate) fn replace_leaf(&mut self, old: &str, new: &str) {
        for tree in &mut self.tabs {
            if tree.replace_leaf(old, new) {
                break;
            }
        }
        let tab = self.tab_ids.remove(old).unwrap_or_else(|| old.to_owned());
        self.tab_ids.insert(new.into(), tab);
        if self.focus == old {
            self.focus = new.into();
        }
        if self.last_active.remove(old) {
            self.last_active.insert(new.into());
        }
        for card in &mut self.floating {
            if card.pane == old {
                card.pane = new.into();
            }
        }
    }
}

impl Tree {
    fn replace_leaf(&mut self, old: &str, new: &str) -> bool {
        match self {
            Self::Leaf(id) if id == old => {
                *id = new.into();
                true
            }
            Self::Leaf(_) => false,
            Self::Split { first, second, .. } => {
                first.replace_leaf(old, new) || second.replace_leaf(old, new)
            }
        }
    }
}
