use std::sync::Arc;
use tiny_skia::{Path, PathBuilder, Point, Rect};

pub(super) const COLORS: [(&str, u32); 6] = [
    ("Red", 0xff2e36),
    ("Yellow", 0xffcc00),
    ("Green", 0x26cf59),
    ("Blue", 0x007aff),
    ("White", 0xffffff),
    ("Black", 0x000000),
];

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Tool {
    #[default]
    Pen,
    Arrow,
    Rectangle,
    Oval,
}

#[derive(Clone)]
pub(super) struct Mark {
    pub path: Arc<Path>,
    pub width: f32,
    pub color: u32,
    pub filled: bool,
}

#[derive(Default)]
pub(super) struct Drawing {
    pub tool: Tool,
    pub ink: usize,
    pub marks: Vec<Mark>,
    undone: Vec<Mark>,
    pending: Option<Stroke>,
}

impl Drawing {
    pub fn begin(&mut self, start: Point, scale: f32) {
        self.pending = Some(Stroke {
            tool: self.tool,
            color: COLORS[self.ink].1,
            width: (3. / scale).max(1.),
            points: vec![start],
        });
    }

    pub fn extend(&mut self, point: Point) {
        if let Some(stroke) = &mut self.pending {
            stroke.extend(point);
        }
    }

    pub fn end(&mut self, point: Point) {
        self.extend(point);
        if let Some(stroke) = self.pending.take()
            && let Some(mark) = stroke.mark()
        {
            self.marks.push(mark);
            self.undone.clear();
        }
    }

    pub fn active(&self) -> bool {
        self.pending.is_some()
    }

    pub fn preview(&self) -> Option<Mark> {
        self.pending.as_ref().and_then(Stroke::mark)
    }

    pub fn can_redo(&self) -> bool {
        !self.undone.is_empty()
    }

    pub fn undo(&mut self) {
        if self.pending.take().is_none()
            && let Some(mark) = self.marks.pop()
        {
            self.undone.push(mark);
        }
    }

    pub fn redo(&mut self) {
        if let Some(mark) = self.undone.pop() {
            self.marks.push(mark);
        }
    }
}

struct Stroke {
    tool: Tool,
    color: u32,
    width: f32,
    points: Vec<Point>,
}

impl Stroke {
    fn extend(&mut self, point: Point) {
        if self.points.last() == Some(&point) {
            return;
        }
        if self.tool != Tool::Pen {
            self.points.truncate(1);
        }
        self.points.push(point);
    }

    fn mark(&self) -> Option<Mark> {
        let start = self.points[0];
        let end = *self.points.last()?;
        let filled = self.tool == Tool::Pen && self.points.len() == 1;
        let path = match self.tool {
            Tool::Pen if filled => PathBuilder::from_circle(start.x, start.y, self.width / 2.)?,
            Tool::Pen => {
                let mut path = PathBuilder::new();
                path.move_to(start.x, start.y);
                for point in &self.points[1..] {
                    path.line_to(point.x, point.y);
                }
                path.finish()?
            }
            Tool::Arrow => arrow(start, end, self.width)?,
            Tool::Rectangle | Tool::Oval => {
                let bounds = Rect::from_points(&[start, end])?;
                if bounds.is_empty() {
                    return None;
                }
                if self.tool == Tool::Rectangle {
                    PathBuilder::from_rect(bounds)
                } else {
                    PathBuilder::from_oval(bounds)?
                }
            }
        };
        Some(Mark {
            path: Arc::new(path),
            width: self.width,
            color: self.color,
            filled,
        })
    }
}

fn arrow(start: Point, end: Point, width: f32) -> Option<Path> {
    let delta = end - start;
    let length = (width * 5.).min(delta.x.hypot(delta.y) / 2.);
    if length == 0. {
        return None;
    }
    let angle = delta.y.atan2(delta.x);
    let spread = std::f32::consts::FRAC_PI_6;
    let mut path = PathBuilder::new();
    path.move_to(start.x, start.y);
    path.line_to(end.x, end.y);
    for direction in [angle - spread, angle + spread] {
        path.move_to(end.x, end.y);
        path.line_to(
            end.x - length * direction.cos(),
            end.y - length * direction.sin(),
        );
    }
    path.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn taps_only_leave_ink_for_the_pen_and_new_marks_invalidate_redo() {
        let mut drawing = Drawing::default();
        let tap = Point::from_xy(8., 8.);
        drawing.begin(tap, 2.);
        drawing.end(tap);
        assert!(drawing.marks[0].filled);
        assert_eq!(drawing.marks[0].width, 1.5);
        drawing.undo();
        for tool in [Tool::Arrow, Tool::Rectangle, Tool::Oval] {
            drawing.tool = tool;
            drawing.begin(tap, 1.);
            drawing.end(tap);
            assert!(drawing.marks.is_empty());
            assert!(drawing.can_redo());
        }
        drawing.redo();
        drawing.undo();
        drawing.begin(tap, 1.);
        drawing.end(Point::from_xy(2., 4.));
        let bounds = drawing.marks[0].path.bounds();
        let actual = [bounds.left(), bounds.top(), bounds.width(), bounds.height()];
        for (value, expected) in actual.into_iter().zip([2., 4., 6., 4.]) {
            assert!((value - expected).abs() < 1e-5);
        }
        assert!(!drawing.can_redo());
    }

    #[test]
    fn small_arrow_heads_never_extend_past_the_start_of_the_stroke() {
        let path = arrow(Point::from_xy(10., 5.), Point::from_xy(4., 5.), 3.).unwrap();
        assert_eq!(path.bounds().width(), 6.);
        assert!(path.points()[2..].iter().all(|point| point.x < 7.));
    }
}
