use super::{
    Gallery, LightboxOpen,
    actions::FileAction,
    model::{Group, Media},
};
use crate::{
    keyboard::{CloseMedia, MEDIA},
    preview::{self, Kind, Request, Viewer},
};
use desktop_ui::{column, icon, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, FocusTrapElement, Sizable,
    button::{Button, ButtonVariants},
    menu::DropdownMenu,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName as I;

pub(super) struct Lightbox {
    group: Group,
    viewer: Entity<Viewer>,
    previous: Option<FocusHandle>,
    focus: FocusHandle,
}

impl Gallery {
    #[cfg(target_os = "macos")]
    pub(super) fn showing_media(&self) -> Option<(EntityId, &Media)> {
        self.lightbox
            .as_ref()
            .map(|preview| (preview.viewer.entity_id(), preview.group.current()))
    }

    pub(super) fn present(&mut self, media: &Media, window: &mut Window, cx: &mut Context<Self>) {
        if self.lightbox.is_some() {
            return;
        }
        let group = Group::new(&self.page, media);
        let previous = window.focused(cx);
        let viewer = self.viewer(group.current(), window, cx);
        self.lightbox = Some(Lightbox {
            group,
            viewer,
            previous,
            focus: cx.focus_handle(),
        });
        cx.emit(LightboxOpen(true));
        cx.notify();
    }

    pub fn dismiss(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(lightbox) = self.lightbox.take() else {
            return;
        };
        let previous = lightbox
            .previous
            .as_ref()
            .filter(|focus| focus.is_rendered(window));
        previous.unwrap_or(&self.focus).focus(window, cx);
        cx.emit(LightboxOpen(false));
        cx.notify();
    }

    fn advance(&mut self, forward: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut lightbox) = self.lightbox.take() else {
            return;
        };
        if lightbox.group.step(forward) {
            lightbox.viewer = self.viewer(lightbox.group.current(), window, cx);
            cx.notify();
        }
        self.lightbox = Some(lightbox);
    }

    fn viewer(&self, media: &Media, window: &mut Window, cx: &mut Context<Self>) -> Entity<Viewer> {
        let file = &media.attachment;
        let name = preview::typed_name(&file.name, &file.mime_type);
        let kind = if media.video() {
            Kind::Video
        } else {
            Kind::media(&name)
                .filter(|kind| kind.is_picture())
                .unwrap_or(Kind::Image)
        };
        let request = Request {
            name,
            url: media.url(),
            kind,
            size: Some(file.size_bytes),
            text: None,
        };
        let poster = self
            .previews
            .get(&file.file_id)
            .and_then(|p| p.image.clone());
        let viewer = cx.new(|cx| {
            Viewer::from_original(self.client.clone(), request, window, cx)
                .with_poster(poster)
                .in_lightbox()
        });
        viewer.update(cx, |viewer, cx| viewer.focus(window, cx));
        viewer
    }

    fn lightbox_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Some(lightbox) = &self.lightbox else {
            return;
        };
        let key = &event.keystroke;
        match key.key.as_str() {
            "left" if !key.modifiers.modified() => self.advance(false, window, cx),
            "right" if !key.modifiers.modified() => self.advance(true, window, cx),
            "c" | "s" if key.modifiers == Modifiers::secondary_key(cx) => {
                let media = lightbox.group.current().clone();
                let action = if key.key == "c" {
                    FileAction::Copy
                } else {
                    FileAction::SaveAs
                };
                self.perform(action, &media, window, cx);
            }
            _ => return,
        }
        window.prevent_default();
        cx.stop_propagation();
    }

    pub(super) fn overlay(&self, window: &Window, cx: &Context<Self>) -> Option<AnyElement> {
        let lightbox = self.lightbox.as_ref()?;
        let size = window.viewport_size();
        let file = lightbox.group.current();
        let position = lightbox.group.position();
        let label = match &position {
            Some(position) => format!("{}, {position}", file.attachment.name),
            None => file.attachment.name.clone(),
        };
        let backdrop = div()
            .id("gallery-backdrop")
            .absolute()
            .inset_0()
            .bg(black().opacity(0.5))
            .on_click(cx.listener(|this, event: &ClickEvent, window, cx| {
                if event.standard_click() {
                    cx.stop_propagation();
                    this.dismiss(window, cx);
                }
            }));
        let overlay = row()
            .id("gallery-lightbox")
            .role(Role::Dialog)
            .aria_label(label)
            .tab_group()
            .key_context(MEDIA)
            .on_action(cx.listener(|this, _: &CloseMedia, window, cx| {
                this.dismiss(window, cx);
                cx.stop_propagation();
            }))
            .on_key_down(cx.listener(Self::lightbox_key))
            .relative()
            .w(size.width)
            .h(size.height)
            .flex_none()
            .py(px(36.))
            .justify_center()
            .occlude()
            .on_scroll(|_, _, cx| cx.stop_propagation())
            .child(backdrop)
            .child(gutter(false, position.is_some(), cx))
            .child(self.card(lightbox, cx))
            .child(gutter(true, position.is_some(), cx))
            .focus_trap("gallery-lightbox", &lightbox.focus);
        Some(
            deferred(anchored().position(Point::default()).child(overlay))
                .with_priority(1)
                .into_any_element(),
        )
    }

    fn card(&self, lightbox: &Lightbox, cx: &Context<Self>) -> Div {
        column()
            .min_w_0()
            .flex_1()
            .h_full()
            .max_w(px(1500.))
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .rounded(px(14.))
            .border_1()
            .border_color(cx.theme().border)
            .shadow(vec![BoxShadow {
                color: black().opacity(0.35),
                offset: point(px(0.), px(12.)),
                blur_radius: px(30.),
                spread_radius: px(0.),
                inset: false,
            }])
            .overflow_hidden()
            .occlude()
            .child(self.bar(lightbox, cx))
            .children(self.transfer_notice(cx))
            .child(
                row()
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .child(lightbox.viewer.clone()),
            )
    }

    fn bar(&self, lightbox: &Lightbox, cx: &Context<Self>) -> Div {
        let file = lightbox.group.current();
        let name = &file.attachment.name;
        let detail = format!(
            "{} · {} · {}",
            name,
            file.attachment.mime_type,
            crate::widgets::bytes(file.attachment.size_bytes)
        );
        let menu = self.file_menu(file, cx);
        let viewer = lightbox.viewer.downgrade();
        let more = control("gallery-more", "More", I::Ellipsis)
            .dropdown_menu_with_anchor(Anchor::TopRight, move |popup, _, _| {
                menu.build(popup, false)
            })
            .on_open_change(move |open, _, cx| {
                let _ = viewer.update(cx, |viewer, cx| viewer.cover(*open, cx));
            });
        let download = file.clone();
        row()
            .w_full()
            .h(px(46.))
            .flex_none()
            .pl(px(14.))
            .pr(px(8.))
            .gap(px(2.))
            .border_b_1()
            .border_color(cx.theme().border)
            .child(desktop_icons::file(name, 16., cx))
            .child(
                div()
                    .id("gallery-filename")
                    .tooltip(move |window, cx| Tooltip::new(detail.clone()).build(window, cx))
                    .flex_1()
                    .min_w_0()
                    .ml(px(6.))
                    .mr(px(10.))
                    .truncate()
                    .text_ellipsis_middle()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(name.clone()),
            )
            .child(
                control("gallery-download", "Download", I::Download).on_click(cx.listener(
                    move |this, _, window, cx| {
                        this.perform(FileAction::Download, &download, window, cx);
                    },
                )),
            )
            .child(more)
            .child(
                control("gallery-close", "Close", I::X)
                    .on_click(cx.listener(|this, _, window, cx| this.dismiss(window, cx))),
            )
    }
}

fn control(id: &'static str, label: &'static str, icon: I) -> Button {
    Button::new(id)
        .ghost()
        .small()
        .size(px(30.))
        .rounded(px(7.))
        .icon(icon)
        .tooltip(label)
        .accessibility_label(label)
}

fn gutter(forward: bool, can_page: bool, cx: &Context<Gallery>) -> Div {
    let (id, title, glyph) = if forward {
        ("gallery-next", "Next", I::ChevronRight)
    } else {
        ("gallery-previous", "Previous", I::ChevronLeft)
    };
    row().w(px(64.)).justify_center().when(can_page, |gutter| {
        gutter.child(
            row()
                .id(id)
                .role(Role::Button)
                .aria_label(title)
                .focusable()
                .tab_stop(true)
                .tooltip(move |window, cx| Tooltip::new(title).build(window, cx))
                .size(px(34.))
                .rounded_full()
                .bg(black().opacity(0.35))
                .hover(|s| s.bg(black().opacity(0.6)))
                .focus_visible(|s| s.border_2().border_color(cx.theme().ring))
                .text_color(white())
                .justify_center()
                .cursor_pointer()
                .occlude()
                .child(icon(glyph, 16.))
                .on_click(
                    cx.listener(move |gallery, _, window, cx| gallery.advance(forward, window, cx)),
                ),
        )
    })
}
