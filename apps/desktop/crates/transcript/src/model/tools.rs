use super::{Content, Key, Turn};
use crate::tool::Tool;
use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
};

#[derive(Default)]
pub(crate) struct Index {
    pub keys: HashMap<String, Key>,
    pub children: BTreeMap<String, Vec<Key>>,
    pub candidates: Vec<Key>,
}

impl Turn {
    pub fn tools(&self) -> &Index {
        self.tools.get_or_init(|| {
            let mut index = Index::default();
            for (key, block) in &self.blocks {
                if let Content::Tool(tool) = &block.content {
                    index.keys.insert(tool.id.clone(), key.clone());
                    if tool.agent_candidate() {
                        index.candidates.push(key.clone());
                    }
                }
                if let Some(parent) = &block.parent {
                    index
                        .children
                        .entry(parent.clone())
                        .or_default()
                        .push(key.clone());
                }
            }
            Arc::new(index)
        })
    }

    pub fn tool(&self, id: &str) -> Option<&Tool> {
        let key = self.tools().keys.get(id)?;
        match &self.blocks.get(key)?.content {
            Content::Tool(tool) => Some(tool),
            _ => None,
        }
    }

    pub fn has_children(&self, tool: &Tool) -> bool {
        self.tools().children.contains_key(&tool.id)
    }

    pub fn agent(&self, tool: &Tool) -> bool {
        tool.is_agent(
            self.has_children(tool)
                || self
                    .mirrored_agents
                    .as_ref()
                    .is_some_and(|ids| ids.contains(&tool.id)),
        )
    }
}
