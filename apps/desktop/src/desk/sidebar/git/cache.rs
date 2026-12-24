use super::{GitState, Target};
use crate::profile::{RowDetail, ServerState};
use desktop_core::navigation::{Git, PullRequest};
use std::{
    borrow::Cow,
    time::{Duration, Instant},
};

pub(super) const CONCURRENCY: usize = 2;
const BRANCH_TTL: Duration = Duration::from_secs(60);
const PR_TTL: Duration = Duration::from_secs(180);

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct Details {
    pub branch: bool,
    pub pull_request: bool,
}

#[derive(Default)]
pub(in crate::desk::sidebar) struct RowGit<'a> {
    pub branch: Option<Cow<'a, str>>,
    pub pull_request: Option<&'a PullRequest>,
}

#[derive(Default)]
pub(super) struct Cached {
    git: Git,
    branch_until: Option<Instant>,
    pr_until: Option<Instant>,
}

impl Details {
    pub fn requested(settings: &ServerState) -> Self {
        Self {
            branch: settings.row_details.contains(&RowDetail::Branch),
            pull_request: settings.row_details.contains(&RowDetail::PullRequest),
        }
    }

    pub fn any(self) -> bool {
        self.branch || self.pull_request
    }

    pub fn row(self, git: &Git) -> RowGit<'_> {
        RowGit {
            branch: if self.branch { git.head() } else { None },
            pull_request: git.pull_request.as_ref().filter(|_| self.pull_request),
        }
    }
}

impl Cached {
    pub fn record(&mut self, request: Details, git: Git, now: Instant) {
        if request.branch {
            if self.branch_until.is_some() && self.git.branch != git.branch {
                self.git.pull_request = None;
                self.pr_until = None;
            }
            self.git.branch = git.branch;
            self.branch_until = Some(now + BRANCH_TTL);
        }
        if request.pull_request {
            self.git.pull_request = git.pull_request;
            self.pr_until = Some(now + PR_TTL);
        }
    }

    pub fn next(&self, wanted: Details, now: Instant) -> Option<Instant> {
        if self.missing(wanted, now).any() {
            return Some(now);
        }
        self.branch_until
            .filter(|_| wanted.branch)
            .into_iter()
            .chain(self.pr_until.filter(|_| wanted.pull_request))
            .min()
    }

    pub fn current(&self, now: Instant) -> bool {
        self.branch_until.is_some_and(|end| now < end) || self.pr_until.is_some_and(|end| now < end)
    }

    fn missing(&self, wanted: Details, now: Instant) -> Details {
        Details {
            branch: wanted.branch && self.branch_until.is_none_or(|end| now >= end),
            pull_request: wanted.pull_request && self.pr_until.is_none_or(|end| now >= end),
        }
    }

    pub fn row(&self, wanted: Details, now: Instant) -> RowGit<'_> {
        let missing = self.missing(wanted, now);
        Details {
            branch: wanted.branch && !missing.branch,
            pull_request: wanted.pull_request && !missing.pull_request,
        }
        .row(&self.git)
    }
}

impl GitState {
    fn due(&self, key: &Target, wanted: Details, now: Instant) -> Option<Details> {
        if self.pending.borrow().contains_key(key) {
            return None;
        }
        let missing = self
            .cache
            .get(key)
            .map_or(wanted, |item| item.missing(wanted, now));
        missing.any().then_some(missing)
    }

    pub(super) fn plan(&self, wanted: Details, now: Instant) -> Vec<(Target, Details)> {
        self.visible
            .borrow()
            .iter()
            .filter_map(|key| {
                self.due(key, wanted, now)
                    .map(|request| (key.clone(), request))
            })
            .take(CONCURRENCY.saturating_sub(self.pending.borrow().len()))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const BOTH: Details = Details {
        branch: true,
        pull_request: true,
    };
    const BRANCH: Details = Details {
        branch: true,
        pull_request: false,
    };
    const PR: Details = Details {
        branch: false,
        pull_request: true,
    };

    #[test]
    fn successful_and_empty_lookups_are_reused_until_their_independent_deadlines() {
        let start = Instant::now();
        let mut cache = Cached::default();
        cache.record(BOTH, Git::default(), start);
        assert_eq!(
            cache.next(BOTH, start),
            Some(start + Duration::from_secs(60))
        );
        assert_eq!(
            cache.missing(BOTH, start + Duration::from_secs(59)),
            Details::default()
        );
        assert_eq!(cache.missing(BOTH, start + Duration::from_secs(60)), BRANCH);
        assert!(!cache.missing(PR, start + Duration::from_secs(179)).any());
        assert_eq!(cache.missing(PR, start + Duration::from_secs(180)), PR);
        assert!(!cache.current(start + Duration::from_secs(180)));

        let git = serde_json::from_value(json!({
            "branch":"first", "pullRequest":{"number":7, "state":"merged"}
        }))
        .unwrap();
        cache.record(BOTH, git, start);
        let before = cache.row(BOTH, start + Duration::from_secs(59));
        assert_eq!(before.branch.as_deref(), Some("first"));
        assert_eq!(before.pull_request.unwrap().number, 7);
        let after = cache.row(BOTH, start + Duration::from_secs(60));
        assert!(after.branch.is_none());
        assert_eq!(after.pull_request.unwrap().number, 7);
        assert!(
            cache
                .row(PR, start + Duration::from_secs(180))
                .pull_request
                .is_none()
        );
    }

    #[test]
    fn a_branch_change_discards_a_still_fresh_pr_but_an_unchanged_head_reuses_it() {
        let start = Instant::now();
        let mut cache = Cached::default();
        let git = serde_json::from_value(json!({
            "branch":"first", "pullRequest":{"number":7, "state":"open"}
        }))
        .unwrap();
        cache.record(BOTH, git, start);
        let next = start + Duration::from_secs(60);
        cache.record(BRANCH, Git::from(json!({"branch":"first"})), next);
        assert!(!cache.missing(BOTH, next).any());
        assert_eq!(cache.row(PR, next).pull_request.unwrap().number, 7);
        let changed = next + Duration::from_secs(60);
        cache.record(BRANCH, Git::from(json!({"branch":"second"})), changed);
        assert_eq!(cache.missing(BOTH, changed), PR);
        let row = cache.row(BOTH, changed);
        assert_eq!(row.branch.as_deref(), Some("second"));
        assert!(row.pull_request.is_none());
    }
}
