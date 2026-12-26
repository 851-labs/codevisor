use super::{Disclosure, MAX_CHILD_DEPTH, entry_key, group_key, section_name};
use crate::{
    group::{self, Step, Work},
    model::{Key, Turn},
};

pub(crate) struct WorkLocation {
    pub row_id: String,
    section: Option<String>,
    disclosures: Vec<String>,
}

impl WorkLocation {
    pub fn tool(turn: &Turn, id: &str) -> Option<Self> {
        Self::block(turn, turn.tools().keys.get(id)?)
    }

    pub fn block(turn: &Turn, target: &Key) -> Option<Self> {
        let tools = turn.tools();
        let mut root = target;
        let mut disclosures = Vec::new();
        while turn.mirrored_agents.is_none()
            && let Some(parent) = &turn.blocks[root].parent
        {
            if disclosures.len() == MAX_CHILD_DEPTH {
                return None;
            }
            root = tools.keys.get(parent)?;
            disclosures.push(turn.row_id(&entry_key(root)));
        }

        let work = Work::new(turn);
        let section = work.sections.iter().position(|keys| keys.contains(&root))?;
        let steps = group::steps(turn, &work.sections[section]);
        let implementation = section == 1;
        let section = turn.row_id(section_name(implementation));
        let index = steps.iter().position(|step| match step {
            Step::Standalone(key) | Step::Text(key) => *key == root,
            Step::Tools(keys) => keys.contains(&root),
        })?;
        if index < group::hidden_count(&steps) {
            disclosures.push(format!("{section}:history"));
        }
        if let Step::Tools(keys) = &steps[index] {
            disclosures.push(turn.row_id(&group_key(keys[0])));
        }
        Some(Self {
            row_id: turn.row_id(&entry_key(target)),
            section: (!turn.section_ticks(implementation)).then_some(section),
            disclosures,
        })
    }

    pub fn expand(self, disclosure: &mut Disclosure) -> String {
        if let Some(section) = self.section {
            disclosure.sections.insert(section, true);
        }
        disclosure.tools.extend(self.disclosures);
        self.row_id
    }
}
