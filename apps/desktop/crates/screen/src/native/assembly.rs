use super::timing::Timing;
use std::collections::VecDeque;

struct Update<T> {
    number: u32,
    waiting: u8,
    arrived: u8,
    timing: Option<Timing>,
    tiles: Vec<(u8, T)>,
}

pub(super) struct Assembly<T> {
    pending: VecDeque<Update<T>>,
    released: Option<u32>,
    stripes: Vec<Option<T>>,
    changed: bool,
    pub timing: Option<Timing>,
}

fn precedes(a: u32, b: u32) -> bool {
    b.wrapping_sub(a) as i32 > 0
}

impl<T: Clone> Assembly<T> {
    pub fn new(count: u8) -> Self {
        Self {
            pending: VecDeque::new(),
            released: None,
            timing: None,
            stripes: vec![None; count as usize],
            changed: false,
        }
    }

    pub fn received(&mut self, number: u32, mask: u8, tile: u8) {
        if self.released.is_some_and(|id| !precedes(id, number)) {
            return;
        }
        let bit = 1 << tile;
        for older in self
            .pending
            .iter_mut()
            .filter(|g| precedes(g.number, number))
        {
            if older.arrived & bit == 0 {
                older.waiting &= !bit;
            }
        }
        if let Some(group) = self.pending.iter_mut().find(|g| g.number == number) {
            group.arrived |= bit;
            return;
        }
        let index = self
            .pending
            .iter()
            .position(|g| precedes(number, g.number))
            .unwrap_or(self.pending.len());
        let valid = ((1u16 << self.stripes.len()) - 1) as u8;
        self.pending.insert(
            index,
            Update {
                number,
                timing: None,
                waiting: (mask & valid) | bit,
                arrived: bit,
                tiles: Vec::new(),
            },
        );
    }

    pub fn measure(&mut self, number: u32, timing: Timing) {
        if let Some(group) = self.pending.iter_mut().find(|g| g.number == number) {
            match &mut group.timing {
                Some(t) => t.merge(timing),
                None => group.timing = Some(timing),
            }
        }
    }

    pub fn resolve(&mut self, number: Option<u32>, tile: u8, image: Option<T>) {
        if let Some(group) = self.pending.iter_mut().find(|g| Some(g.number) == number) {
            group.waiting &= !(1 << tile);
            if let Some(image) = image {
                group.tiles.push((tile, image));
            }
        } else if let Some(image) = image {
            self.stripes[tile as usize] = Some(image);
            self.changed = true;
        }
    }

    pub fn skipped(&mut self, tile: u8) {
        let mask = 1 << tile;
        if let Some(group) = self
            .pending
            .iter_mut()
            .find(|g| g.waiting & mask != 0 && g.arrived & mask == 0)
        {
            group.waiting &= !mask;
        }
    }

    pub fn reset_lane(&mut self, tile: u8) {
        for group in &mut self.pending {
            group.waiting &= !(1 << tile);
        }
    }

    pub fn snapshot(&mut self) -> Option<Vec<T>> {
        self.timing = None;
        while self
            .pending
            .front()
            .is_some_and(|g| g.waiting == 0 || self.pending.len() > 8)
        {
            let group = self.pending.pop_front()?;
            self.released = Some(group.number);
            if !group.tiles.is_empty() {
                self.timing = group.timing;
            }
            for (id, image) in group.tiles {
                self.stripes[id as usize] = Some(image);
                self.changed = true;
            }
        }
        if !std::mem::take(&mut self.changed) {
            return None;
        }
        self.stripes.iter().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_replace_all_affected_tiles_together_in_source_order() {
        let mut tiles = Assembly::new(2);
        tiles.received(1, 3, 0);
        tiles.resolve(Some(1), 0, Some(10));
        assert_eq!(tiles.snapshot(), None);
        tiles.received(1, 3, 1);
        tiles.resolve(Some(1), 1, Some(11));
        assert_eq!(tiles.snapshot(), Some(vec![10, 11]));
        for id in [0, 1] {
            tiles.received(2, 3, id);
        }
        tiles.resolve(Some(2), 1, Some(21));
        tiles.received(3, 2, 1);
        tiles.resolve(Some(3), 1, Some(31));
        assert_eq!(tiles.snapshot(), None);
        tiles.resolve(Some(2), 0, Some(20));
        assert_eq!(tiles.snapshot(), Some(vec![20, 31]));
        assert_eq!(tiles.snapshot(), None);
    }

    #[test]
    fn skipped_and_late_tiles_do_not_stall_an_update_or_break_sequence_wrap() {
        let mut tiles = Assembly::new(2);
        tiles.resolve(None, 0, Some(0));
        tiles.resolve(None, 1, Some(1));
        assert_eq!(tiles.snapshot(), Some(vec![0, 1]));
        tiles.received(u32::MAX, 3, 0);
        tiles.resolve(Some(u32::MAX), 0, Some(2));
        tiles.skipped(1);
        assert_eq!(tiles.snapshot(), Some(vec![2, 1]));
        tiles.received(0, 3, 0);
        tiles.resolve(Some(0), 0, Some(3));
        tiles.received(1, 2, 1);
        assert_eq!(tiles.snapshot(), Some(vec![3, 1]));
        tiles.resolve(Some(1), 1, Some(4));
        assert_eq!(tiles.snapshot(), Some(vec![3, 4]));
    }
}
