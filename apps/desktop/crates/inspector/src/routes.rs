use crate::InspectorEvent;
use gpui::{App, Context, EventEmitter, Window};
use std::rc::Rc;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FileRoute {
    Preview(String),
    Navigate(String),
    Pin(String),
    Renamed {
        from: String,
        to: String,
    },
    Reveal {
        path: String,
        line: Option<u32>,
        rendered: bool,
    },
}

type Handler = dyn Fn(&FileRoute, &mut Window, &mut App);

impl FileRoute {
    fn fallback(&self) -> Option<InspectorEvent> {
        match self {
            Self::Preview(path) | Self::Navigate(path) | Self::Reveal { path, .. } => {
                Some(InspectorEvent::OpenFile(path.clone()))
            }
            Self::Pin(_) | Self::Renamed { .. } => None,
        }
    }
}

#[derive(Default)]
pub(crate) struct Routes(Option<Rc<Handler>>);

impl Routes {
    pub fn new(handler: impl Fn(&FileRoute, &mut Window, &mut App) + 'static) -> Self {
        Self(Some(Rc::new(handler)))
    }

    pub fn dispatch<T: EventEmitter<InspectorEvent> + 'static>(
        &self,
        route: &FileRoute,
        window: &mut Window,
        cx: &mut Context<T>,
    ) {
        if let Some(handler) = &self.0 {
            let handler = handler.clone();
            let route = route.clone();
            window.defer(cx, move |window, cx| handler(&route, window, cx));
        } else if let Some(event) = route.fallback() {
            cx.emit(event);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_host_without_preview_tabs_can_open_files_without_reopening_them_on_edits() {
        let path = "/repo/doc.md".to_owned();
        let open = Some(InspectorEvent::OpenFile(path.clone()));
        assert_eq!(FileRoute::Preview(path.clone()).fallback(), open);
        assert_eq!(FileRoute::Navigate(path.clone()).fallback(), open);
        assert_eq!(
            FileRoute::Reveal {
                path: path.clone(),
                line: Some(3),
                rendered: false
            }
            .fallback(),
            open
        );
        assert_eq!(FileRoute::Pin(path.clone()).fallback(), None);
        assert_eq!(
            FileRoute::Renamed {
                from: path,
                to: "/repo/new.md".into()
            }
            .fallback(),
            None
        );
    }
}
