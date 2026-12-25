#[cfg(test)]
mod tests;

use super::{
    DIVIDER,
    Direction::{self, Down, Left, Right, Up},
    Layout, Tree,
    floating::Size,
    geometry::{MIN_HEIGHT, MIN_WIDTH},
};

#[derive(Debug, PartialEq)]
pub(crate) struct SplitDrop {
    pub target: String,
    pub edge: Direction,
    source: String,
    before: Tree,
    area: Size,
}

impl Layout {
    pub(crate) fn split_drop(
        &self,
        source: &str,
        target: &str,
        area: Size,
        [x, y]: [f32; 2],
    ) -> Option<SplitDrop> {
        if source == target
            || ![area.width, area.height]
                .into_iter()
                .all(|v| v.is_finite() && v > 0.)
            || ![x, y].into_iter().all(|v| (0.0..=1.0).contains(&v))
        {
            return None;
        }
        let before = self.docked()?;
        if !before.contains(source) || !before.contains(target) {
            return None;
        }
        let old = before.smallest_leaf(area);
        let remaining = before.clone().into_owned().without(source)?;
        let mut choices = [(Left, x), (Right, 1. - x), (Up, y), (Down, 1. - y)];
        choices.sort_by(|a, b| a.1.total_cmp(&b.1));
        let (edge, _) = choices.into_iter().find(|&(edge, _)| {
            let mut candidate = remaining.clone();
            if !candidate.split(target, source, edge) || candidate == *before {
                return false;
            }
            let next = candidate.smallest_leaf(area);
            next.width >= MIN_WIDTH.min(old.width) - 1.
                && next.height >= MIN_HEIGHT.min(old.height) - 1.
        })?;
        Some(SplitDrop {
            target: target.into(),
            source: source.into(),
            edge,
            before: before.into_owned(),
            area,
        })
    }
}

impl SplitDrop {
    pub(crate) fn resized(&self, layout: &Layout, area: Size, point: [f32; 2]) -> Option<Self> {
        if layout.docked().as_deref() != Some(&self.before) {
            return None;
        }
        let (target, position) = self.before.leaf_at(area, point)?;
        layout.split_drop(&self.source, target, area, position)
    }

    pub(crate) fn apply(self, layout: &mut Layout, source: &str, area: Size) -> bool {
        if source != self.source
            || area != self.area
            || layout.docked().as_deref() != Some(&self.before)
        {
            return false;
        }
        layout.group(source, &self.target, self.edge);
        true
    }
}

impl Tree {
    fn leaf_at(&self, area: Size, [x, y]: [f32; 2]) -> Option<(&str, [f32; 2])> {
        if !(0.0..area.width).contains(&x) || !(0.0..area.height).contains(&y) {
            return None;
        }
        match self {
            Self::Leaf(id) => Some((id, [x / area.width, y / area.height])),
            Self::Split {
                direction,
                first,
                second,
                ..
            } => {
                let (a, b) = self.split_sizes(area);
                if x < a.width && y < a.height {
                    return first.leaf_at(a, [x, y]);
                }
                let position = if direction.horizontal() {
                    [x - a.width - DIVIDER, y]
                } else {
                    [x, y - a.height - DIVIDER]
                };
                second.leaf_at(b, position)
            }
        }
    }

    fn smallest_leaf(&self, area: Size) -> Size {
        let Self::Split {
            direction,
            ratio,
            first,
            second,
        } = self
        else {
            return area;
        };
        let fraction = |share| {
            if direction.horizontal() {
                Size {
                    width: area.width * share,
                    ..area
                }
            } else {
                Size {
                    height: area.height * share,
                    ..area
                }
            }
        };
        let a = first.smallest_leaf(fraction(*ratio));
        let b = second.smallest_leaf(fraction(1. - ratio));
        Size {
            width: a.width.min(b.width),
            height: a.height.min(b.height),
        }
    }
}
