use super::*;
use gpui::{Focusable, TestAppContext, VisualTestContext};
use gpui_component::{Root, input::Input};

struct Form {
    name: Entity<InputState>,
    trigger: FocusHandle,
}

impl EventEmitter<DismissEvent> for Form {}

impl Sheet for Form {
    fn focus(&self, cx: &App) -> Option<FocusHandle> {
        Some(self.name.read(cx).focus_handle(cx))
    }

    fn submit(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        cx.emit(DismissEvent);
    }
}

impl Render for Form {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .child(Input::new(&self.name))
            .child(div().track_focus(&self.trigger).child("Edit Mascot"))
    }
}

fn form(window: &mut Window, cx: &mut App) -> Entity<Form> {
    cx.new(|cx| Form {
        name: input("", "Bot name", window, cx),
        trigger: cx.focus_handle(),
    })
}

fn draw(cx: &mut VisualTestContext) {
    cx.run_until_parked();
    cx.update(|window, cx| window.draw(cx).clear(cx));
}

#[test]
fn finishing_or_canceling_a_nested_sheet_returns_typing_to_the_bot_name() {
    for apply in [true, false] {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (_, cx) = app.add_window_view(|window, cx| {
            let view = cx.new(|cx| Form {
                name: input("", "Root", window, cx),
                trigger: cx.focus_handle(),
            });
            Root::new(view, window, cx)
        });
        let parent = cx.update(|window, cx| {
            let dialog = form(window, cx);
            present(&dialog, window, cx);
            dialog
        });
        draw(cx);
        let child = cx.update(|window, cx| {
            let child = form(window, cx);
            parent.update(cx, |parent, cx| {
                parent.trigger.focus(window, cx);
                parent.present_child(&child, window, cx);
            });
            child
        });
        draw(cx);
        cx.update(|window, cx| {
            child.update(cx, |form, cx| {
                if apply {
                    form.submit(window, cx);
                } else {
                    form.cancel(window, cx);
                }
            });
        });
        draw(cx);
        cx.update(|window, cx| {
            assert!(parent.read(cx).focus(cx).unwrap().is_focused(window));
        });
        cx.simulate_input("Mint");
        parent.read_with(cx, |form, cx| {
            assert_eq!(form.name.read(cx).value().as_str(), "Mint")
        });
    }
}
