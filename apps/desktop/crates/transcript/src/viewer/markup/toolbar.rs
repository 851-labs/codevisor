use super::{
    I, Markup, Resume, control,
    drawing::{COLORS, Tool},
};
use desktop_ui::row;
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, Disableable, Selectable};

impl Markup {
    pub(super) fn toolbar(&self, cx: &Context<Self>) -> Div {
        let mut bar = row()
            .w_full()
            .flex_none()
            .flex_wrap()
            .justify_center()
            .py(px(8.))
            .gap(px(4.))
            .border_t_1()
            .border_color(cx.theme().border);
        let busy = self.model_busy() || self.exporting.is_some();
        if self.model.is_some() {
            bar = bar.child(
                control("move-model", "Move Model", I::Rotate3d)
                    .disabled(busy)
                    .selected(self.moving())
                    .on_click(cx.listener(|editor, _, window, cx| editor.toggle_move(window, cx))),
            );
        }
        for (tool, name, glyph) in [
            (Tool::Pen, "Draw", I::Pencil),
            (Tool::Arrow, "Arrow", I::ArrowUpRight),
            (Tool::Rectangle, "Rectangle", I::RectangleHorizontal),
            (Tool::Oval, "Oval", I::Ellipse),
        ] {
            bar = bar.child(
                control(name, name, glyph)
                    .disabled(busy)
                    .selected(!self.moving() && self.drawing.tool == tool)
                    .on_click(cx.listener(move |editor, _, window, cx| {
                        editor.drawing.tool = tool;
                        if editor.moving() {
                            editor.finish_move(Resume::Draw, window, cx);
                        }
                        cx.notify();
                    })),
            );
        }
        for (index, (name, color)) in COLORS.into_iter().enumerate() {
            bar = bar.child(
                row()
                    .id(("ink", index))
                    .role(Role::Button)
                    .aria_selected(self.drawing.ink == index)
                    .aria_label(name)
                    .tab_index(0)
                    .focus_visible(|s| s.border_2().border_color(cx.theme().ring))
                    .cursor_pointer()
                    .justify_center()
                    .size(px(24.))
                    .rounded_full()
                    .when(self.drawing.ink == index, |ink| {
                        ink.border_2().border_color(cx.theme().foreground)
                    })
                    .child(
                        div()
                            .size(px(16.))
                            .rounded_full()
                            .bg(rgb(color))
                            .border_1()
                            .border_color(cx.theme().border),
                    )
                    .on_click(cx.listener(move |editor, _, _, cx| {
                        editor.drawing.ink = index;
                        cx.notify();
                    })),
            );
        }
        bar.child(
            control("undo", "Undo", I::Undo)
                .disabled(busy || self.drawing.marks.is_empty())
                .on_click(
                    cx.listener(|editor, _, window, cx| editor.edit_history(false, window, cx)),
                ),
        )
        .child(
            control("redo", "Redo", I::Redo)
                .disabled(busy || !self.drawing.can_redo())
                .on_click(
                    cx.listener(|editor, _, window, cx| editor.edit_history(true, window, cx)),
                ),
        )
    }
}
