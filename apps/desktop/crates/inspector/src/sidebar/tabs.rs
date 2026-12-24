mod scroll;

use super::{Inspector, Tab};
use desktop_ui::{icon, row};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName as I;
use scroll::{Edge, Frame, INSET, Scroll, Viewport};

const TAB_HEIGHT: Pixels = px(27.);
const VERTICAL_PADDING: Pixels = px(8.);
const MARGIN: Pixels = px(10.);
const ICON_SIZE: f32 = 14.;
const FADE: SpringConfig = SpringConfig::new(1024., 64., 1.);

#[derive(Default)]
pub(super) struct TabStrip {
    handle: ScrollHandle,
    scroll: Scroll,
    pressed: bool,
}

#[derive(Clone, Copy)]
pub(super) struct Available {
    harness: bool,
    runner: bool,
}

impl Available {
    pub fn new(harness: bool, runner: bool) -> Self {
        Self { harness, runner }
    }

    pub fn contains(&self, tab: &Tab) -> bool {
        (self.harness || *tab != Tab::Harness) && (!self.runner || tab.supported_on_runner())
    }

    pub fn resolve(&self, tab: Tab) -> Tab {
        if self.contains(&tab) { tab } else { Tab::Info }
    }

    fn iter(self) -> impl Iterator<Item = Tab> {
        use Tab::*;
        [Info, Harness, Machine, Media, Links, Files]
            .into_iter()
            .filter(move |tab| self.contains(tab))
    }

    fn index(&self, selected: Tab) -> Option<usize> {
        self.iter().position(|tab| tab == selected)
    }

    fn step(&self, tab: Tab, key: &str) -> Option<Tab> {
        let index = self.index(tab)?;
        let next = match key {
            "left" => index.checked_sub(1)?,
            "right" => index + 1,
            _ => return None,
        };
        self.iter().nth(next)
    }
}

impl Tab {
    pub fn supported_on_runner(self) -> bool {
        matches!(self, Tab::Info | Tab::Harness | Tab::Files)
    }

    pub(super) fn label(self) -> (&'static str, I) {
        match self {
            Tab::Info => ("Info", I::Info),
            Tab::Harness => ("Harness", I::Sparkles),
            Tab::Machine => ("Machine", I::Monitor),
            Tab::Media => ("Media", I::Images),
            Tab::Links => ("Links", I::Link),
            Tab::Files => ("Files", I::Folder),
        }
    }
}

impl TabStrip {
    pub(super) fn remeasure(&mut self) {
        let previous = std::mem::take(&mut self.handle);
        self.handle.set_offset(previous.offset());
        self.scroll.interrupt();
        self.pressed = false;
    }

    fn frame(handle: &ScrollHandle, index: usize) -> Option<Frame> {
        let bounds = handle.bounds_for_item(index)?;
        Some(Frame {
            left: bounds.left() - handle.bounds().left(),
            width: bounds.size.width,
        })
    }

    fn layout(
        &mut self,
        selected: Tab,
        index: usize,
        viewport: Viewport,
        window: &Window,
        cx: &App,
    ) -> Option<Frame> {
        let Some(frame) = Self::frame(&self.handle, index) else {
            if !self.scroll.measured() {
                self.handle.scroll_to_item(index);
            }
            return None;
        };
        let position = self.scroll.layout(
            viewport,
            viewport.offset(&self.handle),
            selected,
            frame,
            cx.background_executor().now(),
            !cx.reduce_motion(),
        );
        self.handle.set_offset(point(-position.offset, px(0.)));
        if self.scroll.moving() {
            window.request_animation_frame();
        }
        Some(position.indicator)
    }

    fn page(&mut self, edge: Edge, cx: &App) {
        let offset = Viewport::read(&self.handle).offset(&self.handle);
        self.scroll
            .page(edge, offset, cx.background_executor().now());
    }
}

impl Inspector {
    pub(super) fn tab_bar(&mut self, window: &Window, cx: &Context<Self>) -> Div {
        let tabs = self.available();
        let index = tabs.index(self.tab).unwrap_or_default();
        let viewport = Viewport::read(&self.tabs.handle);
        let indicator = self.tabs.layout(self.tab, index, viewport, window, cx);
        let scroll = self.tabs.handle.clone();
        let offset = viewport.offset(&scroll);
        let measured = TabStrip::frame(&scroll, index);
        let strip = row()
            .on_children_prepainted(move |_, window, _| {
                if Viewport::read(&scroll) != viewport
                    || TabStrip::frame(&scroll, index) != measured
                {
                    window.request_animation_frame();
                }
            })
            .id("inspector-tabs")
            .role(Role::TabList)
            .aria_label("Inspector Section")
            .aria_orientation(Orientation::Horizontal)
            .size_full()
            .px(MARGIN)
            .overflow_x_scroll()
            .track_scroll(&self.tabs.handle)
            .track_focus(&self.focus)
            .on_scroll(cx.listener(|this, _, _, _| this.tabs.scroll.interrupt()))
            .on_key_down(cx.listener(Self::tab_key))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::end_press))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::end_press))
            .children(tabs.iter().map(|tab| self.tab_button(tab, cx)));

        div()
            .relative()
            .w_full()
            .h(TAB_HEIGHT + VERTICAL_PADDING * 2.)
            .flex_none()
            .overflow_hidden()
            .child(strip)
            .when_some(indicator, |bar, frame| {
                bar.child(self.indicator(frame, offset, cx)).children(
                    [Edge::Leading, Edge::Trailing]
                        .map(|edge| self.overflow(edge, viewport.overflow(offset, edge), cx)),
                )
            })
    }

    fn indicator(&self, frame: Frame, offset: Pixels, cx: &App) -> Div {
        let pressed = self.tabs.pressed || self.tabs.scroll.moving_indicator();
        let tint = if cx.theme().is_dark() { 0.12 } else { 0.6 };
        let labels = self
            .available()
            .iter()
            .enumerate()
            .filter_map(|(index, tab)| {
                let bounds = TabStrip::frame(&self.tabs.handle, index)?;
                let x = bounds.left - frame.left;
                if x >= frame.width || x + bounds.width <= px(0.) {
                    return None;
                }
                Some(
                    self.tab_label(tab)
                        .absolute()
                        .left(x)
                        .w(bounds.width)
                        .h_full()
                        .justify_center(),
                )
            });
        div()
            .absolute()
            .left(frame.left - offset)
            .top(VERTICAL_PADDING)
            .w(frame.width)
            .h(TAB_HEIGHT)
            .rounded_full()
            .overflow_hidden()
            .bg(cx.theme().sidebar.blend(white().opacity(tint)))
            .shadow_sm()
            .when(pressed, |d| {
                d.child(div().size_full().rounded_full().bg(white().opacity(0.12)))
            })
            .text_color(cx.theme().foreground)
            .font_weight(FontWeight::SEMIBOLD)
            .children(labels)
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .rounded_full()
                    .border_1()
                    .border_color(cx.theme().foreground.opacity(0.08)),
            )
    }

    fn tab_label(&self, tab: Tab) -> Div {
        let (name, glyph) = tab.label();
        let image = if tab == Tab::Harness
            && let Some(chat) = self.data.session(self.session_id.as_deref())
        {
            desktop_icons::harness(&chat.harness_id, ICON_SIZE)
        } else {
            icon(glyph, ICON_SIZE)
        };
        row()
            .text_size(px(11.))
            .whitespace_nowrap()
            .gap(px(4.))
            .child(image)
            .child(name)
    }

    fn tab_button(&self, tab: Tab, cx: &Context<Self>) -> Stateful<Div> {
        let selected = self.tab == tab;
        let (name, _) = tab.label();
        row()
            .id(name)
            .role(Role::Tab)
            .aria_label(name)
            .aria_selected(selected)
            .when(selected, |d| d.aria_active_descendant())
            .flex_none()
            .when(tab == Tab::Info, |d| d.ml_auto())
            .when(tab == Tab::Files, |d| d.mr_auto())
            .h(TAB_HEIGHT)
            .px(px(10.))
            .cursor_pointer()
            .text_color(cx.theme().muted_foreground)
            .child(self.tab_label(tab))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _, win, cx| {
                    this.tabs.pressed = true;
                    this.focus.focus(win, cx);
                    this.select(tab, win, cx);
                    cx.notify();
                }),
            )
            .on_mouse_move(cx.listener(move |this, event: &MouseMoveEvent, win, cx| {
                if this.tabs.pressed && event.dragging() {
                    this.select(tab, win, cx);
                }
            }))
            .on_click(cx.listener(move |this, event: &ClickEvent, win, cx| {
                if event.standard_click() && !matches!(event, ClickEvent::Mouse(_)) {
                    this.focus.focus(win, cx);
                    this.select(tab, win, cx);
                }
            }))
    }

    fn end_press(&mut self, _: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.tabs.pressed {
            self.tabs.pressed = false;
            cx.notify();
        }
    }

    fn tab_key(&mut self, event: &KeyDownEvent, win: &mut Window, cx: &mut Context<Self>) {
        if let Some(next) = self.available().step(self.tab, &event.keystroke.key) {
            self.select(next, win, cx);
            cx.stop_propagation();
        }
    }

    fn overflow(&self, edge: Edge, active: bool, cx: &Context<Self>) -> impl IntoElement + use<> {
        let (name, glyph, angle) = match edge {
            Edge::Leading => ("Scroll Tabs Left", I::ChevronLeft, 90.),
            Edge::Trailing => ("Scroll Tabs Right", I::ChevronRight, 270.),
        };
        let fade = |start: f32, end: f32| {
            let background = cx.theme().sidebar;
            div().w(INSET * 0.5).h_full().bg(linear_gradient(
                angle,
                linear_color_stop(background.opacity(1. - start), 0.),
                linear_color_stop(background.opacity(1. - end), 1.),
            ))
        };
        let button = row()
            .id(name)
            .absolute()
            .w(px(20.))
            .h(px(26.))
            .when(edge == Edge::Leading, |d| d.left(px(6.)))
            .when(edge == Edge::Trailing, |d| d.right(px(6.)))
            .justify_center()
            .text_color(cx.theme().foreground)
            .child(icon(glyph, 15.))
            .when(active, |button| {
                button
                    .role(Role::Button)
                    .aria_label(name)
                    .block_mouse_except_scroll()
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.tabs.page(edge, cx);
                        cx.notify();
                    }))
            });
        row()
            .absolute()
            .top_0()
            .bottom_0()
            .w(INSET)
            .when(edge == Edge::Leading, |d| d.left_0())
            .when(edge == Edge::Trailing, |d| d.right_0().flex_row_reverse())
            .child(fade(0.06, 0.14))
            .child(fade(0.14, 1.))
            .child(button)
            .with_spring(
                name,
                SpringAnimation::new(FADE).to(active).with_epsilon(0.0125),
                |overlay, phase| overlay.opacity(phase.0),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::{Available, Tab};

    #[test]
    fn arrow_keys_follow_the_visible_tabs_and_stop_at_each_end() {
        let tabs = Available::new(false, false);
        assert_eq!(tabs.resolve(Tab::Harness), Tab::Info);
        assert_eq!(tabs.step(Tab::Info, "left"), None);
        assert_eq!(tabs.step(Tab::Info, "right"), Some(Tab::Machine));
        assert_eq!(tabs.step(Tab::Machine, "left"), Some(Tab::Info));
        assert_eq!(tabs.step(Tab::Files, "right"), None);

        let chat = Available::new(true, false);
        assert_eq!(chat.resolve(Tab::Harness), Tab::Harness);
        assert_eq!(chat.step(Tab::Machine, "left"), Some(Tab::Harness));
        assert_eq!(chat.step(Tab::Harness, "right"), Some(Tab::Machine));
    }

    #[test]
    fn runner_navigation_skips_server_tabs_even_when_restoring_a_saved_selection() {
        let chat = Available::new(true, true);
        for saved in [Tab::Machine, Tab::Media, Tab::Links] {
            assert_eq!(chat.resolve(saved), Tab::Info);
        }
        assert_eq!(chat.step(Tab::Files, "left"), Some(Tab::Harness));
        assert_eq!(chat.step(Tab::Harness, "right"), Some(Tab::Files));
        let files = Available::new(false, true);
        assert_eq!(files.resolve(Tab::Harness), Tab::Info);
        assert_eq!(files.step(Tab::Info, "right"), Some(Tab::Files));
        assert_eq!(files.resolve(Tab::Files), Tab::Files);
    }
}
