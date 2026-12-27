use super::{Phase, Viewer};
use crate::TranscriptPane;
use desktop_ui::{Spinner, column, muted, row, system_icon};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, FocusTrapElement, Sizable,
    button::{Button, ButtonCustomVariant, ButtonVariants},
    menu::{DropdownMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName as I;

impl TranscriptPane {
    pub(crate) fn preview(
        &self,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Option<impl IntoElement + use<>> {
        let viewer = self.media.viewer.as_ref()?;
        let size = window.viewport_size();
        let name = &viewer.group.current().name;
        let label = match viewer.group.position() {
            Some(position) => format!("{name}, {position}"),
            None => name.clone(),
        };
        let card = column()
            .id("file-lightbox")
            .min_w_0()
            .flex_1()
            .h_full()
            .max_w(px(1500.))
            .bg(cx.theme().background)
            .rounded(px(14.))
            .relative()
            .shadow(vec![BoxShadow {
                color: black().opacity(0.35),
                offset: point(px(0.), px(12.)),
                blur_radius: px(30.),
                spread_radius: px(0.),
                inset: false,
            }])
            .overflow_hidden()
            .occlude();
        let card = if let Some(editor) = &viewer.markup {
            card.child(editor.clone())
        } else {
            card.child(self.preview_bar(viewer, cx))
                .children(self.native_download_notice(viewer, cx))
                .children(self.transfer_error(cx))
                .child(
                    row()
                        .flex_1()
                        .min_h_0()
                        .w_full()
                        .justify_center()
                        .child(self.preview_body(viewer, cx)),
                )
        };
        let card = card.child(
            div()
                .absolute()
                .inset_0()
                .rounded(px(14.))
                .border_1()
                .border_color(cx.theme().border),
        );
        let overlay = row()
            .focus_trap("lightbox-overlay", &viewer.focus)
            .role(Role::Dialog)
            .aria_label(label)
            .tab_group()
            .relative()
            .w(size.width)
            .h(size.height)
            .py(px(36.))
            .justify_center()
            .occlude()
            .on_scroll(|_, _, cx| cx.stop_propagation())
            .child(
                div()
                    .id("lightbox-backdrop")
                    .absolute()
                    .inset_0()
                    .bg(black().opacity(0.5))
                    .when(viewer.markup.is_none(), |backdrop| {
                        backdrop.on_click(
                            cx.listener(|pane, _, window, cx| pane.dismiss_viewer(window, cx)),
                        )
                    }),
            )
            .child(gutter(-1, viewer, cx))
            .child(card)
            .child(gutter(1, viewer, cx));
        Some(
            deferred(anchored().position(Point::default()).child(overlay))
                .with_priority(gpui_base::POPUP_PRIORITY - 1),
        )
    }

    fn preview_bar(&self, viewer: &Viewer, cx: &mut Context<Self>) -> Div {
        let file = viewer.group.current().clone();
        let actions = self.file_actions(cx);
        let toggle = viewer.source_toggle(cx);
        let owner = cx.weak_entity();
        let more = control("lightbox-more", "More", I::Ellipsis, cx)
            .dropdown_menu_with_anchor(Anchor::TopRight, move |menu, _, _| {
                let menu = if let Some((title, icon)) = toggle {
                    let owner = owner.clone();
                    menu.item(PopupMenuItem::new(title).icon(icon).on_click(
                        move |_, window, cx| {
                            let _ = owner.update(cx, |pane, cx| pane.toggle_source(window, cx));
                        },
                    ))
                } else {
                    menu
                };
                actions.build(menu, None, &file)
            })
            .on_open_change(cx.listener(|pane, open: &bool, _, cx| {
                match pane.media.viewer.as_ref().map(|viewer| &viewer.phase) {
                    Some(Phase::Media(media)) => {
                        media.update(cx, |viewer, cx| viewer.cover(*open, cx))
                    }
                    Some(Phase::Workspace(page)) => page.update(cx, |_, cx| {
                        cx.emit(desktop_media::document::PageAction::Cover(*open))
                    }),
                    Some(Phase::Text(document)) => {
                        if let Some(html) = &document.html {
                            html.update(cx, |view, cx| view.cover(*open, cx));
                        }
                    }
                    _ => {}
                }
            }));
        title_bar(&viewer.group.current().name, cx)
            .children(self.edit_control(viewer, cx))
            .children(self.markup_control(viewer, cx))
            .when(self.subagent.is_none(), |bar| {
                bar.child(self.download_control(viewer, cx))
            })
            .child(more)
            .child(
                control("lightbox-close", "Close", I::X, cx)
                    .on_click(cx.listener(|pane, _, window, cx| pane.close_preview(window, cx))),
            )
    }

    fn preview_body(&self, viewer: &Viewer, cx: &mut Context<Self>) -> AnyElement {
        match &viewer.phase {
            Phase::Loading { .. } => Spinner::new().into_any_element(),
            Phase::Media(view) => view.clone().into_any_element(),
            Phase::Workspace(page) => page.read(cx).view.clone().into_any_element(),
            Phase::Text(document) => self.document_preview(viewer, document, cx),
            Phase::AttachmentUnavailable => {
                muted("This attachment isn’t available on this runner.", cx).into_any_element()
            }
            Phase::Failed(error) => column()
                .items_center()
                .gap(px(8.))
                .child(muted(format!("Preview unavailable · {error}"), cx))
                .when(self.subagent.is_none(), |body| {
                    body.child(Button::new("lightbox-retry").label("Try Again").on_click(
                        cx.listener(|pane, _, window, cx| pane.step_viewer(0, window, cx)),
                    ))
                })
                .into_any_element(),
        }
    }
}

pub(super) fn title_bar(name: &str, cx: &App) -> Div {
    row()
        .w_full()
        .h(px(47.))
        .flex_none()
        .pl(px(14.))
        .pr(px(8.))
        .gap(px(2.))
        .border_b_1()
        .border_color(cx.theme().border)
        .child(desktop_icons::file(name, 16., cx))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .ml(px(6.))
                .mr(px(10.))
                .truncate()
                .text_ellipsis_middle()
                .font_weight(FontWeight::SEMIBOLD)
                .child(name.to_owned()),
        )
}

pub(super) fn control(id: &'static str, label: &'static str, icon: I, cx: &App) -> Button {
    let primary = cx.theme().foreground;
    let button = Button::new(id)
        .custom(
            ButtonCustomVariant::new(cx)
                .foreground(cx.theme().muted_foreground)
                .hover_foreground(primary)
                .hover(primary.opacity(0.06))
                .active(primary.opacity(0.10)),
        )
        .small()
        .size(px(30.))
        .rounded(px(7.))
        .tooltip(label)
        .accessibility_label(label);
    let symbol = match icon {
        I::X => "xmark",
        I::Ellipsis => "ellipsis",
        I::Download if id == "download" => "arrow.down.to.line",
        I::Check => "checkmark",
        I::Paintbrush => "paintbrush",
        I::Eye => "eye",
        I::Pencil if id == "lightbox-edit" => "pencil",
        _ => return button.icon(icon),
    };
    button.p_0().child(
        system_icon(symbol, icon, 16)
            .points(13)
            .weight(FontWeight::MEDIUM),
    )
}

fn gutter(delta: isize, viewer: &Viewer, cx: &Context<TranscriptPane>) -> Div {
    let (id, label, glyph) = if delta < 0 {
        ("lightbox-back", "Previous", I::ChevronLeft)
    } else {
        ("lightbox-next", "Next", I::ChevronRight)
    };
    row().w(px(64.)).justify_center().when(
        viewer.markup.is_none() && viewer.group.can_page(),
        |gutter| {
            gutter.child(
                row()
                    .id(id)
                    .role(Role::Button)
                    .tooltip(move |window, cx| {
                        gpui_component::tooltip::Tooltip::new(label).build(window, cx)
                    })
                    .aria_label(label)
                    .tab_index(0)
                    .focus_visible(|s| s.border_2().border_color(white()))
                    .size(px(34.))
                    .rounded_full()
                    .bg(cx.theme().background.opacity(0.88))
                    .hover(|s| s.bg(cx.theme().background))
                    .text_color(cx.theme().foreground)
                    .justify_center()
                    .cursor_pointer()
                    .occlude()
                    .child(
                        system_icon(
                            if delta < 0 {
                                "chevron.left"
                            } else {
                                "chevron.right"
                            },
                            glyph,
                            18,
                        )
                        .points(15)
                        .weight(FontWeight::SEMIBOLD),
                    )
                    .on_click(
                        cx.listener(move |pane, _, window, cx| pane.step_viewer(delta, window, cx)),
                    ),
            )
        },
    )
}
