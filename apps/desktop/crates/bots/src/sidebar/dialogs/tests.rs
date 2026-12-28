use super::*;
use gpui::{TestAppContext, div};
use gpui_component::Root;

struct Background;

impl Render for Background {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

#[test]
fn typing_replaces_the_existing_section_name_only_on_first_edit() {
    let mut app = TestAppContext::single();
    app.update(gpui_component::init);
    let (_, cx) = app.add_window_view(|window, cx| {
        let view = cx.new(|_| Background);
        Root::new(view, window, cx)
    });
    let name = "Café 🪴";
    let dialog = cx.update(|window, cx| {
        let view = cx.new(|cx| SectionName::new(Some(name), window, cx));
        sheet::present(&view, window, cx);
        view
    });

    cx.run_until_parked();
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        let input = dialog.read(cx).input.read(cx);
        assert!(input.focus_handle(cx).is_focused(window));
        assert_eq!(input.selected_value().as_ref(), name);
    });
    cx.simulate_input("Work");
    cx.update(|window, cx| window.draw(cx).clear(cx));
    cx.simulate_input("shop");
    dialog.read_with(cx, |view, cx| {
        assert_eq!(view.input.read(cx).value().as_str(), "Workshop");
    });
}
