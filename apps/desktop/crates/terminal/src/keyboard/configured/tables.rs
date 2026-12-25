use super::{Action, Bindings, KeySet, prefers_text};
use crate::keyboard::Keyboard;
use gpui::KeyDownEvent;
use std::sync::Arc;

const MAX_ACTIVE: usize = 8;

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Table {
    Push { name: Arc<str>, once: bool },
    Pop,
    Clear,
}

impl Table {
    pub(super) fn valid_name(name: &str) -> bool {
        !name.trim().is_empty() && !name.contains(['=', '/', '+', '>'])
    }
}

#[derive(Default)]
pub(in crate::keyboard) struct Tables(Vec<Active>);

struct Active {
    name: Arc<str>,
    once: bool,
}

impl Tables {
    pub(super) fn can_run(&self, op: &Table, bindings: &Bindings) -> bool {
        match op {
            Table::Push { name, .. } => {
                self.0.len() < MAX_ACTIVE
                    && self.0.last().is_none_or(|current| current.name != *name)
                    && bindings.tables.contains_key(name)
            }
            Table::Pop | Table::Clear => !self.0.is_empty(),
        }
    }

    pub(super) fn run(&mut self, op: Table, bindings: &Bindings) {
        if !self.can_run(&op, bindings) {
            return;
        }
        match op {
            Table::Push { name, once } => self.0.push(Active { name, once }),
            Table::Pop => {
                self.0.pop();
            }
            Table::Clear => self.0.clear(),
        }
    }

    fn active<'a>(&self, bindings: &'a Bindings) -> impl Iterator<Item = &'a KeySet> {
        self.0
            .iter()
            .rev()
            .filter_map(|table| bindings.tables.get(&table.name))
    }

    fn ignores_unmatched(&self, bindings: &Bindings) -> bool {
        self.active(bindings)
            .chain([&bindings.root])
            .find_map(|table| {
                table
                    .shortcuts
                    .get(&gpui::Modifiers::none())?
                    .get("catch_all")
            })
            .is_some_and(|binding| binding.action.ignores())
    }

    pub(super) fn resolve<'a>(
        &mut self,
        bindings: &'a Bindings,
        sequence: Option<&'a KeySet>,
        event: &KeyDownEvent,
        selected: bool,
        writable: bool,
    ) -> Option<&'a Action> {
        if prefers_text(event) {
            return None;
        }
        let key = &event.keystroke;
        if let Some(next) = sequence {
            return match next.lookup(key) {
                Some(binding) => binding
                    .available(selected, writable, self, bindings)
                    .then_some(&binding.action),
                None if self.ignores_unmatched(bindings) => Some(&Action::Ignore),
                None => None,
            };
        }
        let hit = self
            .active(bindings)
            .enumerate()
            .find_map(|(index, set)| set.lookup(key).map(|binding| (index, binding)));
        let binding = if let Some((index, binding)) = hit {
            if index == 0 && self.0.last().is_some_and(|t| t.once) {
                self.0.pop();
            }
            Some(binding)
        } else {
            bindings.root.lookup(key)
        };
        match binding {
            Some(binding) if binding.available(selected, writable, self, bindings) => {
                Some(&binding.action)
            }
            _ if bindings.cleared => Some(&Action::Unbind),
            _ => None,
        }
    }
}

impl Keyboard {
    pub(crate) fn reset_bindings(&mut self) {
        self.cancel_sequence();
        self.tables.0.clear();
    }

    pub(crate) fn lose_focus(&mut self) {
        *self = Self {
            tables: std::mem::take(&mut self.tables),
            ..Self::default()
        };
    }
}
