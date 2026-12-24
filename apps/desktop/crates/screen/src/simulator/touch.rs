use crate::{display::Viewport, input::Pointer};
use gpui::{Pixels, Point};
use serde_json::{Value, json};

#[derive(Default)]
pub(crate) struct Touch {
    contacts: Option<Contacts>,
}

#[derive(Clone, Copy)]
struct Contacts {
    first: Pointer,
    second: Option<Pointer>,
}

impl Touch {
    pub fn active(&self) -> bool {
        self.contacts.is_some()
    }

    pub fn begin(
        &mut self,
        view: &Viewport,
        position: Point<Pixels>,
        pinch: bool,
    ) -> Option<Value> {
        if self.active() {
            return None;
        }
        let contacts = Contacts::at(view, position, pinch, false)?;
        self.contacts = Some(contacts);
        Some(contacts.message("began", view.edge(position)))
    }

    pub fn move_to(&mut self, view: &Viewport, position: Point<Pixels>) -> Option<Value> {
        let pinch = self.contacts?.second.is_some();
        let contacts = Contacts::at(view, position, pinch, true)?;
        self.contacts = Some(contacts);
        Some(contacts.message("moved", None))
    }

    pub fn end(&mut self, view: &Viewport, position: Point<Pixels>) -> Option<Value> {
        let previous = self.contacts.take()?;
        let contacts =
            Contacts::at(view, position, previous.second.is_some(), true).unwrap_or(previous);
        Some(contacts.message("ended", None))
    }

    pub fn cancel(&mut self) -> Option<Value> {
        Some(self.contacts.take()?.message("cancelled", None))
    }
}

impl Contacts {
    fn at(view: &Viewport, position: Point<Pixels>, pinch: bool, drag: bool) -> Option<Self> {
        let first = view.normalized(position, drag)?;
        let second = if pinch {
            let center = view.screen.center();
            Some(view.normalized(center + (center - position), true)?)
        } else {
            None
        };
        Some(Self { first, second })
    }

    fn message(self, phase: &str, edge: Option<&str>) -> Value {
        let mut touches = vec![json!({"id":0,"x":self.first.x,"y":self.first.y})];
        if let Some(p) = self.second {
            touches.push(json!({"id":1,"x":p.x,"y":p.y}));
        } else if let Some(edge) = edge {
            touches[0]["edge"] = json!(edge);
        }
        json!({"touch":{"phase":phase,"touches":touches}})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Bounds, point, px, size};

    fn view() -> Viewport {
        Viewport {
            screen: Bounds::new(point(px(10.), px(20.)), size(px(80.), px(160.))),
            device: None,
        }
    }

    #[test]
    fn only_the_first_single_finger_sample_sets_the_gesture_edge() {
        let mut touch = Touch::default();
        let view = view();
        let top = point(px(50.), px(20.));
        let outside = point(px(110.), px(210.));
        assert!(touch.begin(&view, outside, false).is_none());
        let began = touch.begin(&view, top, false).unwrap();
        assert_eq!(
            began["touch"],
            json!({
                "phase":"began","touches":[{"id":0,"x":0.5,"y":0.0,"edge":"top"}]
            })
        );
        assert!(touch.begin(&view, top, true).is_none());
        assert_eq!(
            touch.end(&view, outside).unwrap()["touch"],
            json!({
                "phase":"ended","touches":[{"id":0,"x":1.0,"y":1.0}]
            })
        );
        assert!(touch.cancel().is_none());
    }

    #[test]
    fn pinches_cancel_both_fingers_at_their_last_positions_once() {
        let mut touch = Touch::default();
        let view = view();
        let began = touch.begin(&view, view.screen.origin, true).unwrap();
        assert_eq!(
            began["touch"]["touches"],
            json!([
                {"id":0,"x":0.0,"y":0.0},{"id":1,"x":1.0,"y":1.0}
            ])
        );
        let moved = touch.move_to(&view, point(px(30.), px(140.))).unwrap();
        assert_eq!(moved["touch"]["phase"], "moved");
        assert_eq!(
            touch.cancel().unwrap()["touch"],
            json!({
                "phase":"cancelled","touches":[
                    {"id":0,"x":0.25,"y":0.75},{"id":1,"x":0.75,"y":0.25}
                ]
            })
        );
        assert!(touch.move_to(&view, view.screen.origin).is_none());
        assert!(touch.end(&view, view.screen.origin).is_none());
    }
}
