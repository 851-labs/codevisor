use super::{Action, cancel, shortcut};
use desktop_ui::{column, muted, row};
use gpui::{
    App, Context, EventEmitter, FocusHandle, Focusable, FontWeight, KeyBinding, KeyDownEvent,
    NoAction, PromptButton, PromptLevel, PromptResponse, Role, SharedString, Window, div,
    prelude::*, px, rgba,
};
use gpui_component::ActiveTheme;

pub(crate) fn install(cx: &mut App) {
    cx.bind_keys(
        ["tab", "shift-tab"].map(|key| KeyBinding::new(key, NoAction, Some("DesktopPrompt"))),
    );
    cx.set_prompt_builder(|level, title, detail, buttons, handle, w, cx| {
        let prompt = cx.new(|cx| Dialog {
            title: title.to_owned().into(),
            detail: detail.map(|d| d.to_owned().into()),
            level,
            buttons: buttons.to_vec(),
            focus: (0..buttons.len().max(1))
                .map(|_| cx.focus_handle())
                .collect(),
        });
        handle.with_view(prompt, w, cx)
    });
}

struct Dialog {
    title: SharedString,
    detail: Option<SharedString>,
    level: PromptLevel,
    buttons: Vec<PromptButton>,
    focus: Vec<FocusHandle>,
}

impl EventEmitter<PromptResponse> for Dialog {}
impl Focusable for Dialog {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus[cancel(&self.buttons).unwrap_or(0)].clone()
    }
}
impl Dialog {
    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let k = &event.keystroke;
        let m = k.modifiers;
        if !event.is_held
            && !m.control
            && !m.alt
            && !m.platform
            && !m.function
            && let Some(current) = self.focus.iter().position(|h| h.is_focused(window))
            && let Some(action) = shortcut(&self.buttons, current, &k.key, m.shift)
        {
            match action {
                Action::Choose(i) => cx.emit(PromptResponse(i)),
                Action::Move(i) => window.focus(&self.focus[i], cx),
            }
        }
        cx.stop_propagation();
        window.prevent_default();
    }
}

impl Render for Dialog {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let t = cx.theme();
        let hover = t.foreground.opacity(0.07);
        let accent = t.primary;
        let alert = self.level != PromptLevel::Info;
        let panel = column()
            .id("prompt")
            .key_context("DesktopPrompt")
            .role(if alert {
                Role::AlertDialog
            } else {
                Role::Dialog
            })
            .aria_label(self.title.clone())
            .on_key_down(cx.listener(Self::key))
            .w(px(420.))
            .max_w_full()
            .max_h_full()
            .p(px(20.))
            .gap(px(10.))
            .rounded(px(14.))
            .border_1()
            .border_color(t.border)
            .shadow_xl()
            .bg(t.background)
            .text_color(t.foreground)
            .child(
                column()
                    .id("description")
                    .overflow_y_scroll()
                    .min_h_0()
                    .w_full()
                    .gap(px(8.))
                    .child(
                        div()
                            .w_full()
                            .whitespace_normal()
                            .text_size(px(16.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .line_height(px(21.))
                            .child(self.title.clone()),
                    )
                    .when_some(self.detail.clone(), |d, text| {
                        d.child(
                            muted(text, cx)
                                .w_full()
                                .whitespace_normal()
                                .text_size(px(13.))
                                .line_height(px(19.)),
                        )
                    }),
            )
            .child(
                row()
                    .mt(px(6.))
                    .w_full()
                    .flex_wrap()
                    .flex_none()
                    .justify_end()
                    .gap(px(8.))
                    .children(self.buttons.iter().enumerate().map(|(id, button)| {
                        let label = button.label().clone();
                        row()
                            .id(id)
                            .role(Role::Button)
                            .aria_label(label.clone())
                            .track_focus(&self.focus[id])
                            .h(px(32.))
                            .min_w(px(76.))
                            .px(px(12.))
                            .rounded(px(8.))
                            .border_1()
                            .border_color(t.border)
                            .focus(move |s| s.border_color(accent).bg(accent.opacity(0.1)))
                            .hover(move |s| s.bg(hover))
                            .cursor_pointer()
                            .justify_center()
                            .text_size(px(13.))
                            .font_weight(FontWeight::MEDIUM)
                            .child(label)
                            .on_click(cx.listener(move |_, _, _, cx| {
                                cx.stop_propagation();
                                cx.emit(PromptResponse(id));
                            }))
                    })),
            );
        div()
            .size_full()
            .occlude()
            .flex()
            .items_center()
            .justify_center()
            .p(px(18.))
            .bg(rgba(0x00000055))
            .child(panel)
    }
}
