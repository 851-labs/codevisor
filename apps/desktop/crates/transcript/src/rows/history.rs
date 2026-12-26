use super::{Builder, Disclosure, Key, Kind, Row, Turn, group_key, section_name};
use crate::{
    group::{self, Step, Work},
    tool::Tool,
};
use std::sync::Arc;

#[cfg(test)]
mod tests;

#[derive(Debug, Eq, PartialEq)]
pub(crate) struct EarlierHistory {
    pub key: String,
    pub recent: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum TimelinePart {
    Commentary,
    Thinking,
    Icon,
    Detail { first: bool },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct TimelineMarks {
    pub part: TimelinePart,
    pub rail_above: bool,
    pub rail_below: bool,
    pub ends_line: bool,
}

impl TimelineMarks {
    fn apply(rows: &mut [Row]) {
        let Some(last) = rows.iter().rposition(|row| row.depth == 0) else {
            return;
        };
        let mut first_detail = false;
        for index in 0..rows.len() {
            let ends_line = rows.get(index + 1).is_none_or(|next| next.depth == 0);
            let row = &mut rows[index];
            let part = if row.depth > 0 {
                TimelinePart::Detail {
                    first: first_detail,
                }
            } else if row.is_commentary() {
                TimelinePart::Commentary
            } else if row.kind == Kind::Activity {
                TimelinePart::Thinking
            } else {
                TimelinePart::Icon
            };
            row.timeline = Some(Self {
                part,
                rail_above: index > 0 && index <= last,
                rail_below: index < last,
                ends_line,
            });
            if index > 0 {
                row.gap = 0.;
            }
            first_detail = row.depth == 0;
        }
    }
}

impl Turn {
    pub(crate) fn worked_cursor(&self, implementation: bool) -> Option<&str> {
        if implementation && self.item.plan_resumed_at.is_none() {
            return None;
        }
        self.earlier.as_deref()
    }
}

impl Builder<'_> {
    pub(super) fn worked_sections(&mut self, work: &Work<'_>, waiting: bool) -> bool {
        let turn = self.turn;
        let thinking = !waiting && turn.thinking && turn.live_work();
        let split = turn.split_by_plan();
        let duration = !split && (work.response.is_some() || turn.thinking);
        let live = self.section(false, &work.sections[0], duration, thinking && !split);
        if !split {
            return live;
        }
        if turn
            .item
            .plan_document
            .as_ref()
            .is_some_and(|s| !s.is_empty())
        {
            self.push(Kind::Plan, "plan", 0);
        }
        self.section(
            true,
            &work.sections[1],
            turn.item.plan_resumed_at.is_some(),
            thinking,
        )
    }

    fn section(
        &mut self,
        implementation: bool,
        keys: &[&Key],
        duration: bool,
        thinking: bool,
    ) -> bool {
        let turn = self.turn;
        let cursor = turn.worked_cursor(implementation);
        let has_content = cursor.is_some() || !keys.is_empty();
        if !has_content && !duration && !thinking {
            return false;
        }
        let name = section_name(implementation);
        let live = turn.section_ticks(implementation);
        let expanded = live
            || (has_content && self.disclosure.sections.get(&turn.row_id(name)) == Some(&true));
        self.push(
            Kind::Header {
                implementation,
                expandable: has_content && !live,
                expanded,
            },
            name,
            0,
        );
        if !expanded {
            return false;
        }

        let start = self.rows.len();
        if cursor.is_some_and(|cursor| cursor != "latest") && !self.has_earlier_control() {
            self.push(Kind::Earlier, "earlier", 0);
        }
        self.worked_steps(name, &group::steps(turn, keys), thinking);
        TimelineMarks::apply(&mut self.rows[start..]);
        live
    }

    fn has_earlier_control(&self) -> bool {
        self.rows
            .iter()
            .rev()
            .take_while(|row| Arc::ptr_eq(&row.turn, self.turn))
            .any(|row| row.kind == Kind::Earlier)
    }

    fn worked_steps(&mut self, name: &str, steps: &[Step<'_>], thinking: bool) {
        let (earlier, recent) = steps.split_at(group::hidden_count(steps));
        let start = self.rows.len();
        let mut revealed = None;
        if !earlier.is_empty() {
            let key = format!("{name}:history");
            let id = self.turn.row_id(&key);
            if self.disclosure.tools.contains(&id) {
                self.append_steps(earlier);
                revealed = Some(id);
            } else {
                self.push(Kind::EarlierSteps(earlier.len()), &key, 0);
            }
        }
        let first_recent = self.rows.len();
        self.append_steps(recent);
        if thinking {
            self.push(Kind::Activity, "activity", 0);
        }
        let Some(id) = revealed else { return };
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

    fn group(&mut self, keys: &[&Key]) {
        let [first, .., latest] = keys else { return };
        let name = group_key(first);
        let expanded = self.disclosure.tools.contains(&self.turn.row_id(&name));
        let label = group::summary(self.turn, keys, expanded);
        self.push(
            Kind::Group {
                label,
                latest: (*latest).clone(),
                expanded,
            },
            &name,
            0,
        );
        if expanded {
            for key in keys {
                self.block(key, 1);
                self.children(key, 2);
            }
        }
    }
}

impl Disclosure {
    pub(crate) fn tool_state(&self, row: &Row, tool: &Tool) -> Option<bool> {
        (tool.has_details() || row.turn.has_children(tool)).then(|| self.tools.contains(&row.id))
    }

    fn set_tool(&mut self, id: String, expanded: bool) {
        if expanded {
            self.tools.insert(id);
        } else {
            self.tools.remove(&id);
        }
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
            Kind::Group { expanded, .. } => self.set_tool(row.id.clone(), !expanded),
            Kind::Block(ref key) => {
                let Some(tool) = row.tool() else { return false };
                let Some(expanded) = self.tool_state(row, tool) else {
                    return false;
                };
                self.set_tool(row.id.clone(), !expanded);
                if row.depth == 0 && row.timeline.is_some() && !row.turn.agent(tool) {
                    self.set_tool(row.turn.row_id(&group_key(key)), !expanded);
                }
            }
            _ => return false,
        }
        true
    }
}
