use super::{
    Markup, Resume,
    drawing::{COLORS, Tool},
};
use desktop_ui::{Activate, column, row, system_icon};
use gpui::{prelude::*, *};
use gpui_base::{A11yDisabledExt, GlobalState, Popup, Toolbar, ToolbarGroup, actions::Cancel};
use gpui_component::{
    ActiveTheme,
    menu::{PopupMenu, PopupMenuItem},
    scroll::ScrollableElement,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;

const SIDE: Pixels = px(32.);
const PADDING: Pixels = px(8.);
const DIVIDER: Pixels = px(1.);
const SWATCH: Pixels = px(18.);
const TOOLS: [(Tool, &str, &str, I); 4] = [
    (Tool::Pen, "Draw", "pencil", I::Pencil),
    (Tool::Arrow, "Arrow", "arrow.up.right", I::ArrowUpRight),
    (
        Tool::Rectangle,
        "Rectangle",
        "rectangle",
        I::RectangleHorizontal,
    ),
    (Tool::Oval, "Oval", "oval", I::Ellipse),
];

struct Layout {
    width: Pixels,
    gap: Pixels,
    inline_colors: bool,
}

impl Layout {
    fn fit(available: Pixels, model: bool, menu_open: bool) -> Self {
        let gap = if model { px(1.) } else { px(5.) };
        let tools = TOOLS.len() + usize::from(model);
        let history = 2;
        let separators = (gap * 2. + DIVIDER) * 2.;
        let fixed = SIDE * (tools + history) + separators + PADDING * 2.;
        let full = fixed + SIDE * COLORS.len();
        let inline_colors = !menu_open && available >= full;
        Self {
            width: if inline_colors { full } else { fixed + SIDE },
            gap,
            inline_colors,
        }
    }
}

impl Markup {
    pub(super) fn footer(&self, cx: &Context<Self>) -> Div {
        let bar = container_query(cx.processor(|editor, size: Size<Pixels>, window, cx| {
            editor.toolbar(size.width, window, cx)
        }));
        column()
            .w_full()
            .flex_none()
            .bg(cx.theme().background)
            .child(div().w_full().flex_none().h(DIVIDER).bg(cx.theme().border))
            .children(self.video_controls(cx))
            .child(bar.flex_none().h(SIDE + PADDING * 2.))
    }

    fn toolbar(&self, width: Pixels, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let layout = Layout::fit(width, self.model.is_some(), self.color_menu.is_some());
        let busy = self.toolbar_busy();
        let controls = Toolbar::new("markup-toolbar")
            .aria_label("Markup")
            .flex()
            .flex_row()
            .items_center()
            .flex_none()
            .w(layout.width)
            .h_full()
            .p(PADDING)
            .gap(layout.gap)
            .disabled(busy)
            .child(self.tools(busy, cx))
            .child(separator(cx))
            .child(self.colors(layout.inline_colors, window, cx))
            .child(separator(cx))
            .child(self.history(busy, cx));
        row()
            .size_full()
            .justify_center()
            .child(controls)
            .overflow_x_scrollbar()
            .into_any_element()
    }

    fn toolbar_busy(&self) -> bool {
        self.model_busy() || self.exporting.is_some()
    }

    fn tools(&self, busy: bool, cx: &Context<Self>) -> ToolbarGroup {
        let mut tools = ToolbarGroup::new("tools")
            .label("Drawing Tools")
            .flex_none();
        if self.model.is_some() {
            let button =
                control("move-model", "Move Model", cx).child(symbol("rotate.3d", I::Rotate3d));
            tools = tools.child(action(
                button,
                Some(self.moving()),
                busy,
                cx,
                cx.listener(|editor, _, window, cx| editor.toggle_move(window, cx)),
            ));
        }
        for (tool, name, icon, fallback) in TOOLS {
            let selected = !self.moving() && self.drawing.tool == tool;
            let button = control(name, name, cx).child(symbol(icon, fallback));
            tools = tools.child(action(
                button,
                Some(selected),
                busy,
                cx,
                cx.listener(move |editor, _, window, cx| editor.select_tool(tool, window, cx)),
            ));
        }
        tools
    }

    fn select_tool(&mut self, tool: Tool, window: &mut Window, cx: &mut Context<Self>) {
        if self.toolbar_busy() {
            return;
        }
        self.drawing.tool = tool;
        if self.moving() {
            self.finish_move(Resume::Draw, window, cx);
        }
        cx.notify();
    }

    fn colors(&self, inline: bool, window: &mut Window, cx: &mut Context<Self>) -> ToolbarGroup {
        let busy = self.toolbar_busy();
        let handles = window.use_state(cx, |_, cx| COLORS.map(|_| cx.focus_handle()));
        let handles = handles.read(cx);
        let mut colors = ToolbarGroup::new("colors").label("Colors").flex_none();
        if !inline {
            let focus = handles
                .iter()
                .find(|handle| handle.is_focused(window))
                .unwrap_or(&handles[self.drawing.ink]);
            return colors.child(self.color_picker(focus, busy, cx));
        }
        for (index, (name, color)) in COLORS.into_iter().enumerate() {
            let selected = index == self.drawing.ink;
            let button = control(("ink", index), name, cx)
                .track_focus(&handles[index].clone().tab_stop(!busy))
                .aria_selected(selected)
                .child(swatch(color, selected, cx));
            colors = colors.child(action(button, None, busy, cx, choose_ink(index, cx)));
        }
        colors
    }

    fn history(&self, busy: bool, cx: &Context<Self>) -> ToolbarGroup {
        let undo = control("undo", "Undo", cx).child(symbol("arrow.uturn.backward", I::Undo));
        let redo = control("redo", "Redo", cx).child(symbol("arrow.uturn.forward", I::Redo));
        ToolbarGroup::new("history")
            .label("History")
            .flex_none()
            .child(action(
                undo,
                None,
                busy || self.drawing.marks.is_empty(),
                cx,
                cx.listener(|editor, _, window, cx| editor.edit_history(false, window, cx)),
            ))
            .child(action(
                redo,
                None,
                busy || !self.drawing.can_redo(),
                cx,
                cx.listener(|editor, _, window, cx| editor.edit_history(true, window, cx)),
            ))
    }

    fn color_picker(&self, focus: &FocusHandle, busy: bool, cx: &Context<Self>) -> Popup {
        let (name, color) = COLORS[self.drawing.ink];
        let button = control("markup-color", "Color", cx)
            .track_focus(&focus.clone().tab_stop(!busy))
            .aria_value(name)
            .aria_expanded(self.color_menu.is_some())
            .child(swatch(color, true, cx));
        let trigger = if let Some(menu) = &self.color_menu {
            let menu = menu.focus_handle(cx);
            button
                .cursor_pointer()
                .bg(cx.theme().foreground.opacity(0.07))
                .on_a11y_action(AccessibleAction::Click, move |_, window, cx| {
                    menu.dispatch_action(&Cancel, window, cx);
                })
                .into_any_element()
        } else {
            action(button, None, busy, cx, cx.listener(Self::open_colors))
        };
        Popup::new("markup-colors", trigger)
            .size(SIDE)
            .flex_none()
            .anchor(Anchor::BottomCenter)
            .offset(px(4.))
            .when_some(self.color_menu.clone(), |popup, menu| popup.content(menu))
    }

    fn open_colors(&mut self, _: &ClickEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.color_menu.is_some() || self.toolbar_busy() {
            return;
        }
        let focus = window.focused(cx).unwrap_or_else(|| self.focus.clone());
        let items = self.color_items(cx);
        let menu = PopupMenu::build(window, cx, |menu, window, cx| {
            self.track_color_menu(&menu, window, cx);
            let menu = menu
                .accessibility_label("Color")
                .action_context(focus)
                .scrollable(true);
            items.into_iter().fold(menu, |menu, item| menu.item(item))
        });
        cx.subscribe(&menu, |editor, menu, _: &DismissEvent, cx| {
            if editor.color_menu.as_ref() == Some(&menu) {
                editor.color_menu = None;
                cx.notify();
            }
        })
        .detach();
        menu.focus_handle(cx).focus(window, cx);
        self.color_menu = Some(menu);
        cx.notify();
    }

    fn color_items(&self, cx: &Context<Self>) -> Vec<PopupMenuItem> {
        COLORS
            .into_iter()
            .enumerate()
            .map(|(index, (name, color))| {
                PopupMenuItem::element(move |_, cx| {
                    row().gap(px(6.)).child(dot(color, cx)).child(name)
                })
                .accessibility_label(name)
                .checked(index == self.drawing.ink)
                .on_click(choose_ink(index, cx))
            })
            .collect()
    }

    fn track_color_menu(&self, menu: &PopupMenu, window: &mut Window, cx: &mut Context<PopupMenu>) {
        let popup = GlobalState::register_deferred_popover(cx);
        let focus = menu.focus_handle(cx);
        let blur = cx.on_blur(&focus, window, |_, _, cx| cx.emit(DismissEvent));
        let scene = self.moving_view();
        if let Some(scene) = &scene {
            scene.update(cx, |view, cx| view.cover(true, cx));
        }
        cx.on_release(move |_, cx| {
            drop((popup, blur));
            if let Some(scene) = scene {
                scene.update(cx, |view, cx| view.cover(false, cx));
            }
        })
        .detach();
    }
}

fn choose_ink(
    index: usize,
    cx: &Context<Markup>,
) -> impl Fn(&ClickEvent, &mut Window, &mut App) + 'static {
    cx.listener(move |editor, _, _, cx| {
        if !editor.toolbar_busy() {
            editor.drawing.ink = index;
            cx.notify();
        }
    })
}

fn separator(cx: &App) -> Div {
    div()
        .w(DIVIDER)
        .h(px(20.))
        .flex_none()
        .bg(cx.theme().border)
}

fn symbol(name: &'static str, fallback: I) -> desktop_ui::SystemIcon {
    system_icon(name, fallback, 16)
        .points(13)
        .weight(FontWeight::MEDIUM)
}

fn control(id: impl Into<ElementId>, name: &'static str, cx: &App) -> Stateful<Div> {
    row()
        .id(id)
        .role(Role::Button)
        .aria_label(name)
        .tooltip(move |window, cx| Tooltip::new(name).build(window, cx))
        .tab_index(0)
        .focus_visible(|s| s.border_2().border_color(cx.theme().ring))
        .flex_none()
        .size(SIDE)
        .rounded(px(9.))
        .justify_center()
        .text_color(cx.theme().foreground)
}

fn action(
    button: Stateful<Div>,
    selected: Option<bool>,
    disabled: bool,
    cx: &App,
    activate: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> AnyElement {
    let tint = cx.theme().primary;
    let hover = if selected == Some(true) {
        tint.opacity(0.24)
    } else {
        cx.theme().foreground.opacity(0.07)
    };
    button
        .when_some(selected, |button, selected| {
            button
                .aria_selected(selected)
                .when(selected, |b| b.bg(tint.opacity(0.16)).text_color(tint))
        })
        .tab_stop(!disabled)
        .when(disabled, |b| {
            b.opacity(0.35)
                .on_any_mouse_down(|_, window, _| window.prevent_default())
        })
        .when(!disabled, |b| {
            b.cursor_pointer()
                .hover(|s| s.bg(hover))
                .active(|s| s.opacity(0.7))
                .on_activate(activate)
        })
        .a11y_disabled(disabled)
        .into_any_element()
}

fn swatch(color: u32, selected: bool, cx: &App) -> Div {
    row()
        .size(SWATCH + px(6.))
        .flex_none()
        .rounded_full()
        .justify_center()
        .when(selected, |ring| {
            ring.border(px(1.5)).border_color(cx.theme().foreground)
        })
        .child(dot(color, cx))
}

fn dot(color: u32, cx: &App) -> Div {
    div()
        .size(SWATCH)
        .flex_none()
        .rounded_full()
        .bg(rgb(color))
        .border(px(0.5))
        .border_color(cx.theme().foreground.opacity(0.2))
}

#[cfg(test)]
mod tests {
    use super::{Layout, px};

    #[test]
    fn colors_collapse_only_when_the_padded_swatches_no_longer_fit() {
        for (model, full, compact) in [(false, 422., 262.), (true, 438., 278.)] {
            let exact = Layout::fit(px(full), model, false);
            assert!(exact.inline_colors);
            assert_eq!(exact.width, px(full));

            for available in [full - 0.5, 352., 292., compact, 220.] {
                let narrow = Layout::fit(px(available), model, false);
                assert!(!narrow.inline_colors);
                assert_eq!(narrow.width, px(compact));
            }
        }
    }

    #[test]
    fn resizing_keeps_the_open_menu_anchored_until_dismissal() {
        let open = Layout::fit(px(700.), true, true);
        assert!(!open.inline_colors);
        assert_eq!(open.width, px(278.));
        assert!(Layout::fit(px(700.), true, false).inline_colors);
    }
}
