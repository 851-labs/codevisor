use serde_json::Value;
use std::collections::HashSet;

const MAX_ITEMS: usize = 4096;
const MAX_ID_BYTES: usize = 4096;
const MAX_LIST_BYTES: usize = 256 * 1024;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Grouping,
    Flag,
    List,
    Order,
    Models,
}

impl Kind {
    pub(super) fn of(key: &str) -> Option<Self> {
        Some(match key {
            "sidebar.grouping" => Self::Grouping,
            "sidebar.rowDetail.pullRequest"
            | "sidebar.rowDetail.machine"
            | "sidebar.rowDetail.status"
            | "sidebar.rowDetail.project"
            | "sidebar.rowDetail.branch"
            | "sidebar.rowDetail.handle"
            | "sidebar.rowDetail.worktree" => Self::Flag,
            "sidebar.machineOrder" | "sidebar.projectOrder" => Self::Order,
            "sidebar.pinnedWorkspaces" | "sidebar.rowDetails" | "composer.favoriteProjects" => {
                Self::List
            }
            "composer.favoriteModels" => Self::Models,
            _ => return None,
        })
    }

    pub(super) fn accepts(self, value: &Value) -> bool {
        match self {
            Self::Grouping => matches!(value.as_str(), Some("flat" | "project" | "machine")),
            Self::Flag => value.is_boolean(),
            Self::List | Self::Order | Self::Models => value.as_array().is_some_and(|items| {
                items.len() <= MAX_ITEMS
                    && items.iter().all(|item| self.valid_item(item))
                    && serde_json::to_vec(items).is_ok_and(|json| json.len() <= MAX_LIST_BYTES)
            }),
        }
    }

    fn valid_item(self, item: &Value) -> bool {
        if self == Self::Models {
            return item.as_object().is_some_and(|fields| fields.len() == 2)
                && valid_id(&item["harnessID"])
                && valid_id(&item["modelValue"]);
        }
        valid_id(item)
    }
}

fn valid_id(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|id| (1..=MAX_ID_BYTES).contains(&id.len()))
}

pub(super) fn merge_members(current: &[Value], before: &[Value], after: &[Value]) -> Vec<Value> {
    let previous: HashSet<_> = before.iter().collect();
    let selected: HashSet<_> = after.iter().collect();
    let mut present: HashSet<_> = current.iter().collect();
    let keep = |item: &&Value| !previous.contains(item) || selected.contains(item);
    current
        .iter()
        .filter(keep)
        .chain(
            after
                .iter()
                .filter(|item| !previous.contains(item) && present.insert(*item)),
        )
        .cloned()
        .collect()
}

pub(super) fn merge_order(current: &[Value], before: &[Value], after: &[Value]) -> Vec<Value> {
    let previous: HashSet<_> = before.iter().collect();
    let mut seen = HashSet::new();
    let additions = after.iter().filter(|item| !previous.contains(item));
    let mut result: Vec<_> = current
        .iter()
        .chain(additions)
        .filter(|item| seen.insert(*item))
        .collect();

    let mut requested: Vec<_> = after.iter().filter(|item| seen.remove(*item)).collect();
    let mut shown: HashSet<_> = requested.iter().copied().collect();
    let mut original = before.iter().filter(|item| shown.remove(*item));
    requested.retain(|item| original.next() != Some(*item));

    let moved: HashSet<_> = requested.iter().copied().collect();
    let mut ordered = requested.into_iter();
    for item in &mut result {
        if moved.contains(*item)
            && let Some(next) = ordered.next()
        {
            *item = next;
        }
    }
    result.into_iter().cloned().collect()
}
