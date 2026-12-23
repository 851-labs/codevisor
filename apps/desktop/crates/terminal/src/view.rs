use alacritty_terminal::{term::TermMode, vte::ansi::CursorShape};
use gpui::{
    Context, ElementInputHandler, IntoElement, MouseButton, MouseMoveEvent, Render, WeakEntity,
    Window, canvas, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme,
    menu::{ContextMenuExt, PopupMenuItem},
};

use crate::{
    TerminalPane,
    colors::Theme,
    engine::Command,
    paint::{Geometry, Grid},
    screen::Local,
};

#[derive(Clone, Copy)]
enum Menu {
    Copy,
    Paste,
    SelectAll,
    Clear,
    Reconnect,
    Restart,
}

impl TerminalPane {
    fn menu_item(&self, action: Menu, weak: WeakEntity<Self>) -> PopupMenuItem {
        let label = match action {
            Menu::Copy => "Copy",
            Menu::Paste => "Paste",
            Menu::SelectAll => "Select All",
            Menu::Clear => "Clear",
            Menu::Reconnect => "Reconnect",
            Menu::Restart => "Restart Terminal",
        };
        let enabled = match action {
            Menu::Copy => self.screen.as_ref().is_some_and(|s| s.selection.is_some()),
            Menu::Paste | Menu::Clear | Menu::Reconnect => !self.exited,
            _ => true,
        };
        PopupMenuItem::new(label)
            .disabled(!enabled)
            .on_click(move |_, window, cx| {
                let _ = weak.update(cx, |pane, cx| match action {
                    Menu::Copy => pane.command(Command::Local(Local::Copy)),
                    Menu::Paste => pane.paste_clipboard(window, cx),
                    Menu::SelectAll => pane.command(Command::Local(Local::SelectAll)),
                    Menu::Clear => pane.clear(),
                    Menu::Reconnect => pane.reconnect(),
                    Menu::Restart => pane.restart(window, cx),
                });
            })
    }

    fn cursor(&self, active: bool) -> CursorShape {
        let Some(screen) = &self.screen else {
            return CursorShape::Hidden;
        };
        if self.exited || !self.ime.text.is_empty() || screen.cursor.shape == CursorShape::Hidden {
            CursorShape::Hidden
        } else if !active {
            CursorShape::HollowBlock
        } else if self.cursor_on {
            screen.cursor.shape
        } else {
            CursorShape::Hidden
        }
    }

    fn surface(&self, active: bool, cx: &Context<Self>) -> impl IntoElement + use<> {
        let entity = cx.entity();
        let view = entity.clone();
        let handle = self.handle.clone();
        let cursor = self.cursor(active);
        let screen = self.screen.clone();
        let ime = self.ime.clone();
        canvas(
            move |bounds, window, cx| {
                let geometry = Geometry::measure(bounds, window, cx);
                if let Some(viewport) = geometry.viewport(Theme::current(cx)) {
                    view.update(cx, |pane, _| pane.layout(geometry, viewport));
                }
                geometry
            },
            move |bounds, geometry, window, cx| {
                window.handle_input(
                    &handle,
                    ElementInputHandler::new(bounds, entity.clone()),
                    cx,
                );
                window.on_mouse_event(move |event: &MouseMoveEvent, phase, window, cx| {
                    if phase.bubble()
                        && !bounds.contains(&event.position)
                        && entity.read(cx).dragging()
                    {
                        entity.update(cx, |pane, cx| pane.mouse_move(event, window, cx));
                    }
                });
                if let Some(screen) = screen {
                    Grid {
                        screen: &screen,
                        geometry,
                        cursor,
                        ime: &ime,
                    }
                    .paint(window, cx);
                }
            },
        )
        .size_full()
        .flex_1()
        .min_h_0()
    }
}

impl Render for TerminalPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let active = self.visible && self.handle.is_focused(window) && window.is_window_active();
        let blinking = self
            .screen
            .as_ref()
            .is_some_and(|s| s.blink && s.cursor.shape != CursorShape::Hidden && s.offset == 0);
        self.blink(
            active && blinking && !self.exited && self.worker.is_some(),
            cx,
        );
        if std::mem::take(&mut self.bell) && active {
            window.play_system_bell();
        }

        let mut pane = div()
            .id("terminal")
            .size_full()
            .relative()
            .flex()
            .flex_col()
            .overflow_hidden()
            .bg(cx.theme().background)
            .cursor_text()
            .track_focus(&self.handle)
            .key_context("Terminal")
            .on_key_down(cx.listener(Self::key_down))
            .on_key_up(cx.listener(Self::key_up))
            .on_any_mouse_down(cx.listener(Self::mouse_down))
            .on_mouse_move(cx.listener(Self::mouse_move))
            .on_scroll(cx.listener(Self::wheel))
            .on_drop(cx.listener(Self::paste_paths))
            .child(self.surface(active, cx));

        for button in [MouseButton::Left, MouseButton::Middle, MouseButton::Right] {
            pane = pane
                .on_mouse_up(button, cx.listener(Self::mouse_up))
                .on_mouse_up_out(button, cx.listener(Self::mouse_up));
        }
        if let Some(status) = self.status.clone() {
            pane = pane.child(
                div()
                    .when(self.exited, |div| div.flex_none())
                    .when(!self.exited, |div| {
                        div.absolute().left(px(0.)).bottom(px(0.))
                    })
                    .w_full()
                    .px(px(6.))
                    .py(px(2.))
                    .bg(cx.theme().background)
                    .font_family(cx.theme().mono_font_family.clone())
                    .text_size(px(11.7))
                    .text_color(cx.theme().muted_foreground)
                    .child(format!("[codevisor] {status}")),
            );
        }
        if self.mode().intersects(TermMode::MOUSE_MODE) && !window.modifiers().shift {
            return pane.into_any_element();
        }
        let entity = cx.entity();
        pane.context_menu(move |menu, _, cx| {
            let pane = entity.read(cx);
            let item = |action| pane.menu_item(action, entity.downgrade());
            menu.item(item(Menu::Copy))
                .item(item(Menu::Paste))
                .item(item(Menu::SelectAll))
                .separator()
                .item(item(Menu::Clear))
                .item(item(Menu::Reconnect))
                .item(item(Menu::Restart))
        })
        .into_any_element()
    }
}
