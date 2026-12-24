use gpui::{ClipboardItem, Context, Div, Entity, Focusable, Window, prelude::*};
use gpui_component::input::{Paste, TextareaState};

pub fn file_paste<T: 'static>(
    surface: Div,
    editor: &Entity<TextareaState>,
    cx: &Context<T>,
    submit: impl Fn(&mut T, &ClipboardItem, &mut Window, &mut Context<T>) + 'static,
) -> Div {
    let editor = editor.clone();
    let submit = std::rc::Rc::new(submit);
    surface.capture_action(cx.listener(move |_, _: &Paste, window, cx| {
        let focus = editor.focus_handle(cx);
        if !focus.is_focused(window)
            || !editor.read(cx).is_editable()
            || editor.read(cx).is_composing()
            || cx.read_from_clipboard().is_some()
        {
            return;
        }
        let Some(read) = desktop_media::clipboard::files::request(cx) else {
            return;
        };
        cx.stop_propagation();
        let editor = editor.clone();
        let before = editor.read(cx).value();
        let submit = submit.clone();
        cx.spawn_in(window, async move |weak, cx| {
            let Some(files) = read.await else { return };
            let _ = weak.update_in(cx, |this, window, cx| {
                if window.is_window_active()
                    && focus.is_focused(window)
                    && focus.is_rendered(window)
                    && editor.read(cx).is_editable()
                    && !editor.read(cx).is_composing()
                    && editor.read(cx).value() == before
                {
                    submit(this, &files, window, cx);
                }
            });
        })
        .detach();
    }))
}
