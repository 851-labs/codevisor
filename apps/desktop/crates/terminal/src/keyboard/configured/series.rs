use std::sync::Arc;

use super::{Action, MAX_BINDING_BYTES};

const MAX_ACTIONS: usize = 32;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Series {
    actions: Vec<Action>,
    forward: bool,
}

impl Action {
    pub(super) fn unconsumed(self) -> Self {
        Self::Series(Arc::new(Series {
            actions: vec![self],
            forward: true,
        }))
    }

    pub(super) fn actions(&self) -> &[Self] {
        match self {
            Self::Series(series) => &series.actions,
            _ => std::slice::from_ref(self),
        }
    }

    pub(super) fn forwards(&self) -> bool {
        matches!(self, Self::Series(s) if s.forward && !s.actions.contains(&Self::Ignore))
    }

    pub(super) fn ignores(&self) -> bool {
        self.actions().contains(&Self::Ignore)
    }

    pub(super) fn append(&mut self, action: Self) -> bool {
        if matches!(action, Self::Unbind | Self::Sequence(_) | Self::Series(_))
            || self.actions().len() >= MAX_ACTIONS
        {
            return false;
        }
        let bytes = self
            .actions()
            .iter()
            .chain([&action])
            .map(|op| match op {
                Self::Send(text) => text.len(),
                Self::Table(super::Table::Push { name, .. }) => name.len(),
                _ => 0,
            })
            .sum::<usize>();
        if bytes > MAX_BINDING_BYTES {
            return false;
        }
        match self {
            Self::Series(series) => Arc::make_mut(series).actions.push(action),
            leaf => {
                let first = std::mem::replace(leaf, Self::Ignore);
                *leaf = Self::Series(Arc::new(Series {
                    actions: vec![first, action],
                    forward: false,
                }));
            }
        }
        true
    }

    pub(super) fn into_actions(self) -> Vec<Self> {
        let Self::Series(series) = self else {
            return vec![self];
        };
        let mut steps = Vec::with_capacity(series.actions.len());
        for action in Arc::unwrap_or_clone(series).actions {
            if let Self::Send(text) = &action
                && let Some(Self::Send(previous)) = steps.last_mut()
            {
                previous.push_str(text);
            } else {
                steps.push(action);
            }
        }
        steps
    }
}
