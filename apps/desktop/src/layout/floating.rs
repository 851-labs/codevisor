use super::{Layout, Tree};
use serde::{Deserialize, Serialize};
use std::{borrow::Cow, collections::HashSet};

const MARGIN: f32 = 12.;
const SNAP: f32 = 16.;
const EDGE_THICKNESS: f32 = 6.;
const CORNER_LENGTH: f32 = 14.;
const MINIMUM: Size = Size {
    width: 280.,
    height: 180.,
};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Card {
    pub pane: String,
    pub frame: Option<Frame>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Size {
    pub width: f32,
    pub height: f32,
}

impl Size {
    pub fn fits(self) -> bool {
        self.width >= MINIMUM.width + MARGIN * 2. && self.height >= MINIMUM.height + MARGIN * 2.
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Handle(pub i8, pub i8);

impl Handle {
    pub const MOVE: Self = Self(0, 0);
}

impl Frame {
    pub fn initial(index: usize, size: Size) -> Self {
        let cascade = 28. * index as f32;
        Self {
            x: size.width - 420. - MARGIN - cascade,
            y: MARGIN + cascade,
            width: 420.,
            height: 480.,
        }
        .clamp(size)
    }

    pub fn clamp(self, size: Size) -> Self {
        let (x, width) = fit(self.x, self.width, size.width, MINIMUM.width);
        let (y, height) = fit(self.y, self.height, size.height, MINIMUM.height);
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub(crate) fn resize_grips(self) -> [(Handle, Self); 8] {
        let corner = CORNER_LENGTH.min(self.width.min(self.height) / 2.);
        let edge = EDGE_THICKNESS.min(corner);
        let right = self.width - corner;
        let bottom = self.height - corner;
        let across = right - corner;
        let down = bottom - corner;
        let zone = |x, y, width, height| Self {
            x,
            y,
            width,
            height,
        };
        [
            (Handle(0, -1), zone(corner, 0., across, edge)),
            (Handle(0, 1), zone(corner, self.height - edge, across, edge)),
            (Handle(-1, 0), zone(0., corner, edge, down)),
            (Handle(1, 0), zone(self.width - edge, corner, edge, down)),
            (Handle(-1, -1), zone(0., 0., corner, corner)),
            (Handle(1, -1), zone(right, 0., corner, corner)),
            (Handle(-1, 1), zone(0., bottom, corner, corner)),
            (Handle(1, 1), zone(right, bottom, corner, corner)),
        ]
    }

    pub fn drag(self, handle: Handle, dx: f32, dy: f32, size: Size) -> Self {
        if !dx.is_finite() || !dy.is_finite() {
            return self.clamp(size);
        }
        if handle == Handle::MOVE {
            return Self {
                x: self.x + dx,
                y: self.y + dy,
                ..self
            }
            .clamp(size);
        }

        let mut frame = self.clamp(size);
        (frame.x, frame.width) = resize(
            frame.x,
            frame.width,
            handle.0,
            dx,
            MINIMUM.width,
            size.width,
        );
        (frame.y, frame.height) = resize(
            frame.y,
            frame.height,
            handle.1,
            dy,
            MINIMUM.height,
            size.height,
        );
        frame.clamp(size)
    }

    pub fn snap(self, size: Size) -> Self {
        let mut frame = self.clamp(size);
        let align = |pos, length, total| {
            let end = total - MARGIN - length;
            if pos - MARGIN <= SNAP {
                MARGIN
            } else if end - pos <= SNAP {
                end
            } else {
                pos
            }
        };
        frame.x = align(frame.x, frame.width, size.width);
        frame.y = align(frame.y, frame.height, size.height);
        frame.clamp(size)
    }
}

fn fit(start: f32, length: f32, total: f32, min: f32) -> (f32, f32) {
    let edge = MARGIN.min(total.max(0.) * 0.25);
    let max = (total - 2. * edge).max(0.);
    let length = length.max(min).min(max);
    (start.max(edge).min(total - edge - length), length)
}

fn resize(pos: f32, length: f32, edge: i8, delta: f32, min: f32, total: f32) -> (f32, f32) {
    if edge < 0 {
        let next = (pos + delta).max(MARGIN).min(pos + length - min);
        (next, pos + length - next)
    } else if edge > 0 {
        (pos, (length + delta).min(total - MARGIN - pos).max(min))
    } else {
        (pos, length)
    }
}

impl Layout {
    pub fn is_floating(&self, pane: &str) -> bool {
        self.floating.iter().any(|c| c.pane == pane)
    }

    pub fn can_float(&self, pane: &str) -> bool {
        let Some(tab) = self.active().filter(|t| t.contains(pane)) else {
            return false;
        };
        if self.is_floating(pane) {
            return false;
        }
        let mut leaves = Vec::new();
        tab.leaves(&mut leaves);
        leaves
            .into_iter()
            .any(|id| id != pane && !self.is_floating(id))
    }

    pub fn float(&mut self, pane: &str) -> bool {
        if !self.can_float(pane) {
            return false;
        }
        self.floating.push(Card {
            pane: pane.into(),
            frame: None,
        });
        self.select(pane);
        true
    }

    pub fn dock(&mut self, pane: &str) -> bool {
        let Some(i) = self.floating.iter().position(|c| c.pane == pane) else {
            return false;
        };
        self.floating.remove(i);
        self.select(pane);
        true
    }

    pub fn place(&mut self, pane: &str, frame: Frame) -> bool {
        if let Some(card) = self.floating.iter_mut().find(|c| c.pane == pane)
            && card.frame != Some(frame)
        {
            card.frame = Some(frame);
            return true;
        }
        false
    }

    pub fn cards(&self) -> impl Iterator<Item = &Card> {
        let active = self.active();
        self.floating
            .iter()
            .filter(move |c| active.is_some_and(|tree| tree.contains(&c.pane)))
    }

    pub fn docked(&self) -> Option<Cow<'_, Tree>> {
        let tree = self.active()?;
        if self.cards().next().is_none() {
            return Some(Cow::Borrowed(tree));
        }
        tree.clone()
            .retain(&mut |id| !self.is_floating(id))
            .map(Cow::Owned)
    }

    pub(super) fn bring_to_front(&mut self, pane: &str) {
        if let Some(i) = self.floating.iter().position(|c| c.pane == pane) {
            self.floating[i..].rotate_left(1);
        }
    }

    pub(super) fn repair_floating(&mut self) {
        if self.floating.is_empty() {
            return;
        }
        let mut keep = HashSet::new();
        for tree in &self.tabs {
            if matches!(tree, Tree::Leaf(_)) {
                continue;
            }
            let mut ids = Vec::new();
            tree.leaves(&mut ids);
            if ids.iter().any(|id| !self.is_floating(id)) {
                keep.extend(ids);
            }
        }
        self.floating.retain(|c| keep.remove(c.pane.as_str()));
    }
}

#[cfg(test)]
mod tests;
