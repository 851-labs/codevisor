pub mod code;

use gpui::{AnyView, ClickEvent, EventEmitter, SharedString};

pub struct WorkspacePage {
    pub view: AnyView,
    pub state: PageState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageState {
    pub can_edit: bool,
    pub editing: bool,
    pub preview: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PageAction {
    StartEditing,
    StopEditing,
    TogglePreview,
    Cover(bool),
}

#[derive(Debug, PartialEq, Eq)]
pub enum PageLink {
    Open(SharedString),
    Menu(SharedString),
}

impl PageLink {
    pub fn from_click(href: &SharedString, event: &ClickEvent) -> Option<Self> {
        if event.is_secondary() {
            Some(Self::Menu(href.clone()))
        } else if event.standard_click() || event.is_middle_click() {
            Some(Self::Open(href.clone()))
        } else {
            None
        }
    }
}

impl EventEmitter<PageAction> for WorkspacePage {}
impl EventEmitter<PageLink> for WorkspacePage {}

pub fn markdown_body(text: &str) -> &str {
    fn fence(line: &str) -> &str {
        line.trim_end_matches([' ', '\t', '\r', '\n'])
    }
    let body = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = body.split_inclusive('\n');
    let Some(line) = lines.next() else {
        return text;
    };
    if fence(line) != "---" {
        return text;
    }
    let mut offset = line.len();
    for line in lines {
        offset += line.len();
        if matches!(fence(line), "---" | "...") {
            return &body[offset..];
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{MouseButton, MouseClickEvent, TouchClickEvent};

    #[test]
    fn secondary_clicks_and_long_presses_request_actions_without_navigating() {
        let href = SharedString::from("notes.md#L3");
        let link = |event| PageLink::from_click(&href, &event);
        let mouse = |button| {
            let mut click = MouseClickEvent::default();
            click.up.button = button;
            click.down.button = button;
            ClickEvent::Mouse(click)
        };
        let long = ClickEvent::Touch(TouchClickEvent {
            long_press: true,
            ..Default::default()
        });
        for click in [long, mouse(MouseButton::Right)] {
            assert_eq!(link(click), Some(PageLink::Menu(href.clone())));
        }
        for click in [
            ClickEvent::default(),
            mouse(MouseButton::Left),
            mouse(MouseButton::Middle),
        ] {
            assert_eq!(link(click), Some(PageLink::Open(href.clone())));
        }
        let mut mixed = MouseClickEvent::default();
        mixed.down.button = MouseButton::Left;
        mixed.up.button = MouseButton::Right;
        assert!(link(ClickEvent::Mouse(mixed)).is_none());
    }

    #[test]
    fn frontmatter_is_removed_only_if_the_leading_block_closes() {
        for (input, expected) in [
            (
                "\u{feff}--- \t\r\ntitle: Test\r\n... \r\n# Hello",
                "# Hello",
            ),
            ("---\n---\n\nBody", "\nBody"),
            ("---\na: b\n---", ""),
            ("---\ntitle: unclosed\n", "---\ntitle: unclosed\n"),
            ("---\n   ---\nword", "---\n   ---\nword"),
            ("----\na\n---", "----\na\n---"),
            ("\n---\na\n---", "\n---\na\n---"),
        ] {
            assert_eq!(markdown_body(input), expected);
        }
    }
}
