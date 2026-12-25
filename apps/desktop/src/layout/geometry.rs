use super::{DIVIDER, Direction, Layout, Tree, floating::Size};
use std::borrow::Cow;

pub(super) const MIN_WIDTH: f32 = 320.;
pub(super) const MIN_HEIGHT: f32 = 280.;

pub(super) fn valid_ratio(value: f32) -> Option<f32> {
    (value > 0. && value < 1.).then_some(value)
}

impl Direction {
    pub fn can_split(self, area: Size) -> bool {
        let length = self.length(area);
        length.is_finite() && length >= 2. * self.minimum() + DIVIDER
    }

    fn minimum(self) -> f32 {
        if self.horizontal() {
            MIN_WIDTH
        } else {
            MIN_HEIGHT
        }
    }

    fn length(self, area: Size) -> f32 {
        if self.horizontal() {
            area.width
        } else {
            area.height
        }
    }

    fn sized(self, area: Size, length: f32) -> Size {
        if self.horizontal() {
            Size {
                width: length,
                ..area
            }
        } else {
            Size {
                height: length,
                ..area
            }
        }
    }
}

impl Layout {
    pub fn resize_at(&mut self, before: &str, after: &str, offset: f32, length: f32) -> bool {
        let index = self.active_index();
        match self.docked() {
            Some(Cow::Borrowed(_)) => self.tabs[index].resize_at(before, after, offset, length),
            Some(Cow::Owned(mut visible)) => {
                if !visible.resize_at(before, after, offset, length) {
                    return false;
                }
                visible.apply_ratios(&mut self.tabs[index]);
                true
            }
            None => false,
        }
    }
}

impl Tree {
    pub fn split_sizes(&self, area: Size) -> (Size, Size) {
        let Self::Split {
            direction,
            ratio,
            first,
            second,
        } = self
        else {
            return (area, Size::default());
        };
        let length = direction.length(area);
        let available = if length.is_finite() {
            (length - DIVIDER).max(0.)
        } else {
            0.
        };
        let axis = SplitAxis::new(*direction, *ratio, first, second, available);
        let first = axis.offset().min(available);
        (
            direction.sized(area, first),
            direction.sized(area, available - first),
        )
    }

    pub fn leaf_size(&self, id: &str, area: Size) -> Option<Size> {
        match self {
            Self::Leaf(key) => (key == id).then_some(area),
            Self::Split { first, second, .. } => {
                let (a, b) = self.split_sizes(area);
                first.leaf_size(id, a).or_else(|| second.leaf_size(id, b))
            }
        }
    }

    pub fn resize_at(&mut self, before: &str, after: &str, offset: f32, length: f32) -> bool {
        if !offset.is_finite() || !length.is_finite() || length <= DIVIDER {
            return false;
        }
        self.resize_divider(before, after, Resize::Drag { offset, length })
            .is_some()
    }

    pub fn resize(&mut self, before: &str, after: &str, value: f32) {
        if let Some(value) = valid_ratio(value) {
            let _ = self.resize_divider(before, after, Resize::Ratio(value));
        }
    }

    fn resize_divider(&mut self, before: &str, after: &str, change: Resize) -> Option<f64> {
        let Self::Split {
            direction,
            ratio,
            first,
            second,
        } = self
        else {
            return None;
        };
        let in_first = first.contains(before);
        if in_first && second.contains(after) {
            let (offset, length) = match change {
                Resize::Ratio(value) => {
                    *ratio = value;
                    return Some(1.);
                }
                Resize::Drag { offset, length } => (offset, length),
            };
            let direction = *direction;
            let mut axis = SplitAxis::new(direction, *ratio, first, second, length - DIVIDER);
            if !axis.drag(offset) {
                return None;
            }
            self.set_lengths(direction, &mut axis.tracks.iter());
            return Some(axis.relative_weight);
        }

        let child = if in_first { first } else { second };
        let weight = child.resize_divider(before, after, change)?;
        if weight == 1. || !child.splits_along(*direction) {
            return Some(1.);
        }
        let share = f64::from(*ratio);
        let (a, b) = if in_first {
            (share * weight, 1. - share)
        } else {
            (share, (1. - share) * weight)
        };
        *ratio = (a / (a + b)) as f32;
        Some(a + b)
    }

    fn splits_along(&self, axis: Direction) -> bool {
        matches!(self, Self::Split { direction, .. } if direction.horizontal() == axis.horizontal())
    }

    fn apply_ratios(&self, target: &mut Self) {
        if let Self::Split {
            ratio,
            first,
            second,
            ..
        } = self
        {
            target.resize(first.first(), second.first(), *ratio);
            first.apply_ratios(target);
            second.apply_ratios(target);
        }
    }

    fn minimum(&self, axis: Direction) -> f32 {
        let Self::Split {
            direction,
            first,
            second,
            ..
        } = self
        else {
            return axis.minimum();
        };
        let a = first.minimum(axis);
        let b = second.minimum(axis);
        if direction.horizontal() == axis.horizontal() {
            a + DIVIDER + b
        } else {
            a.max(b)
        }
    }

    fn tracks(&self, axis: Direction, weight: f64, out: &mut Vec<Track>) {
        if let Self::Split {
            direction,
            ratio,
            first,
            second,
        } = self
            && direction.horizontal() == axis.horizontal()
        {
            let share = f64::from(valid_ratio(*ratio).unwrap_or(0.5));
            first.tracks(axis, weight * share, out);
            second.tracks(axis, weight * (1. - share), out);
        } else {
            out.push(Track {
                weight,
                minimum: self.minimum(axis).into(),
                length: 0.,
            });
        }
    }

    fn set_lengths<'a>(
        &mut self,
        axis: Direction,
        tracks: &mut impl Iterator<Item = &'a Track>,
    ) -> f64 {
        if let Self::Split {
            direction,
            ratio,
            first,
            second,
        } = self
            && direction.horizontal() == axis.horizontal()
        {
            let a = first.set_lengths(axis, tracks);
            let b = second.set_lengths(axis, tracks);
            *ratio = (a / (a + b)) as f32;
            a + b
        } else {
            tracks
                .next()
                .expect("one length per visible sibling")
                .length
        }
    }
}

enum Resize {
    Ratio(f32),
    Drag { offset: f32, length: f32 },
}

struct Track {
    weight: f64,
    minimum: f64,
    length: f64,
}

struct SplitAxis {
    tracks: Vec<Track>,
    boundary: usize,
    relative_weight: f64,
}

impl SplitAxis {
    fn new(axis: Direction, ratio: f32, first: &Tree, second: &Tree, available: f32) -> Self {
        let share = f64::from(valid_ratio(ratio).unwrap_or(0.5));
        let mut tracks = Vec::new();
        first.tracks(axis, share, &mut tracks);
        let boundary = tracks.len();
        second.tracks(axis, 1. - share, &mut tracks);
        let content = (available - (tracks.len() - 2) as f32 * DIVIDER).max(0.);
        let relative_weight = Self::distribute(&mut tracks, content.into());
        Self {
            tracks,
            boundary,
            relative_weight,
        }
    }

    fn distribute(tracks: &mut [Track], content: f64) -> f64 {
        let mut remaining = content;
        if remaining < tracks.iter().map(|t| t.minimum).sum::<f64>() {
            let equal = remaining / tracks.len() as f64;
            for track in tracks {
                track.length = equal;
            }
            return 1.;
        }
        loop {
            let weight: f64 = tracks
                .iter()
                .filter(|t| t.length == 0.)
                .map(|t| t.weight)
                .sum();
            if weight == 0. {
                return 1.;
            }
            let scale = remaining / weight;
            let mut floored = false;
            for track in tracks.iter_mut().filter(|t| t.length == 0.) {
                if track.weight * scale < track.minimum {
                    track.length = track.minimum;
                    remaining -= track.minimum;
                    floored = true;
                }
            }
            if !floored {
                for track in tracks.iter_mut().filter(|t| t.length == 0.) {
                    track.length = track.weight * scale;
                }
                return content / scale;
            }
        }
    }

    fn offset(&self) -> f32 {
        let lengths: f64 = self.tracks[..self.boundary].iter().map(|t| t.length).sum();
        lengths as f32 + (self.boundary - 1) as f32 * DIVIDER
    }

    fn drag(&mut self, offset: f32) -> bool {
        let current = self.offset();
        let delta = f64::from(offset) - f64::from(current);
        if self.tracks.iter().any(|t| t.length < t.minimum) {
            return false;
        }
        let (left, right) = self.tracks.split_at_mut(self.boundary);
        let a = &mut left[self.boundary - 1];
        let b = &mut right[0];
        let delta = delta.clamp(a.minimum - a.length, b.length - b.minimum);
        if current + delta as f32 == current {
            return false;
        }
        a.length += delta;
        b.length -= delta;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Direction::*;

    fn area(width: f32, height: f32) -> Size {
        Size { width, height }
    }

    fn pair(direction: Direction) -> Layout {
        let mut layout = Layout::default();
        layout.reconcile(["a", "b"]);
        layout.group("b", "a", direction);
        layout
    }

    #[test]
    fn split_thresholds_reserve_one_divider_on_the_requested_axis() {
        for edge in [Left, Right] {
            assert!(edge.can_split(area(641., 400.)));
            assert!(!edge.can_split(area(640., 700.)));
        }
        for edge in [Up, Down] {
            assert!(edge.can_split(area(480., 561.)));
            assert!(!edge.can_split(area(800., 560.)));
        }
    }

    #[test]
    fn dragging_uses_logical_minimums_even_on_a_very_large_display() {
        let mut layout = pair(Right);
        assert!(layout.resize_at("a", "b", -20., 4001.));
        assert_eq!(
            layout.active().unwrap().leaf_size("a", area(4001., 600.)),
            Some(area(320., 600.))
        );
        assert!(!layout.resize_at("a", "b", 0., 4001.));
        assert!(layout.resize_at("a", "b", 4500., 4001.));
        assert_eq!(
            layout.active().unwrap().leaf_size("b", area(4001., 600.)),
            Some(area(320., 600.))
        );

        let original = layout.clone();
        assert!(!layout.resize_at("a", "b", 500., 600.));
        assert!(!layout.resize_at("b", "a", 500., 4001.));
        assert!(!layout.resize_at("a", "missing", 500., 4001.));
        assert!(!layout.resize_at("a", "b", f32::NAN, 4001.));
        assert!(!layout.resize_at("a", "b", 500., f32::INFINITY));
        assert_eq!(layout, original);
    }

    #[test]
    fn same_axis_siblings_share_the_floor_and_only_the_dragged_pair_changes() {
        let mut layout = pair(Right);
        layout.group("c", "b", Right);
        let tree = &mut layout.tabs[0];
        tree.resize("a", "b", 0.6);
        tree.resize("b", "c", 0.75);
        let widths = |tree: &Tree, width| {
            ["a", "b", "c"].map(|id| tree.leaf_size(id, area(width, 600.)).unwrap().width.round())
        };
        assert_eq!(widths(tree, 902.), [300., 300., 300.]);
        assert_eq!(widths(tree, 962.), [320., 320., 320.]);
        assert_eq!(widths(tree, 1522.), [800., 400., 320.]);
        assert!(tree.resize_at("b", "c", 320., 721.));
        assert_eq!(widths(tree, 1522.), [800., 320., 400.]);
        assert!(tree.resize_at("b", "c", 400., 721.));
        assert!(tree.resize_at("a", "b", 1000., 1522.));
        assert_eq!(widths(tree, 1522.), [880., 320., 320.]);
        assert!(tree.resize_at("a", "b", 600., 1522.));
        assert_eq!(widths(tree, 1522.), [600., 600., 320.]);
    }

    #[test]
    fn perpendicular_branches_reserve_room_for_their_widest_row() {
        let mut layout = pair(Right);
        layout.group("c", "b", Down);
        layout.group("d", "c", Right);
        let tree = &mut layout.tabs[0];
        let size = area(1102., 901.);
        assert_eq!(tree.leaf_size("a", size), Some(area(460., 901.)));
        assert!(!tree.resize_at("a", "b", 1000., size.width));
        assert!(tree.resize_at("a", "b", 390., size.width));
        assert_eq!(tree.leaf_size("a", size), Some(area(390., 901.)));
        assert!(tree.resize_at("a", "b", 1000., size.width));
        assert!(tree.resize_at("b", "c", 50., size.height));
        assert_eq!(tree.leaf_size("a", size), Some(area(460., 901.)));
        assert_eq!(tree.leaf_size("b", size), Some(area(641., 280.)));
        assert_eq!(tree.leaf_size("d", size), Some(area(320., 620.)));
        assert_eq!(tree.leaf_size("missing", size), None);
    }

    #[test]
    fn drag_uses_only_visible_siblings_and_keeps_the_hidden_divider() {
        let mut layout = pair(Right);
        layout.group("c", "b", Right);
        assert!(layout.float("b"));
        assert!(!layout.resize_at("a", "b", 500., 801.));
        assert!(layout.resize_at("a", "c", 600., 801.));
        let size = area(801., 601.);
        assert_eq!(
            layout.docked().unwrap().leaf_size("c", size),
            Some(area(320., 601.))
        );
        assert!(layout.dock("b"));
        assert_eq!(layout.active().unwrap().splits()[1].fractions, [0.5, 0.5]);
    }
}
