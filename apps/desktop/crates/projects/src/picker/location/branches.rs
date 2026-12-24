use std::collections::HashSet;

use anyhow::{Context as _, Result, ensure};
use futures_util::{StreamExt, stream};

use crate::{
    catalog::Project,
    menu::Matches,
    routes::ProjectRoutes,
    setup::{self, Base, Branch},
};

pub(super) struct Listing {
    pub branches: Vec<Branch>,
    pub error: Option<String>,
}

impl Listing {
    pub async fn load(routes: &ProjectRoutes, projects: Vec<Project>) -> Result<Self> {
        let results = stream::iter(projects)
            .map(|project| async move {
                ensure!(project.verified_checkout(), "The checkout is unavailable.");
                let machine = project.machine().context("Missing checkout machine.")?;
                let client = routes.verified(machine).await?;
                let branches = setup::branches(client, &project.id).await?;
                routes.checked(machine)?;
                Ok(branches)
            })
            .buffered(4)
            .collect::<Vec<_>>()
            .await;
        Self::merge(results)
    }

    fn merge(results: Vec<Result<Vec<Branch>>>) -> Result<Self> {
        let mut branches = Vec::new();
        let mut error = None;
        for result in results {
            match result {
                Ok(mut listed) => {
                    if !branches.is_empty() {
                        for branch in &mut listed {
                            branch.is_default = false;
                        }
                    }
                    branches.extend(listed);
                }
                Err(err) if error.is_none() => error = Some(err),
                Err(_) => {}
            }
        }
        if branches.is_empty()
            && let Some(err) = error
        {
            return Err(err);
        }
        Ok(Self {
            branches,
            error: error.map(|e| e.to_string()),
        })
    }
}

#[derive(Default)]
pub(super) struct Branches {
    pub rows: Vec<Choice>,
    pub matches: Matches,
}

pub(super) struct Choice {
    pub base: Base,
    pub selected: bool,
    pub note: Option<&'static str>,
}

impl Branches {
    pub fn new(listed: Vec<Branch>, current: &Base, query: &str) -> Self {
        let mut seen = HashSet::new();
        let mut rows: Vec<_> = listed
            .into_iter()
            .filter(|branch| {
                !branch.base.remote.trim().is_empty() && !branch.base.branch.trim().is_empty()
            })
            .filter(|branch| seen.insert(branch.base.clone()))
            .map(|branch| Choice {
                selected: &branch.base == current,
                base: branch.base,
                note: branch.is_default.then_some("Default"),
            })
            .collect();
        if !seen.contains(current) {
            rows.insert(
                0,
                Choice {
                    selected: true,
                    base: current.clone(),
                    note: Some("Unavailable"),
                },
            );
        }
        let keys = rows
            .iter()
            .map(|choice| format!("Remote branches {}", choice.base.display()));
        let matches = Matches::new(keys, query).with_footer();
        Self { rows, matches }
    }

    pub fn failed(query: &str) -> Self {
        Self {
            rows: Vec::new(),
            matches: Matches::new([], query).with_footer(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::menu::{Move, Target};
    use serde_json::json;

    #[test]
    fn partial_branch_lists_keep_the_first_default_and_first_error_in_checkout_order() {
        let branches = |name| {
            serde_json::from_value(json!([
                {"remote":"origin", "branch":name, "isDefault":true},
                {"remote":"origin", "branch":"release", "isDefault":false}
            ]))
            .unwrap()
        };
        let listing = Listing::merge(vec![
            Err(anyhow::anyhow!("Missing checkout")),
            Ok(Vec::new()),
            Ok(branches("main")),
            Err(anyhow::anyhow!("Network error")),
            Ok(branches("trunk")),
        ])
        .unwrap();
        assert_eq!(listing.error.as_deref(), Some("Missing checkout"));
        let current = Base {
            remote: "origin".into(),
            branch: "trunk".into(),
        };
        let choices = Branches::new(listing.branches, &current, "");
        assert_eq!(choices.rows.len(), 3);
        assert_eq!(choices.rows[0].note, Some("Default"));
        assert_eq!(choices.rows[1].base.display(), "origin/release");
        assert!(choices.rows[2].selected);
        assert_eq!(choices.rows[2].note, None);
        assert!(Listing::merge(vec![Err(anyhow::anyhow!("Offline"))]).is_err());
    }

    #[test]
    fn branches_keep_the_unavailable_base_searchable_and_deduplicate_by_remote_and_branch() {
        let current = Base {
            remote: "origin".into(),
            branch: "main".into(),
        };
        let listed = serde_json::from_value(json!([
            {"remote":"origin","branch":"release/v2","isDefault":true},
            {"remote":"upstream","branch":"release/v2","isDefault":false},
            {"remote":"origin","branch":"release/v2","isDefault":false}
        ]))
        .unwrap();
        let mut branches = Branches::new(listed, &current, "");
        assert_eq!(branches.rows.len(), 3);
        assert_eq!(branches.rows[0].note, Some("Unavailable"));
        assert!(branches.rows[0].selected);
        assert_eq!(branches.rows[1].note, Some("Default"));
        assert_eq!(branches.matches.target(), None);
        branches.matches.filter("upstream release");
        let selected = &branches.rows[branches.matches.active().unwrap()];
        assert_eq!(selected.base.display(), "upstream/release/v2");
        branches.matches.navigate(Move::Down);
        assert_eq!(branches.matches.target(), Some(Target::Footer));
        branches.matches.filter("missing");
        assert_eq!(branches.matches.target(), Some(Target::Footer));
        branches.matches.filter("main");
        assert_eq!(branches.matches.active(), Some(0));
    }

    #[test]
    fn an_available_base_is_checked_once_and_retry_is_reachable_on_failure() {
        let listed = serde_json::from_value(json!([
            {"remote":"origin","branch":"main","isDefault":true}
        ]))
        .unwrap();
        let current = Base {
            remote: "origin".into(),
            branch: "main".into(),
        };
        let branches = Branches::new(listed, &current, "");
        assert_eq!(branches.rows.len(), 1);
        assert!(branches.rows[0].selected);
        assert_eq!(branches.rows[0].note, Some("Default"));
        let mut failed = Branches::failed("");
        failed.matches.navigate(Move::Down);
        assert_eq!(failed.matches.target(), Some(Target::Footer));
    }
}
