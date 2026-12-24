use super::{BotSidebar, Origin, drag::Item, menu::Menu, requests::Refresh, roster::Row};
use crate::{
    avatar::{avatar, symbol},
    conversation::{Activity, Conversation, Motion},
    sheet,
};
use desktop_ui::{column, icon, row};
use gpui::{
    Animation, AnimationExt, AnyElement, App, Context, Div, FontWeight, Render, Role, Window, div,
    list, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    menu::ContextMenuExt,
    spinner::Spinner,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;
use std::time::Duration;

impl Render for BotSidebar {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let menu = Menu::new(self, cx);
        let mut pane = column()
            .w_full()
            .flex_1()
            .min_h_0()
            .text_size(px(13.))
            .text_color(cx.theme().foreground)
            .id("bot-sidebar")
            .tab_group()
            .tab_index(0)
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::key));
        if !self.rows.is_empty() {
            pane = pane.child(
                row()
                    .justify_end()
                    .gap(px(6.))
                    .px(px(10.))
                    .h(px(32.))
                    .flex_shrink_0()
                    .when(
                        self.writing.is_some()
                            || self.opening.is_some()
                            || self.servers.iter().any(|s| {
                                s.loading
                                    .as_ref()
                                    .is_some_and(|load| load.refresh == Refresh::Roster)
                            }),
                        |d| d.child(Spinner::new().small()),
                    )
                    .when(self.roster.active().next().is_some(), |d| {
                        d.child(self.search_button(cx))
                    })
                    .child(
                        Button::new("compose-bot")
                            .disabled(!self.can_create_bot())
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
        if self.rows.is_empty() && matches!(self.availability(), super::Availability::Loading) {
            pane = pane.child(
                row()
                    .justify_center()
                    .p(px(12.))
                    .child(Spinner::new().small()),
            );
        }
        let load_error = self
            .load_error
            .as_ref()
            .filter(|_| !self.servers.is_empty() || self.rows.is_empty());
        if let Some(error) = self.write_error.as_ref().or(load_error) {
            pane = pane.child(
                column()
                    .p(px(10.))
                    .gap(px(6.))
                    .child(sheet::error(error.clone(), cx))
                    .when(self.write_error.is_some() || self.can_retry(), |pane| {
                        pane.child(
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
                        )
                    }),
            );
        }
        let can_edit = self.can_edit_sections();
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
        .context_menu(move |m, _, _| m.item(menu.new_section(None).disabled(!can_edit)))
    }
}

impl BotSidebar {
    fn render_row(&self, index: usize, cx: &mut Context<Self>) -> AnyElement {
        let Some(&kind) = self.rows.get(index) else {
            return div().into_any_element();
        };
        let item = match kind {
            Row::Saved(server, i) => self.saved_row(server, i, cx),
            Row::Bot(i) => self.conversation(&self.roster.conversations[i], index, cx),
            Row::Archived => self.header(
                kind,
                "Archived",
                self.display.preferences.archived_expanded,
                index,
                cx,
            ),
            Row::Section(id) => {
                let Some(section) = self.roster.sections.get(id) else {
                    return div().into_any_element();
                };
                self.header(
                    kind,
                    &section.name,
                    !self.display.preferences.collapsed.contains(&id),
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
        let disclosure = if expanded { "Collapse" } else { "Expand" };
        let help = format!("{disclosure} {title}");
        let color = cx.theme().muted_foreground;
        let generation = std::rc::Rc::downgrade(&self.generation);
        let header = row()
            .id(format!("bot-header-{kind:?}"))
            .role(Role::Button)
            .aria_expanded(expanded)
            .aria_label(help.clone())
            .tooltip(move |window, cx| Tooltip::new(help.clone()).build(window, cx))
            .tab_index(0)
            .group("bot-header")
            .w_full()
            .gap(px(6.))
            .px(px(12.))
            .pt(px(12.))
            .pb(px(4.))
            .cursor_pointer()
            .text_color(if cx.theme().is_dark() {
                color
            } else {
                color.opacity(0.75)
            })
            .focus_visible(|s| s.text_color(cx.theme().foreground))
            .text_size(px(11.))
            .font_weight(FontWeight::SEMIBOLD)
            .child(div().flex_1().truncate().child(title.to_owned()))
            .child(
                row()
                    .size(px(16.))
                    .flex_shrink_0()
                    .justify_center()
                    .text_color(color)
                    .opacity(0.)
                    .group_hover("bot-header", |s| s.opacity(1.))
                    .child(icon(arrow, 11.)),
            )
            .on_click(cx.listener(move |sidebar, _, _, cx| {
                if generation.upgrade().is_some() {
                    sidebar.toggle(kind, cx);
                }
            }));
        if let Row::Section(id) = kind {
            let menu = Menu::new(self, cx);
            self.draggable(header, Item::Section(id), title.into(), index, cx)
                .context_menu(move |m, _, cx| menu.section(id, m, cx))
                .into_any_element()
        } else {
            header.into_any_element()
        }
    }

    fn conversation(&self, c: &Conversation, index: usize, cx: &mut Context<Self>) -> AnyElement {
        let bot = &c.bot;
        let Some(server) = self.server(&bot.server_id) else {
            return div().into_any_element();
        };
        let origin = server.origin();
        let machine = &server.label;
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
                row()
                    .gap(px(6.))
                    .child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .truncate()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(bot.name.clone()),
                    )
                    .when(self.servers.len() > 1, |d| {
                        d.child(
                            div()
                                .max_w(px(86.))
                                .truncate()
                                .text_size(px(11.))
                                .text_color(cx.theme().muted_foreground)
                                .child(machine.clone()),
                        )
                    }),
            )
            .child(preview(c, cx));
        let hover = cx.theme().muted_foreground.opacity(0.12);
        let session = bot.session_key();
        let id = bot.key();
        let pressed = id.clone();
        let archived = bot.is_archived;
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
            .aria_label(if self.servers.len() > 1 {
                format!("{}, {machine}", bot.name)
            } else {
                bot.name.clone()
            })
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
                if !origin.current()
                    || sidebar
                        .roster
                        .by_session(&session)
                        .is_none_or(|bot| !bot.matches(&pressed) || bot.is_archived != archived)
                {
                    return;
                }
                sidebar.focus.focus(window, cx);
                sidebar.open(Some(session.clone()), cx);
            }));
        if !bot.is_archived && !self.roster.ambiguous_member(bot) {
            line = self.draggable(line, Item::Bot(id.clone()), bot.name.clone(), index, cx);
        }
        let menu = Menu::new(self, cx);
        line.context_menu(move |m, w, cx| menu.bot(&id, m, w, cx))
            .into_any_element()
    }

    fn avatar(&self, c: &Conversation, selected: bool, cx: &mut App) -> Div {
        let slot = row()
            .relative()
            .size(px(40.))
            .flex_shrink_0()
            .justify_center();
        let motion = self.roster.motion(c, selected);
        if let Some(look) = &c.bot.mascot
            && let Some(server) = self.server(&c.bot.server_id)
            && let Some(data) = server.art.figure(look, motion, cx)
        {
            let figure = div()
                .id("bot-figure")
                .child(data)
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
        avatar(symbol(c.bot.symbol_name.as_deref()), None, 40.)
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

struct CallPortrait {
    origin: Origin,
    art: crate::art::Artwork,
    mascot: Option<crate::mascot::Mascot>,
    symbol: IconName,
}

impl BotSidebar {
    pub fn conversation_header(
        &self,
        machine_id: &str,
        session_id: &str,
        cx: &mut App,
    ) -> Option<Div> {
        let bot = self.roster.resolve_session(Some(machine_id), session_id)?;
        let server = self.server(machine_id).filter(|s| s.available())?;
        let portrait = bot.mascot.as_ref().and_then(|m| server.art.portrait(m, cx));
        let image = avatar(symbol(bot.symbol_name.as_deref()), portrait, 44.);
        Some(
            column()
                .items_center()
                .justify_center()
                .h(px(74.))
                .max_w(px(214.))
                .child(image.shadow_sm())
                .child(
                    row()
                        .bg(cx.theme().background)
                        .border_1()
                        .border_color(cx.theme().border)
                        .rounded_full()
                        .px(px(11.))
                        .h(px(23.))
                        .mt(px(-4.))
                        .shadow_sm()
                        .min_w_0()
                        .max_w_full()
                        .gap(px(3.))
                        .child(
                            div()
                                .min_w_0()
                                .truncate()
                                .text_size(px(13.))
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(bot.name.clone()),
                        )
                        .when(!bot.is_archived, |d| {
                            d.child(
                                icon(IconName::ChevronRight, 10.)
                                    .text_color(cx.theme().muted_foreground),
                            )
                        }),
                ),
        )
    }

    pub fn call_portrait(&self, session_id: &str, cx: &mut App) -> Option<gpui::AnyView> {
        self.call_portrait_on(&self.display.home, session_id, cx)
    }

    pub fn call_portrait_on(
        &self,
        machine_id: &str,
        session_id: &str,
        cx: &mut App,
    ) -> Option<gpui::AnyView> {
        let bot = self.roster.resolve_session(Some(machine_id), session_id)?;
        let server = self.server(machine_id).filter(|s| s.available())?;
        let portrait = cx.new(|cx| CallPortrait {
            origin: server.origin(),
            art: server.art.watch(cx),
            mascot: bot.mascot.clone(),
            symbol: symbol(bot.symbol_name.as_deref()),
        });
        Some(portrait.into())
    }
}

impl Render for CallPortrait {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let portrait = self
            .mascot
            .as_ref()
            .filter(|_| self.origin.current())
            .and_then(|mascot| self.art.portrait(mascot, cx));
        avatar(self.symbol, portrait, 36.)
    }
}
