use super::super::{dismiss_on_navigation, items};
use crate::{desk::Command, layout::Layout};
use gpui::{
    Context, Entity, FocusHandle, KeyBinding, TestAppContext, VisualTestContext, Window, div,
    prelude::*, px,
};
use gpui_component::menu::{ContextMenuExt, PopupMenuItem};

struct Tabs {
    layout: Layout,
    row: FocusHandle,
    content: FocusHandle,
    confirmed: bool,
    closed: Vec<String>,
}

impl Tabs {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut layout = Layout::default();
        layout.reconcile(["main", "side", "file"]);
        layout.select("side");
        let row = cx.focus_handle();
        row.focus(window, cx);
        Self {
            layout,
            row,
            content: cx.focus_handle(),
            confirmed: false,
            closed: Vec::new(),
        }
    }

    fn command(&mut self, command: &Command, window: &mut Window, cx: &mut Context<Self>) {
        if self.layout.apply_tab_command(*command, Some("main")) {
            self.content.focus(window, cx);
        } else if *command == Command::Close {
            self.closed.push(self.layout.focus.clone());
        }
        cx.notify();
    }
}

impl Render for Tabs {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let owner = cx.weak_entity();
        let row = div()
            .id("side")
            .track_focus(&self.row)
            .w(px(180.))
            .h(px(32.))
            .context_menu(move |menu, window, cx| {
                let tabs = owner.upgrade().unwrap();
                dismiss_on_navigation(&tabs, |t| t.layout.focus.clone(), &menu, window, cx);
                let target = owner.clone();
                let close = PopupMenuItem::element(|_, _| div().child("Close Tab"))
                    .action(Box::new(Command::Close))
                    .on_click(move |_, _, cx| {
                        target.update(cx, |tabs, _| tabs.confirmed = true).unwrap();
                    });
                menu.item(items::present(close, window, cx))
            });
        div()
            .size_full()
            .key_context("Desktop")
            .on_action(cx.listener(Self::command))
            .child(row)
            .child(div().track_focus(&self.content))
    }
}

fn open(app: &mut TestAppContext) -> (Entity<Tabs>, FocusHandle, &mut VisualTestContext) {
    app.update(|cx| {
        gpui_component::init(cx);
        cx.bind_keys([
            KeyBinding::new("cmd-2", Command::SelectTab(1), Some("Desktop")),
            KeyBinding::new("cmd-3", Command::SelectTab(2), Some("Desktop")),
            KeyBinding::new("cmd-w", Command::Close, Some("Desktop")),
        ]);
    });
    let (tabs, cx) = app.add_window_view(Tabs::new);
    cx.update(|window, cx| window.draw(cx).clear(cx));
    cx.simulate_keystrokes("shift-f10");
    let menu = cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        let menu = window.focused(cx).unwrap();
        assert_ne!(menu, tabs.read(cx).row);
        assert!(menu.is_rendered(window));
        menu
    });
    (tabs, menu, cx)
}

#[test]
fn switching_tabs_dismisses_the_old_menu_before_close_reaches_the_new_tab() {
    let mut app = TestAppContext::single();
    let (tabs, menu, cx) = open(&mut app);
    cx.simulate_keystrokes("cmd-3");
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        assert_eq!(tabs.read(cx).layout.focus, "file");
        assert!(!menu.is_rendered(window));
        assert!(tabs.read(cx).content.is_focused(window));
    });
    cx.simulate_keystrokes("cmd-w");
    tabs.read_with(cx, |tabs, _| {
        assert_eq!(tabs.closed, ["file"]);
        assert!(!tabs.confirmed);
    });
}

#[test]
fn reselecting_the_same_tab_keeps_arrow_and_return_on_the_menu_handler() {
    let mut app = TestAppContext::single();
    let (tabs, menu, cx) = open(&mut app);
    cx.simulate_keystrokes("cmd-2 down enter");
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        let tabs = tabs.read(cx);
        assert!(tabs.confirmed);
        assert!(tabs.closed.is_empty());
        assert!(!menu.is_rendered(window));
        assert!(tabs.row.is_focused(window));
    });
}
