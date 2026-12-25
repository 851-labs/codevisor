use super::{Events, Preview};
use std::borrow::Cow;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ScrollPosition([f64; 2]);

impl ScrollPosition {
    pub(crate) fn read(value: &str) -> Option<Self> {
        if value.len() > 100 {
            return None;
        }
        let point: [f64; 2] = serde_json::from_str(value).ok()?;
        (point != [0., 0.] && point.iter().all(|n| n.abs() <= f64::from(i32::MAX)))
            .then_some(Self(point))
    }
}

pub(crate) enum PreviewQuery<'a> {
    Model(&'a str),
    ReadPosition,
    Restore(ScrollPosition),
}

impl<'a> PreviewQuery<'a> {
    pub(super) fn script(self, events: &Events) -> Option<Cow<'a, str>> {
        match self {
            Self::Model(script) if events.is_model() => Some(Cow::Borrowed(script)),
            Self::ReadPosition if events.preview == Some(Preview::Html) => Some(Cow::Borrowed(
                "JSON.stringify([window.scrollX,window.scrollY])",
            )),
            Self::Restore(ScrollPosition([x, y])) if events.preview == Some(Preview::Html) => {
                Some(Cow::Owned(format!(
                    "(window.scrollTo({{left:{x},top:{y},behavior:'instant'}}),'ok')"
                )))
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::Config;

    #[test]
    fn ordinary_pages_without_a_preview_grant_reject_all_three_operations() {
        let (sender, receiver) = async_channel::unbounded();
        let events = Events {
            sender,
            preview: None,
            plugin: None,
            password: None,
            popup: None,
        };
        assert!(PreviewQuery::Model("alert()").script(&events).is_none());
        assert!(PreviewQuery::ReadPosition.script(&events).is_none());
        let point = ScrollPosition::read("[1,2]").unwrap();
        assert!(PreviewQuery::Restore(point).script(&events).is_none());
        events.preview_loaded();
        events.send(super::super::Event::PreviewLoaded(Preview::Html));
        assert!(receiver.is_empty());
    }

    #[test]
    fn html_can_only_run_fixed_position_operations() {
        let events = |kind| Events::new(async_channel::unbounded().0, &Config::Preview(kind));
        let html = events(Preview::Html);
        let model = events(Preview::Model);
        assert!(PreviewQuery::Model("alert()").script(&html).is_none());
        assert!(PreviewQuery::Model("alert()").script(&model).is_some());
        assert!(PreviewQuery::ReadPosition.script(&model).is_none());
        assert!(PreviewQuery::ReadPosition.script(&html).is_some());
        let point = ScrollPosition::read("[-12.5,2e2]").unwrap();
        assert!(PreviewQuery::Restore(point).script(&model).is_none());
        assert_eq!(
            PreviewQuery::Restore(point).script(&html).unwrap(),
            "(window.scrollTo({left:-12.5,top:200,behavior:'instant'}),'ok')"
        );
    }

    #[test]
    fn invalid_positions_and_an_unscrolled_page_need_no_restore() {
        for input in [
            "[0,0]",
            "[]",
            "[1]",
            "[2,3,4]",
            "[1,null]",
            "[NaN,0]",
            "[0,1e500]",
            "[2147483648,0]",
            "[0,-1e12]",
            "[\"0});fetch()\",0]",
            "[1,2];alert()",
            &format!("{}[0,1]", " ".repeat(100)),
        ] {
            assert_eq!(ScrollPosition::read(input), None, "{input}");
        }
    }
}
