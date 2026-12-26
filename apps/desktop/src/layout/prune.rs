use super::{Direction, Layout, Tree, geometry::valid_ratio};

#[derive(Clone, Copy)]
struct Shares {
    first: f64,
    second: f64,
}

impl Shares {
    fn total(self) -> f64 {
        self.first + self.second
    }

    fn ratio(self) -> f32 {
        let ratio = self.first / self.total();
        (ratio as f32).clamp(f32::from_bits(1), 1.0_f32.next_down())
    }
}

impl Tree {
    pub(super) fn retain(self, keep: &mut impl FnMut(&str) -> bool) -> Option<Self> {
        self.project(None, keep, &mut |_| {}).map(|(tree, _)| tree)
    }

    fn project(
        self,
        parent: Option<Direction>,
        keep: &mut impl FnMut(&str) -> bool,
        record: &mut impl FnMut(Shares),
    ) -> Option<(Self, f64)> {
        match self {
            Self::Leaf(ref id) => keep(id).then_some((self, 1.)),
            Self::Split {
                direction,
                ratio,
                first,
                second,
            } => {
                let p = f64::from(valid_ratio(ratio).unwrap_or(0.5));
                let left = first.project(Some(direction), keep, record);
                let right = second.project(Some(direction), keep, record);
                let shown = Shares {
                    first: left
                        .as_ref()
                        .map_or(0., |(_, w)| (p * w).max(f64::MIN_POSITIVE)),
                    second: right
                        .as_ref()
                        .map_or(0., |(_, w)| ((1. - p) * w).max(f64::MIN_POSITIVE)),
                };
                let tree = match (left, right) {
                    (Some((first, _)), Some((second, _))) => Self::Split {
                        direction,
                        ratio: shown.ratio(),
                        first: Box::new(first),
                        second: Box::new(second),
                    },
                    (Some((child, _)), None) | (None, Some((child, _))) => child,
                    (None, None) => return None,
                };
                record(shown);
                let same_axis =
                    parent.is_some_and(|axis| axis.horizontal() == direction.horizontal());
                Some((tree, if same_axis { shown.total() } else { 1. }))
            }
        }
    }

    fn restore_visible(&mut self, visible: &Self, scale: f64, history: &mut Vec<Shares>) {
        let Self::Split {
            direction,
            ratio,
            first,
            second,
        } = self
        else {
            return;
        };
        let shown = history.pop().expect("one entry per surviving split");
        let total = scale * shown.total();
        let (left, right, a) = if shown.first == 0. {
            (None, Some(visible), 0.)
        } else if shown.second == 0. {
            (Some(visible), None, total)
        } else {
            let Self::Split {
                first,
                second,
                ratio,
                ..
            } = visible
            else {
                unreachable!("dragging a divider preserves both children")
            };
            (
                Some(first.as_ref()),
                Some(second.as_ref()),
                total * f64::from(*ratio),
            )
        };
        let b = total - a;
        let p = f64::from(valid_ratio(*ratio).unwrap_or(0.5));
        *ratio = Shares {
            first: p - shown.first + a,
            second: 1. - p - shown.second + b,
        }
        .ratio();
        if let Some(right) = right {
            let scale = if second.splits_along(*direction) {
                b / shown.second
            } else {
                1.
            };
            second.restore_visible(right, scale, history);
        }
        if let Some(left) = left {
            let scale = if first.splits_along(*direction) {
                a / shown.first
            } else {
                1.
            };
            first.restore_visible(left, scale, history);
        }
    }
}

impl Layout {
    pub fn resize_at(&mut self, before: &str, after: &str, offset: f32, length: f32) -> bool {
        let Some(active) = self.active() else {
            return false;
        };
        let index = self.active_index();
        if self.cards().next().is_none() {
            return self.tabs[index].resize_at(before, after, offset, length);
        }
        let mut history = Vec::new();
        let Some((mut visible, _)) =
            active
                .clone()
                .project(None, &mut |id| !self.is_floating(id), &mut |shown| {
                    history.push(shown)
                })
        else {
            return false;
        };
        if !visible.resize_at(before, after, offset, length) {
            return false;
        }
        self.tabs[index].restore_visible(&visible, 1., &mut history);
        debug_assert!(history.is_empty());
        true
    }
}
