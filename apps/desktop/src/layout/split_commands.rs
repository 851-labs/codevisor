use super::{Layout, Tree};

#[cfg(test)]
mod tests;

const MAX_SPLIT_DEPTH: usize = 60;

impl Tree {
    pub(super) fn accepts_split(&self, id: &str) -> bool {
        self.split_fits(id, MAX_SPLIT_DEPTH)
    }

    fn split_fits(&self, id: &str, levels: usize) -> bool {
        if levels == 0 {
            return false;
        }
        match self {
            Self::Leaf(leaf) => leaf == id,
            Self::Split { first, second, .. } => {
                first.split_fits(id, levels - 1) || second.split_fits(id, levels - 1)
            }
        }
    }
}

impl Layout {
    pub(crate) fn can_split_pane(&self, id: &str) -> bool {
        !self.is_floating(id) && self.active().is_some_and(|tab| tab.accepts_split(id))
    }

    pub fn cycle(&mut self, step: isize, split: bool) {
        let mut choices = Vec::new();
        let index = if split {
            let Some(active) = self.active() else { return };
            active.leaves(&mut choices);
            choices.retain(|id| !self.is_floating(id));
            if choices.len() < 2 {
                return;
            }
            choices.iter().position(|id| *id == self.focus).unwrap_or(0)
        } else {
            choices.extend(self.tabs.iter().map(|tab| self.tab_focus(tab)));
            self.active_index()
        };
        if !choices.is_empty() {
            let index = (index as isize + step).rem_euclid(choices.len() as isize);
            let next = choices[index as usize].to_owned();
            self.select(&next);
        }
    }
}
