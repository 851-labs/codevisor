use super::*;
use gpui::{Modifiers, TestAppContext, VisualTestContext, point, size};

struct Tab {
    picker: Entity<Picker>,
    choices: Vec<Option<usize>>,
}

impl Tab {
    fn new(window: &mut Window, cx: &mut Context<Self>) -> Self {
        let items = vec![
            Item::new("Side Chat", "").terms("new chat"),
            Item::new("Browser", ""),
            Item::new("Terminal", ""),
            Item::new("File", "").terms("open file"),
            Item::new("Changes", ""),
        ];
        let picker = cx.new(|cx| {
            Picker::new(
                items,
                desktop_ui::choices::Labels {
                    prompt: "Search",
                    search: "Search new tab options",
                    empty: "No matching options",
                },
                window,
                cx,
            )
            .with_inline_navigation(cx)
        });
        cx.subscribe(&picker, |this, _, event, _| {
            this.choices.push(match event {
                Pick::Selected(i) => Some(*i),
                Pick::Cancel => None,
            });
        })
        .detach();
        picker.update(cx, |picker, cx| picker.focus(window, cx));
        Self {
            picker,
            choices: vec![],
        }
    }
}

impl Render for Tab {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        column().w(px(220.)).h(px(161.)).child(self.picker.clone())
    }
}

fn mount(app: &mut TestAppContext) -> (Entity<Tab>, &mut VisualTestContext) {
    app.update(gpui_component::init);
    let (tab, cx) = app.add_window_view(Tab::new);
    cx.simulate_resize(size(px(350.), px(260.)));
    cx.update(|window, cx| window.draw(cx).clear(cx));
    (tab, cx)
}

#[test]
fn escape_clears_inline_search_and_keeps_the_picker_ready_for_navigation() {
    let mut app = TestAppContext::single();
    let (tab, cx) = mount(&mut app);
    cx.simulate_input("open");
    cx.simulate_keystrokes("enter escape up enter");
    cx.simulate_input("missing");
    cx.simulate_keystrokes("enter escape enter");
    tab.read_with(cx, |tab, _| {
        assert_eq!(tab.choices, [Some(3), Some(4), Some(0)]);
    });
}

#[test]
fn return_obeys_the_last_pointer_or_keyboard_highlight() {
    let mut app = TestAppContext::single();
    let (tab, cx) = mount(&mut app);
    let position = point(px(100.), px(97.));
    cx.simulate_mouse_move(position, None, Modifiers::none());
    cx.simulate_keystrokes("enter down");
    cx.simulate_mouse_move(position, None, Modifiers::none());
    cx.simulate_keystrokes("enter");
    tab.read_with(cx, |tab, _| {
        assert_eq!(tab.choices, [Some(2), Some(3)]);
    });
}
