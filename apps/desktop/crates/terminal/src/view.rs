use alacritty_terminal::{term::ClipboardType, vte::ansi::CursorShape};
use gpui::{
    Context, ElementInputHandler, IntoElement, MouseButton, MouseMoveEvent, Render, WeakEntity,
    Window, canvas, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, input,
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
    Reset,
    ReadOnly,
    Reconnect,
    Restart,
}

impl TerminalPane {
    fn dismiss_paste_warning(
        &mut self,
        _: &gpui::ClickEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.paste_interrupted = false;
        cx.notify();
    }

    fn menu_item(&self, action: Menu, weak: WeakEntity<Self>) -> PopupMenuItem {
        let label = match action {
            Menu::Copy => "Copy",
            Menu::Paste => "Paste",
            Menu::SelectAll => "Select All",
            Menu::Reset => "Reset Terminal",
            Menu::ReadOnly => "Terminal Read-only",
            Menu::Reconnect => "Reconnect",
            Menu::Restart => "Restart Terminal",
        };
        let enabled = match action {
            Menu::Paste => self.writable(),
            Menu::ReadOnly => self.worker.is_some() && !self.session.output_only(),
            Menu::Restart => self.can_restart(),
            Menu::Reconnect => !self.exited,
            _ => true,
        };
        let sender = self.worker.as_ref().map(|worker| worker.commands.clone());
        PopupMenuItem::new(label)
            .disabled(!enabled)
            .checked(matches!(action, Menu::ReadOnly) && self.read_only)
            .on_click(move |_, window, cx| {
                let _ =
                    weak.update(cx, |pane, cx| {
                        if matches!(
                            action,
                            Menu::Restart | Menu::Reconnect | Menu::Paste | Menu::ReadOnly
                        ) && !sender.as_ref().zip(pane.worker.as_ref()).is_some_and(
                            |(previous, current)| previous.same_channel(&current.commands),
                        ) {
                            return;
                        }
                        match action {
                            Menu::Copy => pane.command(Command::Copy(ClipboardType::Clipboard)),
                            Menu::Paste => pane.paste_clipboard(window, cx),
                            Menu::SelectAll => pane.select(Local::SelectAll),
                            Menu::Reset => pane.reset(cx),
                            Menu::ReadOnly => pane.set_read_only(!pane.read_only, cx),
                            Menu::Reconnect => pane.reconnect(),
                            Menu::Restart => pane.restart(window, cx),
                        }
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

    fn surface(
        &self,
        active: bool,
        hover: Option<std::ops::Range<usize>>,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let entity = cx.entity();
        let view = entity.clone();
        let handle = self.handle.clone();
        let cursor = self.cursor(active);
        let screen = self.screen.clone();
        let ime = self.ime.clone();
        let font_size = self.font_size;
        let metrics = self.font.metrics;
        let face = self.font.face.clone();
        canvas(
            move |bounds, window, cx| {
                let geometry = Geometry::fit(bounds, metrics, font_size, window.scale_factor());
                if let Some(viewport) = geometry.viewport(Theme::current(cx)) {
                    view.update(cx, |pane, _cx| {
                        pane.layout(geometry, viewport);
                        #[cfg(target_os = "macos")]
                        pane.layout_drop_target(bounds, window, _cx);
                    });
                } else {
                    view.update(cx, |pane, _| pane.clear_drop_target());
                }
                geometry
            },
            move |bounds, geometry, window, cx| {
                #[cfg(target_os = "linux")]
                crate::drops::Target::watch(entity.clone(), window);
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
                        hover,
                    }
                    .paint(bounds, &face, window, cx);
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
        if !self.visible {
            return div().size_full().into_any_element();
        }
        let active = self.focused(window);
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

        let hover = self
            .link_under_pointer(window.mouse_position(), window.modifiers(), cx)
            .map(|link| link.cells);
        let mut pane = div()
            .id("terminal")
            .size_full()
            .relative()
            .flex()
            .flex_col()
            .overflow_hidden()
            .bg(cx.theme().background)
            .cursor(
                self.screen
                    .as_ref()
                    .map_or(gpui::CursorStyle::IBeam, |s| s.pointer),
            )
            .when(hover.is_some(), |pane| pane.cursor_pointer())
            .track_focus(&self.handle)
            .key_context("Terminal")
            .on_action(cx.listener(Self::zoom))
            .on_action(cx.listener(|pane, _: &crate::keyboard::Clear, _, _| pane.clear()))
            .on_action(cx.listener(|pane, _: &input::Copy, _, _| {
                pane.command(Command::Copy(ClipboardType::Clipboard))
            }))
            .on_action(
                cx.listener(|pane, _: &input::Paste, window, cx| pane.paste_clipboard(window, cx)),
            )
            .on_action(
                cx.listener(|pane, _: &crate::keyboard::PasteSelection, window, cx| {
                    if cfg!(target_os = "windows") {
                        pane.paste_clipboard(window, cx);
                    } else {
                        pane.paste_selection(window, cx);
                    }
                }),
            )
            .on_action(
                cx.listener(|pane, _: &input::SelectAll, _, _| pane.select(Local::SelectAll)),
            )
            .on_key_down(cx.listener(Self::key_down))
            .on_key_up(cx.listener(Self::key_up))
            .on_any_mouse_down(cx.listener(Self::mouse_down))
            .on_mouse_move(cx.listener(Self::mouse_move))
            .on_modifiers_changed(cx.listener(Self::modifiers_changed))
            .on_hover(cx.listener(|_, _, _, cx| cx.notify()))
            .on_scroll(cx.listener(Self::wheel))
            .map(|d| {
                #[cfg(target_os = "linux")]
                let d = d.on_drag_move(cx.listener(Self::prepare_external_text));
                d
            })
            .on_drop(cx.listener(Self::paste_paths))
            .on_drop(cx.listener(Self::paste_workspace_path))
            .on_drop(cx.listener(Self::paste_workspace_link))
            .child(self.surface(active, hover, cx));

        for button in MouseButton::all() {
            pane = pane
                .on_mouse_up(button, cx.listener(Self::mouse_up))
                .on_mouse_up_out(button, cx.listener(Self::mouse_up));
        }
        let mut pane = self.accessible(pane, window, cx);
        let paste_warning = self.paste_interrupted && self.status.is_none();
        if let Some(status) = self.status.as_deref().or_else(|| {
            paste_warning.then_some("Paste interrupted. Check the terminal before continuing.")
        }) {
            pane = pane.child(
                div()
                    .id("terminal-status")
                    .role(gpui::Role::Status)
                    .when(self.exited, |div| div.flex_none())
                    .when(!self.exited, |div| {
                        div.absolute().left(px(0.)).bottom(px(0.))
                    })
                    .w_full()
                    .px(px(6.))
                    .py(px(2.))
                    .bg(cx.theme().background)
                    .font_family(self.font.face.family.clone())
                    .text_size(px(self.font_size))
                    .text_color(cx.theme().muted_foreground)
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .child(format!("[codevisor] {status}"))
                    .when(paste_warning, |row| {
                        let dismiss = cx.listener(Self::dismiss_paste_warning);
                        row.child(
                            div()
                                .id("dismiss-interrupted-paste")
                                .role(gpui::Role::Button)
                                .aria_label("Dismiss paste warning")
                                .text_color(cx.theme().foreground)
                                .cursor_pointer()
                                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                                .on_click(cx.listener(Self::dismiss_paste_warning))
                                .on_a11y_action(
                                    gpui::AccessibleAction::Click,
                                    move |_, window, cx| {
                                        if !window.has_active_prompt() && !cx.has_active_drag() {
                                            dismiss(&gpui::ClickEvent::default(), window, cx);
                                        }
                                    },
                                )
                                .child("Dismiss"),
                        )
                    })
                    .when_some(self.recovery.as_ref(), |row, recovery| {
                        let label = recovery.label();
                        let session = self.session.clone();
                        row.child(
                            div()
                                .id("terminal-recover")
                                .role(gpui::Role::Button)
                                .aria_label(label)
                                .text_color(cx.theme().accent_foreground)
                                .bg(cx.theme().accent)
                                .rounded(px(4.))
                                .px(px(8.))
                                .py(px(3.))
                                .cursor_pointer()
                                .child(label)
                                .on_mouse_down(gpui::MouseButton::Left, |_, _, cx| {
                                    cx.stop_propagation()
                                })
                                .on_click(cx.listener(move |pane, _, w, cx| {
                                    if session.same_binding(&pane.session) {
                                        pane.recover(w, cx);
                                    }
                                })),
                        )
                    }),
            );
        }
        if self.mouse_captured(window.modifiers()) {
            return pane.into_any_element();
        }
        let entity = cx.entity();
        pane.context_menu(move |menu, _, cx| {
            let pane = entity.read(cx);
            let item = |action| pane.menu_item(action, entity.downgrade());
            let has_selection = pane.screen.as_ref().is_some_and(|s| s.selection.is_some());
            menu.when(has_selection, |menu| menu.item(item(Menu::Copy)))
                .item(item(Menu::Paste))
                .item(item(Menu::SelectAll))
                .separator()
                .item(item(Menu::Reset))
                .when(
                    !pane.session.output_only() && pane.worker.is_some(),
                    |menu| menu.item(item(Menu::ReadOnly)),
                )
                .when(!pane.exited && pane.status.is_some(), |menu| {
                    menu.item(item(Menu::Reconnect))
                })
                .when(pane.session.owned() && pane.worker.is_some(), |menu| {
                    menu.separator().item(item(Menu::Restart))
                })
        })
        .into_any_element()
    }
}
