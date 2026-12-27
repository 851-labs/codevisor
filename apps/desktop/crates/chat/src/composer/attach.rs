use super::attach_icon;
use crate::{ChatPane, menu::Kind};
use desktop_ui::{row, system_icon};
use gpui::{
    AccessibleAction, Anchor, App, Context, FocusHandle, Focusable, FontWeight, InputPreference,
    Interactivity, Modifiers, RenderOnce, StyleRefinement, Window, prelude::*, px,
};
use gpui_component::{
    Disableable, Sizable,
    button::{Button, ButtonVariants},
    dialog::{Cancel, Confirm},
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName;
use std::rc::Rc;

type ItemHandler = Rc<dyn Fn(&bool, &mut Window, &mut App)>;
type OpenChange = Rc<dyn Fn(bool, &mut App)>;

#[derive(IntoElement)]
pub struct AttachButton {
    button: Button,
    disabled: bool,
    change: OpenChange,
    pick: ItemHandler,
    controls: Option<(bool, ItemHandler)>,
    editor: Option<FocusHandle>,
}

impl AttachButton {
    pub fn new<T: 'static>(
        cx: &Context<T>,
        disabled: bool,
        change: fn(&mut T, bool, &mut Context<T>),
        pick: fn(&mut T, bool, &mut Window, &mut Context<T>),
    ) -> Self {
        let owner = cx.weak_entity();
        Self {
            button: Button::new("attach")
                .ghost()
                .xsmall()
                .size(px(26.))
                .rounded_full()
                .accessibility_label("Attach")
                .tooltip("Attach"),
            disabled,
            change: Rc::new(move |open, cx| {
                let _ = owner.update(cx, |this, cx| change(this, open, cx));
            }),
            pick: Rc::new(cx.listener(move |this, photos: &bool, window, cx| {
                pick(this, *photos, window, cx);
            })),
            controls: None,
            editor: None,
        }
    }
}

impl ChatPane {
    pub(super) fn attach_button(&self, cx: &Context<Self>) -> AttachButton {
        let mut button = AttachButton::new(
            cx,
            !self.can_open_attachments(cx),
            |this, open, cx| {
                if open {
                    this.recall_task = None;
                }
                this.menu.set_attach_open(open);
                cx.notify();
            },
            |this, photos, window, cx| {
                if this.can_choose_attachment(cx) {
                    this.close_menu(window, cx);
                    this.browse(photos, window, cx);
                }
            },
        );
        button.editor = Some(self.editor.focus_handle(cx));
        if let Some(show) = self.bot_model_toggle() {
            let toggle = cx.listener(|this, show: &bool, window, cx| {
                if this.can_choose_attachment(cx) && this.bot_model_toggle() == Some(*show) {
                    this.close_menu(window, cx);
                    this.menu.bot_controls = *show;
                }
            });
            button.controls = Some((show, Rc::new(toggle)));
        }
        button
    }

    fn can_open_attachments(&self, cx: &App) -> bool {
        !self.api.client.is_runner() && self.busy.is_none() && self.can_compose(cx)
    }

    fn can_choose_attachment(&self, cx: &App) -> bool {
        self.menu.kind == Some(Kind::Attach) && self.can_open_attachments(cx)
    }
}

#[derive(Default)]
struct Trigger {
    menu: Option<FocusHandle>,
    open: bool,
}

impl Styled for AttachButton {
    fn style(&mut self) -> &mut StyleRefinement {
        self.button.style()
    }
}

impl InteractiveElement for AttachButton {
    fn interactivity(&mut self) -> &mut Interactivity {
        self.button.interactivity()
    }
}

impl StatefulInteractiveElement for AttachButton {}

impl RenderOnce for AttachButton {
    fn render(mut self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let icon = if matches!(self.controls, Some((true, _))) {
            system_icon("plus", IconName::Plus, 18)
                .points(15)
                .weight(FontWeight::SEMIBOLD)
        } else {
            attach_icon(cx)
        };
        let focus = window
            .use_state(cx, |_, cx| cx.focus_handle())
            .read(cx)
            .clone();
        self.button = self.button.child(icon).track_focus(&focus);
        if self.disabled {
            return self
                .button
                .disabled(true)
                .aria_expanded(false)
                .into_any_element();
        }
        let state = window.use_state(cx, |_, cx| {
            let change = self.change.clone();
            cx.on_release(move |trigger: &mut Trigger, cx| {
                if trigger.open {
                    change(false, cx);
                }
            })
            .detach();
            Trigger::default()
        });
        self.button = self.button.aria_expanded(state.read(cx).open);
        let target = state.clone();
        let this = self.on_a11y_action(AccessibleAction::Click, move |_, window, cx| {
            if window.has_active_prompt() || cx.has_active_drag() {
                return;
            }
            if let Some(menu) = target.read(cx).menu.clone() {
                menu.dispatch_action(&Cancel, window, cx);
            } else if !target.read(cx).open {
                focus.dispatch_action(&Confirm { secondary: false }, window, cx);
            }
        });
        let trigger = state.clone();
        this.button
            .dropdown_menu_with_anchor(Anchor::BottomLeft, move |menu, _, cx| {
                trigger.update(cx, |state, cx| state.menu = Some(menu.focus_handle(cx)));
                let menu = menu
                    .accessibility_label("Attachments")
                    .when_some(this.editor.clone(), |menu, editor| {
                        menu_tabs(menu.focus_handle(cx), cx);
                        menu.action_context(editor)
                    })
                    .item(item(
                        "Photos",
                        "photo.on.rectangle",
                        IconName::Images,
                        true,
                        &this.pick,
                    ))
                    .item(item("Files", "folder", IconName::Folder, false, &this.pick));
                let Some((show, toggle)) = &this.controls else {
                    return menu;
                };
                let title = if *show {
                    "Show model controls"
                } else {
                    "Hide model controls"
                };
                menu.item(item(
                    title,
                    "slider.horizontal.3",
                    IconName::SlidersHorizontal,
                    *show,
                    toggle,
                ))
            })
            .on_open_change(move |open, _, cx| {
                state.update(cx, |state, _| {
                    state.open = *open;
                    if !*open {
                        state.menu = None;
                    }
                });
                (this.change)(*open, cx);
            })
            .into_any_element()
    }
}

fn item(
    title: &'static str,
    symbol: &'static str,
    fallback: IconName,
    value: bool,
    pick: &ItemHandler,
) -> PopupMenuItem {
    let pick = pick.clone();
    PopupMenuItem::element(move |_, _| {
        let side = if cfg!(target_os = "macos") { 28 } else { 18 };
        let icon = system_icon(symbol, fallback, side).points(16);
        row()
            .gap(px(6.))
            .whitespace_nowrap()
            .child(row().size(px(28.)).flex_none().justify_center().child(icon))
            .child(title)
    })
    .accessibility_label(title)
    .on_click(move |_, window, cx| pick(&value, window, cx))
}

fn menu_tabs(menu: FocusHandle, cx: &mut Context<PopupMenu>) {
    let keys = cx.intercept_keystrokes(move |event, window, cx| {
        let key = &event.keystroke;
        if key.key != "tab"
            || !key.modifiers.is_subset_of(&Modifiers::shift())
            || event.input_preference == InputPreference::CharacterInput
            || !menu.is_focused(window)
        {
            return;
        }
        if !key.modifiers.shift {
            menu.dispatch_action(&Confirm { secondary: false }, window, cx);
        }
        window.prevent_default();
        cx.stop_propagation();
    });
    cx.on_release(move |_, _| drop(keys)).detach();
}

#[cfg(all(test, feature = "ui-frames"))]
mod tests {
    use super::*;
    use gpui::{TestAppContext, VisualTestContext, div, point};
    use serde_json::Value;

    #[derive(Debug, PartialEq)]
    enum Event {
        Open(bool),
        Pick(bool),
        Controls(bool),
    }

    #[derive(Default)]
    struct Composer {
        editor: Option<FocusHandle>,
        show_controls: Option<bool>,
        disabled: bool,
        events: Vec<Event>,
    }

    impl Render for Composer {
        fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let mut button = AttachButton::new(
                cx,
                self.disabled,
                |this, open, _| this.events.push(Event::Open(open)),
                |this, photos, _, _| this.events.push(Event::Pick(photos)),
            );
            button.editor = self.editor.clone();
            if let Some(show) = self.show_controls {
                let toggle = cx.listener(|this, show: &bool, _, _| {
                    this.events.push(Event::Controls(*show));
                });
                button.controls = Some((show, Rc::new(toggle)));
            }
            div()
                .size_full()
                .when_some(self.editor.as_ref(), |view, editor| {
                    view.track_focus(editor)
                })
                .child(div().absolute().left(px(20.)).top(px(160.)).child(button))
        }
    }

    fn tree(cx: &mut VisualTestContext) -> Value {
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            serde_json::from_str(&window.debug_a11y_tree_json().unwrap()).unwrap()
        })
    }

    fn node<'a>(tree: &'a Value, role: &str, label: &str) -> &'a Value {
        tree["nodes"]
            .as_object()
            .unwrap()
            .values()
            .map(|node| &node["aria"])
            .find(|aria| aria["role"] == role && aria["label"] == label)
            .unwrap_or_else(|| panic!("missing {role} {label}"))
    }

    fn click(cx: &mut VisualTestContext) {
        cx.simulate_click(point(px(33.), px(173.)), Modifiers::none());
        cx.run_until_parked();
    }

    fn clickable(node: &Value) -> bool {
        node["on_action"]
            .as_array()
            .is_some_and(|actions| actions.iter().any(|action| action == "Click"))
    }

    #[test]
    fn keyboard_and_accessibility_expose_the_two_picker_actions_in_order() {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (view, cx) = app.add_window_view(|_, _| Composer::default());
        cx.simulate_accessibility_activation();
        let closed = tree(cx);
        let button = node(&closed, "Button", "Attach");
        assert_eq!(button["expanded"], false);
        assert!(clickable(button));
        cx.update(|window, cx| window.focus_next(cx));
        cx.simulate_keystrokes("enter");
        let opened = tree(cx);
        assert_eq!(node(&opened, "Button", "Attach")["expanded"], true);
        node(&opened, "Menu", "Attachments");
        for (index, label) in ["Photos", "Files"].iter().enumerate() {
            let item = node(&opened, "MenuItem", label);
            assert!(clickable(item));
            assert_eq!(item["position_in_set"], index + 1);
            assert_eq!(item["size_of_set"], 2);
        }
        cx.simulate_keystrokes("down enter");
        assert_eq!(node(&tree(cx), "Button", "Attach")["expanded"], false);
        cx.simulate_keystrokes("space");
        cx.simulate_keystrokes("down down enter");
        cx.update(|_, cx| {
            assert_eq!(
                view.read(cx).events,
                [
                    Event::Open(true),
                    Event::Pick(true),
                    Event::Open(false),
                    Event::Open(true),
                    Event::Pick(false),
                    Event::Open(false),
                ]
            );
        });
    }

    #[test]
    fn chat_escapes_to_the_editor_and_tab_accepts_only_the_highlighted_row() {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (view, cx) = app.add_window_view(|_, cx| Composer {
            editor: Some(cx.focus_handle()),
            ..Composer::default()
        });
        cx.update(|window, cx| window.draw(cx).clear(cx));
        click(cx);
        cx.simulate_keystrokes("down escape");
        cx.update(|window, cx| {
            assert!(view.read(cx).editor.as_ref().unwrap().is_focused(window));
        });
        click(cx);
        cx.simulate_keystrokes("tab down down shift-tab tab");
        cx.update(|_, cx| {
            assert_eq!(
                view.read(cx).events,
                [
                    Event::Open(true),
                    Event::Open(false),
                    Event::Open(true),
                    Event::Pick(false),
                    Event::Open(false),
                ]
            );
        });
    }

    #[test]
    fn bot_controls_follow_files_and_report_the_requested_visibility() {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (view, cx) = app.add_window_view(|_, cx| Composer {
            editor: Some(cx.focus_handle()),
            show_controls: Some(true),
            ..Composer::default()
        });
        cx.simulate_accessibility_activation();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        for (show, label) in [
            (true, "Show model controls"),
            (false, "Hide model controls"),
        ] {
            view.update(cx, |view, cx| {
                view.show_controls = Some(show);
                cx.notify();
            });
            cx.run_until_parked();
            click(cx);
            assert_eq!(node(&tree(cx), "MenuItem", label)["position_in_set"], 3);
            cx.simulate_keystrokes("up enter");
        }
        cx.update(|_, cx| {
            assert_eq!(
                view.read(cx).events,
                [
                    Event::Open(true),
                    Event::Controls(true),
                    Event::Open(false),
                    Event::Open(true),
                    Event::Controls(false),
                    Event::Open(false),
                ]
            );
        });
    }

    #[test]
    fn disabling_an_open_button_dismisses_the_menu_and_prevents_reopening() {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (view, cx) = app.add_window_view(|_, _| Composer::default());
        cx.simulate_accessibility_activation();
        cx.update(|window, cx| window.draw(cx).clear(cx));
        click(cx);
        view.update(cx, |view, cx| {
            view.disabled = true;
            cx.notify();
        });
        cx.run_until_parked();
        click(cx);
        let disabled = tree(cx);
        let button = node(&disabled, "Button", "Attach");
        assert_eq!(button["expanded"], false);
        assert!(!clickable(button));
        cx.update(|_, cx| {
            assert_eq!(
                view.read(cx).events,
                [Event::Open(true), Event::Open(false)]
            );
        });
    }
}
