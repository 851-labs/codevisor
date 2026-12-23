use super::{BotSidebar, drag::Item, menu::Menu, roster::Row};
use crate::{
    conversation::{Activity, Conversation, Motion},
    sheet,
};
use desktop_ui::{column, icon, row};
use gpui::{
    Animation, AnimationExt, AnyElement, App, Context, Div, FontWeight, Render, Role, Window, div,
    img, linear_color_stop, linear_gradient, list, prelude::*, px, rgb,
};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    menu::ContextMenuExt,
    spinner::Spinner,
};
use gpui_kit_assets::IconName;
use std::time::Duration;

impl Render for BotSidebar {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let menu = Menu::new(cx);
        let mut pane = column()
            .w_full()
            .flex_1()
            .min_h_0()
            .text_size(px(13.))
            .text_color(cx.theme().foreground)
            .id("bot-sidebar")
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|sidebar, event: &gpui::KeyDownEvent, _, cx| {
                match event.keystroke.key.as_str() {
                    "up" => sidebar.step(-1, cx),
                    "down" => sidebar.step(1, cx),
                    _ => return,
                }
                cx.stop_propagation();
            }));
        if !self.rows.is_empty() {
            pane = pane.child(
                row()
                    .justify_end()
                    .gap(px(6.))
                    .px(px(10.))
                    .h(px(32.))
                    .flex_shrink_0()
                    .when(self.writing, |d| d.child(Spinner::new().small()))
                    .child(
                        Button::new("compose-bot")
                            .ghost()
                            .small()
                            .icon(IconName::MessageSquarePlus)
                            .tooltip("New Bot")
                            .accessibility_label("New Bot")
                            .on_click(
                                cx.listener(|sidebar, _, window, cx| sidebar.new_bot(window, cx)),
                            ),
                    ),
            );
        }
        if let Some(error) = self.write_error.as_ref().or(self.load_error.as_ref()) {
            pane = pane.child(
                column()
                    .p(px(10.))
                    .gap(px(6.))
                    .child(sheet::error(error.clone(), cx))
                    .child(
                        Button::new("retry-bots")
                            .small()
                            .label(if self.write_error.is_some() {
                                "Dismiss"
                            } else {
                                "Try Again"
                            })
                            .on_click(cx.listener(|sidebar, _, _, cx| {
                                if sidebar.write_error.take().is_none() {
                                    sidebar.refresh(cx);
                                }
                                cx.notify();
                            })),
                    ),
            );
        }
        pane.child(
            list(
                self.list.clone(),
                cx.processor(|sidebar, index, _, cx| sidebar.render_row(index, cx)),
            )
            .w_full()
            .flex_1()
            .min_h_0()
            .px(px(8.))
            .py(px(8.)),
        )
        .context_menu(move |m, _, _| m.item(menu.new_section(None)))
    }
}

impl BotSidebar {
    fn render_row(&self, index: usize, cx: &mut Context<Self>) -> AnyElement {
        let Some(&kind) = self.rows.get(index) else {
            return div().into_any_element();
        };
        let item = match kind {
            Row::Bot(i) => self.conversation(&self.roster.conversations[i], index, cx),
            Row::Archived => {
                self.header(kind, "Archived", self.display.archived_expanded, index, cx)
            }
            Row::Section(id) => {
                let Some(section) = self.roster.sections.get(id) else {
                    return div().into_any_element();
                };
                self.header(
                    kind,
                    &section.name,
                    !self.display.collapsed.contains(&id),
                    index,
                    cx,
                )
            }
        };
        div().w_full().pb(px(2.)).child(item).into_any_element()
    }

    fn header(
        &self,
        kind: Row,
        title: &str,
        expanded: bool,
        index: usize,
        cx: &Context<Self>,
    ) -> AnyElement {
        let arrow = if expanded {
            IconName::ChevronDown
        } else {
            IconName::ChevronRight
        };
        let header = row()
            .id(format!("bot-header-{kind:?}"))
            .role(Role::Button)
            .aria_expanded(expanded)
            .aria_label(title.to_owned())
            .tab_index(0)
            .group("bot-header")
            .w_full()
            .gap(px(6.))
            .px(px(12.))
            .pt(px(12.))
            .pb(px(4.))
            .cursor_pointer()
            .text_color(cx.theme().muted_foreground)
            .text_size(px(11.))
            .font_weight(FontWeight::SEMIBOLD)
            .child(div().flex_1().truncate().child(title.to_owned()))
            .child(
                div()
                    .opacity(0.)
                    .group_hover("bot-header", |s| s.opacity(1.))
                    .child(icon(arrow, 13.)),
            )
            .on_click(cx.listener(move |sidebar, _, _, cx| {
                sidebar.display.toggle(kind);
                sidebar.rebuild(false, cx);
            }));
        if let Row::Section(id) = kind {
            let menu = Menu::new(cx);
            self.draggable(header, Item::Section(id), title.into(), index, cx)
                .context_menu(move |m, _, cx| menu.section(id, m, cx))
                .into_any_element()
        } else {
            header.into_any_element()
        }
    }

    fn conversation(&self, c: &Conversation, index: usize, cx: &mut Context<Self>) -> AnyElement {
        let bot = &c.bot;
        let selected = self.display.selected(bot);
        let unread = c.attention.is_some_and(|a| a.unread) && !selected;
        let dot = div()
            .size(px(10.))
            .flex_shrink_0()
            .rounded_full()
            .when(unread, |d| d.bg(cx.theme().primary));
        let text = column()
            .flex_1()
            .min_w_0()
            .gap(px(2.))
            .line_height(px(16.))
            .child(
                div()
                    .truncate()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(bot.name.clone()),
            )
            .child(preview(c, cx));
        let hover = cx.theme().muted_foreground.opacity(0.12);
        let session = bot.session_id.clone();
        let id = bot.id.clone();
        let label = match c.activity {
            Activity::Working => "Working",
            Activity::NeedsInput => "Needs your input",
            Activity::Failed => "Something went wrong",
            Activity::Idle => &c.preview,
        };
        let mut line = row()
            .id(format!("bot-{id}"))
            .w_full()
            .rounded(px(8.5))
            .py(px(15.))
            .pr(px(10.))
            .role(Role::Button)
            .aria_selected(selected)
            .aria_label(bot.name.clone())
            .aria_description(format!(
                "{}{}{}",
                if unread { "Unread. " } else { "" },
                if bot.is_archived { "Archived. " } else { "" },
                label
            ))
            .gap(px(6.))
            .cursor_pointer()
            .when(selected, |d| d.bg(cx.theme().foreground.opacity(0.14)))
            .when(!selected, |d| d.hover(move |s| s.bg(hover)))
            .when(bot.is_archived, |d| d.opacity(0.6))
            .child(dot)
            .child(self.avatar(c, selected, cx))
            .child(text)
            .on_click(cx.listener(move |sidebar, _, window, cx| {
                sidebar.focus.focus(window, cx);
                sidebar.open(Some(session.clone()), cx);
            }));
        if !bot.is_archived {
            line = self.draggable(line, Item::Bot(id.clone()), bot.name.clone(), index, cx);
        }
        let menu = Menu::new(cx);
        line.context_menu(move |m, w, cx| menu.bot(&id, m, w, cx))
            .into_any_element()
    }

    fn avatar(&self, c: &Conversation, selected: bool, cx: &mut App) -> Div {
        let slot = row()
            .relative()
            .size(px(40.))
            .flex_shrink_0()
            .justify_center();
        let motion = c.motion(selected);
        if let Some(look) = &c.bot.mascot
            && let Some(data) = self.art.figure(look, motion, cx)
        {
            let figure = img(data)
                .id("bot-figure")
                .absolute()
                .bottom_0()
                .left(px(-4.))
                .size(px(48.));
            let badge = match motion {
                Motion::Calling => Some(IconName::PhoneCall),
                Motion::Sleeping => Some(IconName::Moon),
                _ => None,
            };
            return slot.child(figure).when_some(badge, |d, symbol| {
                d.child(
                    div()
                        .absolute()
                        .top(px(-6.))
                        .right(px(-3.))
                        .child(icon(symbol, 11.).text_color(cx.theme().muted_foreground)),
                )
            });
        }
        let fill = linear_gradient(
            180.,
            linear_color_stop(rgb(0xa6abb8), 0.),
            linear_color_stop(rgb(0x858a94), 1.),
        );
        slot.rounded_full()
            .bg(fill)
            .child(icon(symbol(c.bot.symbol_name.as_deref()), 18.).text_color(gpui::white()))
    }
}

fn preview(c: &Conversation, cx: &App) -> Div {
    let frame = div().w_full().h(px(32.)).overflow_hidden().line_clamp(2);
    match c.activity {
        Activity::Idle => frame
            .text_color(cx.theme().muted_foreground)
            .child(c.preview.clone()),
        Activity::NeedsInput => frame
            .text_color(cx.theme().warning)
            .child("Needs your input"),
        Activity::Failed => frame
            .text_color(cx.theme().danger)
            .child("Something went wrong"),
        Activity::Working => frame.child(typing(cx)),
    }
}

fn typing(cx: &App) -> Div {
    let reduce = cx.reduce_motion();
    row()
        .w(px(60.))
        .h(px(30.))
        .rounded_full()
        .justify_center()
        .gap(px(4.))
        .bg(cx.theme().foreground.opacity(0.08))
        .children((0..3usize).map(|i| {
            let dot = div()
                .size(px(8.))
                .rounded_full()
                .bg(cx.theme().muted_foreground);
            if reduce {
                return dot.opacity(0.6).into_any_element();
            }
            let animation = Animation::new(Duration::from_millis(1200))
                .repeat_synced()
                .with_max_fps(30.);
            dot.with_animation(("dot", i), animation, move |dot, t| {
                let pulse = (t * std::f32::consts::TAU - i as f32 * 0.7).sin().max(0.);
                dot.opacity(0.35 + 0.65 * pulse)
            })
            .into_any_element()
        }))
}

fn symbol(name: Option<&str>) -> IconName {
    match name.unwrap_or_default() {
        "brain" => IconName::Brain,
        "wand.and.stars" => IconName::WandSparkles,
        "hammer" => IconName::Hammer,
        "wrench.and.screwdriver" => IconName::Wrench,
        "ladybug" | "ant" => IconName::Bug,
        "shield.lefthalf.filled" => IconName::Shield,
        "magnifyingglass" => IconName::Search,
        "doc.text" => IconName::FileText,
        "book" => IconName::Book,
        "paintbrush" => IconName::Paintbrush,
        "chart.line.uptrend.xyaxis" => IconName::ChartLine,
        "bolt" => IconName::Bolt,
        "flame" => IconName::Flame,
        "leaf" => IconName::Leaf,
        "paperplane" => IconName::Send,
        "bell" => IconName::Bell,
        "star" => IconName::Star,
        "cpu" => IconName::Cpu,
        _ => IconName::Sparkles,
    }
}
