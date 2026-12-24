use super::{Builder, Disclosure, Kind, Row, Turn, section_name};
use crate::group::{self, Step};
use std::sync::Arc;

#[cfg(test)]
mod tests;

#[derive(Debug, Eq, PartialEq)]
pub(crate) struct EarlierHistory {
    pub key: String,
    pub recent: String,
}

impl Builder<'_> {
    pub(super) fn worked_steps(&mut self, name: &str, steps: &[Step<'_>]) {
        let (earlier, recent) = steps.split_at(group::hidden_count(steps));
        if earlier.is_empty() {
            return self.append_steps(recent);
        }

        let key = format!("{name}:history");
        let id = self.turn.row_id(&key);
        if !self.disclosure.tools.contains(&id) {
            self.push(Kind::EarlierSteps(earlier.len()), &key, 0);
            return self.append_steps(recent);
        }

        let start = self.rows.len();
        self.append_steps(earlier);
        let first_recent = self.rows.len();
        self.append_steps(recent);
        let history = Arc::new(EarlierHistory {
            key: id,
            recent: self.rows[first_recent].id.clone(),
        });
        for row in &mut self.rows[start..] {
            row.earlier_history = Some(history.clone());
        }
    }

    fn append_steps(&mut self, steps: &[Step<'_>]) {
        for step in steps {
            match step {
                Step::Text(key) => self.block(key, 0),
                Step::Standalone(key) => {
                    self.block(key, 0);
                    self.children(key, 1);
                }
                Step::Tools(keys) => self.group(keys),
            }
        }
    }
}

impl Disclosure {
    pub(crate) fn finish_live_work(&mut self, turn: &Turn) {
        let section = section_name(turn.split_by_plan());
        self.sections.remove(&turn.row_id(section));
    }

    pub(crate) fn collapse(&mut self, history: &EarlierHistory) -> bool {
        self.tools.remove(&history.key)
    }

    pub(crate) fn toggle(&mut self, row: &Row) -> bool {
        match row.kind {
            Kind::Header {
                expandable: true,
                expanded,
                ..
            } => {
                self.sections.insert(row.id.clone(), !expanded);
            }
            Kind::EarlierSteps(_) => return self.tools.insert(row.id.clone()),
            Kind::Group { .. } | Kind::Block(_) => {
                if !self.tools.remove(&row.id) {
                    self.tools.insert(row.id.clone());
                }
            }
            _ => return false,
        }
        true
    }
}
