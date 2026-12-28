mod scroll;

use super::{Inspector, Tab};
use desktop_ui::{Activate, material, row, system_icon};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, WindowExt, input::Search};
use gpui_kit_assets::IconName as I;
use scroll::{Edge, Frame, INSET, Scroll, Viewport};

const TAB_HEIGHT: Pixels = px(27.);
const VERTICAL_PADDING: Pixels = px(8.);
const MARGIN: Pixels = px(10.);
const ICON_SIZE: u8 = 14;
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
            "home" => 0,
            "end" => return self.iter().last(),
            "enter" | "space" => return Some(tab),
            _ => return None,
        };
        self.iter().nth(next)
    }
}

impl Tab {
    pub fn supported_on_runner(self) -> bool {
        matches!(self, Tab::Info | Tab::Harness | Tab::Files)
    }

    pub(super) fn label(self) -> (&'static str, &'static str, I) {
        match self {
            Tab::Info => ("Info", "info.circle", I::Info),
            Tab::Harness => ("Harness", "sparkle", I::Sparkles),
            Tab::Machine => ("Machine", "desktopcomputer", I::Monitor),
            Tab::Media => ("Media", "photo.on.rectangle", I::Images),
            Tab::Links => ("Links", "link", I::Link),
            Tab::Files => ("Files", "folder", I::Folder),
        }
    }
}

impl TabStrip {
    pub(super) fn reveal_selected(&mut self) {
        self.scroll = Scroll::default();
    }

    pub(super) fn remeasure(&mut self) {
        let previous = std::mem::take(&mut self.handle);
        self.handle.set_offset(previous.offset());
        self.reveal_selected();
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
        let pixel = px(1. / window.scale_factor());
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
            .when(self.tab == Tab::Files, |strip| {
                strip
                    .key_context(crate::keyboard::FILES_TAB)
                    .capture_action(cx.listener(|this, _: &Search, win, cx| {
                        if this.tab == Tab::Files
                            && this.can_activate(cx)
                            && !win.has_active_dialog(cx)
                        {
                            this.search_files(win, cx);
                        }
                        cx.stop_propagation();
                    }))
            })
            .on_scroll(cx.listener(|this, _, _, _| this.tabs.scroll.interrupt()))
            .on_key_down(cx.listener(Self::tab_key))
            .on_mouse_up(MouseButton::Left, cx.listener(Self::end_press))
            .on_mouse_up_out(MouseButton::Left, cx.listener(Self::end_press))
            .children(tabs.iter().map(|tab| self.tab_button(tab, pixel, cx)));

        div()
            .relative()
            .w_full()
            .h(TAB_HEIGHT + VERTICAL_PADDING * 2.)
            .flex_none()
            .overflow_hidden()
            .child(strip)
            .when_some(indicator, |bar, frame| {
                bar.child(self.indicator(frame, offset, pixel, cx))
                    .children(
                        [Edge::Leading, Edge::Trailing]
                            .map(|edge| self.overflow(edge, viewport.overflow(offset, edge), cx)),
                    )
            })
    }

    fn indicator(&self, frame: Frame, offset: Pixels, pixel: Pixels, cx: &App) -> Div {
        let pressed = self.tabs.pressed || self.tabs.scroll.moving_indicator();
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
                    self.tab_label(tab, FontWeight::SEMIBOLD, pixel)
                        .absolute()
                        .left(x)
                        .pl(px(1.))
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
            .map(|pill| material::sliding_selection(pill, cx.theme().sidebar, cx))
            .when(pressed, |d| {
                d.child(div().size_full().rounded_full().bg(white().opacity(0.12)))
            })
            .text_color(material::label(cx))
            .font_weight(FontWeight::SEMIBOLD)
            .child(
                div()
                    .absolute()
                    .inset_0()
                    .rounded_full()
                    .overflow_hidden()
                    .children(labels),
            )
    }

    fn tab_label(&self, tab: Tab, weight: FontWeight, pixel: Pixels) -> Div {
        let (name, symbol, glyph) = tab.label();
        let image = if tab == Tab::Harness
            && let Some(id) = self.harness_icon_id()
        {
            desktop_icons::harness(id, ICON_SIZE.into()).into_any_element()
        } else {
            system_icon(
                symbol,
                glyph,
                if tab == Tab::Links { 13 } else { ICON_SIZE },
            )
            .points(10)
            .natural_size()
            .weight(weight)
            .into_any_element()
        };
        row()
            .text_size(px(11.))
            .whitespace_nowrap()
            .gap(px(4.))
            .pt(pixel)
            .child(image)
            .child(name)
    }

    fn tab_button(&self, tab: Tab, pixel: Pixels, cx: &Context<Self>) -> Stateful<Div> {
        let selected = self.tab == tab;
        let (name, ..) = tab.label();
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
            .text_color(material::panel_detail(cx))
            .child(self.tab_label(tab, FontWeight::NORMAL, pixel))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _, win, cx| {
                    win.prevent_default();
                    this.tabs.pressed = this.activate_tab(tab, win, cx);
                }),
            )
            .on_mouse_move(cx.listener(move |this, event: &MouseMoveEvent, win, cx| {
                let crossed_tab = this.tabs.pressed && event.dragging() && this.tab != tab;
                if crossed_tab {
                    this.activate_tab(tab, win, cx);
                }
            }))
            .on_activate(cx.listener(move |this, event: &ClickEvent, win, cx| {
                if event.standard_click() && !matches!(event, ClickEvent::Mouse(_)) {
                    this.activate_tab(tab, win, cx);
                }
            }))
    }

    fn activate_tab(&mut self, tab: Tab, win: &mut Window, cx: &mut Context<Self>) -> bool {
        let allowed =
            self.available().contains(&tab) && self.can_activate(cx) && !win.has_active_dialog(cx);
        if !allowed {
            return false;
        }

        self.focus.focus(win, cx);
        if tab == Tab::Info && self.tab == tab {
            self.refresh(cx);
        }
        self.select(tab, win, cx);
        true
    }

    fn end_press(&mut self, _: &MouseUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if self.tabs.pressed {
            self.tabs.pressed = false;
            cx.notify();
        }
    }

    fn tab_key(&mut self, event: &KeyDownEvent, win: &mut Window, cx: &mut Context<Self>) {
        if !event.keystroke.modifiers.modified()
            && let Some(next) = self.available().step(self.tab, &event.keystroke.key)
        {
            self.activate_tab(next, win, cx);
            cx.stop_propagation();
        }
    }

    fn overflow(&self, edge: Edge, active: bool, cx: &Context<Self>) -> impl IntoElement + use<> {
        let (name, symbol, glyph, angle) = match edge {
            Edge::Leading => ("Scroll Tabs Left", "chevron.left", I::ChevronLeft, 90.),
            Edge::Trailing => ("Scroll Tabs Right", "chevron.right", I::ChevronRight, 270.),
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
            .text_color(material::label(cx))
            .child(
                system_icon(symbol, glyph, 15)
                    .points(11)
                    .natural_size()
                    .weight(FontWeight::SEMIBOLD),
            )
            .when(active, |button| {
                button
                    .role(Role::Button)
                    .aria_label(name)
                    .block_mouse_except_scroll()
                    .cursor_pointer()
                    .on_activate(cx.listener(move |this, _, win, cx| {
                        if this.can_activate(cx) && !win.has_active_dialog(cx) {
                            this.tabs.page(edge, cx);
                            cx.notify();
                        }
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
mod tests;
