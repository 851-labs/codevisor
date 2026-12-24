use super::{
    Command, Content, Desk,
    palette::{Catalog, Entry, Target, choice, command},
};
use crate::desk::menu::BROWSER;
use desktop_browser::BrowserCommand as Page;
use desktop_inspector::Document;
use gpui::{Action, App, FocusHandle, Focusable, Window};
use gpui_kit_assets::IconName as I;

impl Desk {
    pub(in crate::desk) fn dispatch_document(
        &self,
        action: Document,
        window: &mut Window,
        cx: &mut App,
    ) -> bool {
        if self.archived() || self.modal_open() || !self.visible {
            return false;
        }
        let Some(Content::File(_, file)) = self.current().and_then(|pane| self.views.get(&pane.id))
        else {
            return false;
        };
        file.update(cx, |file, cx| file.dispatch_document(action, window, cx))
    }

    pub(super) fn pane_commands(&self, catalog: &mut Catalog, window: &mut Window, cx: &mut App) {
        let content = self.current().and_then(|p| self.views.get(&p.id));
        if self.archived_chat.is_some()
            || (!self.archived()
                && matches!(content, Some(Content::Chat(..) | Content::Subagent(..))))
        {
            catalog.section(
                "Find",
                [
                    command(Command::Find, "Find in Chat…", I::Search, cx),
                    command(Command::FindNext, "Find Next", I::ArrowDown, cx),
                    command(Command::FindPrevious, "Find Previous", I::ArrowUp, cx),
                ],
            );
            return;
        }
        if self.archived() {
            return;
        }
        match content {
            Some(Content::File(_, view)) => {
                let mut items = Vec::new();
                if view.read(cx).can_find(cx) {
                    items.push(command(Command::Find, "Find in File…", I::Search, cx));
                }
                let file = view.read(cx);
                for (title, icon, action) in [
                    ("Save", I::Save, Document::Save),
                    ("Go to Line…", I::ListOrdered, Document::GoToLine),
                ] {
                    if file.can_dispatch_document(action, cx) {
                        items.push((choice(&action, title, icon, cx), Target::Document(action)));
                    }
                }
                catalog.section("Find", items);
            }
            Some(Content::Browser(pane, view)) if pane.provider_id == "codevisor" => {
                let focus = view.read(cx).focus_handle(cx);
                let entries = |(title, icon, action)| {
                    if !view.read(cx).can_execute(action) {
                        return None;
                    }
                    pane_action(&focus, title, icon, action, window, cx)
                };
                catalog.section(
                    "Find",
                    [
                        ("Find on Page…", I::Search, Page::Find),
                        ("Find Next", I::ArrowDown, Page::Next),
                        ("Find Previous", I::ArrowUp, Page::Previous),
                    ]
                    .into_iter()
                    .filter_map(entries),
                );
                catalog.section("Browser", BROWSER.iter().copied().filter_map(entries));
            }
            Some(Content::Terminal(..)) => catalog.section(
                "Terminal",
                [command(
                    Command::ReloadTerminalConfig,
                    "Reload Ghostty Configuration",
                    I::RefreshCw,
                    cx,
                )],
            ),
            #[cfg(feature = "screen")]
            Some(Content::Screen(_, view)) => {
                let screen = view.read(cx);
                let focus = screen.focus_handle(cx);
                catalog.section(
                    "Simulator",
                    screen
                        .simulator_commands()
                        .into_iter()
                        .filter(|item| item.enabled)
                        .map(|item| {
                            let choice = crate::picker::Choice::new(item.title, item.icon)
                                .shortcut(Some(item.shortcut));
                            (choice, Target::Pane(focus.clone(), Box::new(item.command)))
                        }),
                );
            }
            _ => {}
        }
    }
}

fn pane_action(
    focus: &FocusHandle,
    title: &str,
    icon: I,
    action: impl Action,
    window: &Window,
    cx: &App,
) -> Option<Entry> {
    window.is_action_available_in(&action, focus, cx).then(|| {
        (
            choice(&action, title, icon, cx),
            Target::Pane(focus.clone(), Box::new(action)),
        )
    })
}
