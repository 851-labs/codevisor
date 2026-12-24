use super::Id;
use std::collections::{HashMap, HashSet};

fn shared_machine(key: &str) -> Option<&str> {
    key.strip_prefix("machine:")
        .or_else(|| key.starts_with("sandbox-profile:").then_some(key))
}

pub(in crate::desk) fn shared_machines(keys: &[String]) -> impl Iterator<Item = &str> {
    let mut seen = HashSet::new();
    keys.iter()
        .filter_map(|key| shared_machine(key))
        .filter(move |key| seen.insert(*key))
}

pub(in crate::desk) fn apply_machines(order: &mut Vec<String>, shared: Vec<String>) {
    order.retain(|key| shared_machine(key).is_none());
    let mut seen = HashSet::new();
    for id in &shared {
        if !seen.insert(id) {
            continue;
        }
        if id.starts_with("sandbox-profile:") {
            order.push(id.clone());
        } else {
            order.push(format!("machine:{id}"));
        }
    }
}

pub(super) fn project_id(key: &str) -> &str {
    key.strip_prefix("project|")
        .and_then(|id| id.rsplit_once('|'))
        .map_or(key, |(_, id)| id)
}

pub(in crate::desk) fn shared_projects<'a>(
    keys: impl Iterator<Item = &'a str>,
) -> impl Iterator<Item = &'a str> {
    let mut seen = HashSet::new();
    keys.map(project_id).filter(move |key| seen.insert(*key))
}

pub(in crate::desk) fn apply_projects(order: &mut Vec<String>, shared: Vec<String>) {
    let projects = order
        .iter()
        .filter_map(|entry| entry.strip_prefix("project:"));
    if shared_projects(projects).eq(shared.iter().map(String::as_str)) {
        return;
    }

    let mut known: HashMap<String, Vec<String>> = HashMap::new();
    order.retain(|key| {
        let Some(project) = key.strip_prefix("project:") else {
            return true;
        };
        known
            .entry(project_id(project).to_owned())
            .or_default()
            .push(key.clone());
        false
    });
    for id in shared {
        if let Some(keys) = known.remove(&id) {
            order.extend(keys);
        } else {
            order.push(format!("project:{id}"));
        }
    }
}

pub(super) fn reorder(saved: &mut Vec<String>, shown: &[Id]) {
    let keys: Vec<_> = shown.iter().map(Id::key).collect();
    for (key, group) in keys.iter().zip(shown) {
        if saved.contains(key) {
            continue;
        }
        let previous = group.previous_order_key();
        if let Some(existing) = saved.iter_mut().find(|old| **old == previous) {
            existing.clone_from(key);
        } else {
            saved.push(key.clone());
        }
    }
    let visible: HashSet<_> = keys.iter().collect();
    for (slot, key) in saved.iter_mut().filter(|s| visible.contains(*s)).zip(&keys) {
        slot.clone_from(key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn machine_order_sync_keeps_profile_keys_intact_and_preserves_hidden_slots_on_drag() {
        let mut order = vec!["project:repo|app".into()];
        apply_machines(
            &mut order,
            vec![
                "mac".into(),
                "sandbox-profile:offline".into(),
                "hidden".into(),
                "sandbox-profile:studio".into(),
            ],
        );
        reorder(
            &mut order,
            &[
                Id::SandboxProfile("studio".into()),
                Id::Machine("mac".into()),
            ],
        );
        assert_eq!(
            order,
            [
                "project:repo|app",
                "sandbox-profile:studio",
                "sandbox-profile:offline",
                "machine:hidden",
                "machine:mac",
            ]
        );
        assert_eq!(
            shared_machines(&order).collect::<Vec<_>>(),
            [
                "sandbox-profile:studio",
                "sandbox-profile:offline",
                "hidden",
                "mac"
            ]
        );
        apply_machines(&mut order, Vec::new());
        assert_eq!(order, ["project:repo|app"]);
    }

    #[test]
    fn local_order_keeps_identical_project_ids_distinct_and_preserves_hidden_groups() {
        let linux = Id::Project("project|linux|abc".into());
        let mac = Id::Project("project|mac|abc".into());
        let repo = Id::Project("repo|org/repo".into());
        let mut order = vec!["project:abc".into(), "project:closed".into(), repo.key()];
        reorder(&mut order, &[mac.clone(), repo.clone(), linux.clone()]);
        assert_eq!(
            order,
            [mac.key(), "project:closed".into(), repo.key(), linux.key()]
        );
        let shared = shared_projects(order.iter().filter_map(|s| s.strip_prefix("project:")))
            .map(str::to_string)
            .collect::<Vec<_>>();
        assert_eq!(shared, ["abc", "closed", "repo|org/repo"]);
        let expected = order.clone();
        apply_projects(&mut order, shared);
        assert_eq!(order, expected);
        apply_projects(&mut order, vec!["repo|org/repo".into(), "abc".into()]);
        assert_eq!(order, [repo.key(), mac.key(), linux.key()]);
        reorder(&mut order, &[linux.clone(), mac.clone(), repo.clone()]);
        assert_eq!(order, [linux.key(), mac.key(), repo.key()]);
    }
}
