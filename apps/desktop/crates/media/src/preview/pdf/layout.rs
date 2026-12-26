use super::Position;
use gpui::{Bounds, Pixels, Point, Size, point, px, size};
use std::cell::Cell;

const GAP: f64 = 12.;
pub(super) const MIN_ZOOM: f32 = 0.25;
pub(super) const MAX_ZOOM: f32 = 8.;
pub(super) const MAX_VISIBLE: usize = 6;

struct Sheet {
    width: f64,
    height: f64,
    top: f64,
}

impl Sheet {
    fn bottom(&self) -> f64 {
        self.top + self.height
    }
}

pub(super) struct Layout {
    sheets: Vec<Sheet>,
    width: f64,
    height: f64,
    origin: Cell<[f64; 2]>,
    pub frame: Size<Pixels>,
    pub factor: f32,
}

fn number(p: Pixels) -> f64 {
    f64::from(p.as_f32())
}

impl Layout {
    pub fn new(sizes: &[[f32; 2]], frame: Size<Pixels>, factor: f32) -> Self {
        let fw = number(frame.width);
        let fh = number(frame.height);
        let fit = |[w, h]: [f32; 2]| {
            ((fw - 2. * GAP).max(1.) / f64::from(w)).min((fh - 2. * GAP).max(1.) / f64::from(h))
        };
        let initial = fit(sizes[0]);
        let factor = factor.clamp(MIN_ZOOM, MAX_ZOOM);
        let mut width = fw;
        let mut next = 0.;
        let mut sheets = Vec::with_capacity(sizes.len());
        for [w, h] in sizes {
            let page_fit = fit([*w, *h]);
            let scale = initial.clamp(page_fit / 2., page_fit) * f64::from(factor);
            let w = (f64::from(*w) * scale).max(1.);
            let h = (f64::from(*h) * scale).max(1.);
            let space = fh / (MAX_VISIBLE - 1) as f64;
            let inset = ((space - h) / 2.).max(GAP / 2.);
            let top = if sheets.is_empty() {
                inset.max((fh - h) / 2.)
            } else {
                next + inset
            };
            sheets.push(Sheet {
                width: w,
                height: h,
                top,
            });
            width = width.max(w + GAP * 2.);
            next = top + h + inset;
        }
        let last = sheets.last().unwrap();
        let height = next.max(last.bottom() + (fh - last.height) / 2.).max(fh);
        Self {
            sheets,
            width,
            height,
            origin: Cell::new([(width - fw) / 2., 0.]),
            frame,
            factor,
        }
    }

    pub fn extent(&self) -> Size<Pixels> {
        size(px(self.width as f32), px(self.height as f32))
    }

    fn place(&self, x: f64, y: f64) {
        self.origin.set([
            x.clamp(0., self.width - number(self.frame.width)),
            y.clamp(0., self.height - number(self.frame.height)),
        ]);
    }

    pub fn offset(&self) -> Point<Pixels> {
        let [x, y] = self.origin.get();
        point(px(-x as f32), px(-y as f32))
    }

    pub fn set_offset(&self, offset: Point<Pixels>) {
        self.place(-number(offset.x), -number(offset.y));
    }

    pub fn pan(&self, delta: Point<Pixels>) {
        let [x, y] = self.origin.get();
        self.place(x - number(delta.x), y - number(delta.y));
    }

    fn nearest(&self, y: f64) -> usize {
        let i = self.sheets.partition_point(|page| page.bottom() <= y);
        if i == self.sheets.len()
            || (i > 0 && y - self.sheets[i - 1].bottom() < self.sheets[i].top - y)
        {
            i - 1
        } else {
            i
        }
    }

    pub fn current(&self) -> Position {
        let mid = self.origin.get()[1] + number(self.frame.height) / 2.;
        Position {
            index: self.nearest(mid),
            count: self.sheets.len(),
        }
    }

    pub fn targets(&self) -> Vec<usize> {
        let focus = self.current();
        let mut pages = self.visible().map(|(i, _)| i).collect::<Vec<_>>();
        if pages.is_empty() {
            pages.push(focus.index);
        }
        let first = pages[0];
        let last = *pages.last().unwrap();
        pages.sort_unstable_by_key(|&i| i.abs_diff(focus.index));
        if pages.len() < 3 {
            if last + 1 < focus.count {
                pages.push(last + 1);
            }
            if pages.len() < 3 && first > 0 {
                pages.push(first - 1);
            }
        }
        pages
    }

    pub fn go(&self, index: usize) {
        let Some(sheet) = self.sheets.get(index) else {
            return;
        };
        self.place(
            (self.width - number(self.frame.width)) / 2.,
            sheet.top - ((number(self.frame.height) - sheet.height) / 2.).max(GAP / 2.),
        );
    }

    pub fn anchor(&self, before: &Self, pointer: Option<Point<Pixels>>) {
        let [x, y] = before.origin.get();
        let center = |page: &Self| point(page.frame.width / 2., page.frame.height / 2.);
        let a = pointer.unwrap_or_else(|| center(before));
        let b = pointer.unwrap_or_else(|| center(self));
        let i = before.nearest(y + number(a.y));
        let old = &before.sheets[i];
        let new = &self.sheets[i];
        self.place(
            self.width / 2. + (x + number(a.x) - before.width / 2.) * (new.width / old.width)
                - number(b.x),
            new.top + (y + number(a.y) - old.top) * (new.height / old.height) - number(b.y),
        );
    }

    pub fn visible(&self) -> impl Iterator<Item = (usize, Bounds<Pixels>)> + '_ {
        let [x, y] = self.origin.get();
        let start = self.sheets.partition_point(|page| page.bottom() <= y);
        self.sheets
            .iter()
            .enumerate()
            .skip(start)
            .take_while(move |(_, s)| s.top < y + number(self.frame.height))
            .filter_map(move |(i, s)| {
                let left = (self.width - s.width) / 2. - x;
                (left < number(self.frame.width) && left + s.width > 0.).then(|| {
                    (
                        i,
                        Bounds::new(
                            point(px(left as f32), px((s.top - y) as f32)),
                            size(px(s.width as f32), px(s.height as f32)),
                        ),
                    )
                })
            })
    }
}

#[cfg(test)]
mod tests;
