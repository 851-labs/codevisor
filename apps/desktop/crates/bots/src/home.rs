use crate::{BotEditorOptions, BotEvent, BotSidebar, sheet, sidebar::Availability};
use desktop_core::{Client, navigation::Machine};
use desktop_ui::{Spinner, column, icon, muted};
use gpui::{
    Context, Div, Entity, EventEmitter, FontWeight, Image, ImageFormat, IntoElement, Render,
    Window, div, img, prelude::*, px,
};
use gpui_component::{
    ActiveTheme,
    button::{Button, ButtonVariants},
};
use gpui_kit_assets::IconName;
use std::sync::Arc;

pub struct BotsHome {
    sidebar: Entity<BotSidebar>,
    options: Option<BotEditorOptions>,
    crew: [Arc<Image>; 3],
}

impl EventEmitter<BotEvent> for BotsHome {}

impl BotsHome {
    pub fn new(client: Client, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let sidebar = cx.new(|cx| BotSidebar::new(client, window, cx));
        cx.subscribe(&sidebar, |_, _, event: &BotEvent, cx| {
            cx.emit(event.clone())
        })
        .detach();
        Self::from_sidebar(sidebar, cx)
    }

    pub fn from_sidebar(sidebar: Entity<BotSidebar>, cx: &mut Context<Self>) -> Self {
        let home = cx.weak_entity();
        sidebar.update(cx, |sidebar, cx| sidebar.mount(home, cx));
        cx.observe(&sidebar, |_, _, cx| cx.notify()).detach();
        Self {
            sidebar,
            options: None,
            crew: crew_images(),
        }
    }

    pub fn set_routes(&mut self, routes: Vec<(Machine, Client)>, cx: &mut Context<Self>) {
        self.sidebar
            .update(cx, |sidebar, cx| sidebar.set_routes(routes, cx));
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        self.sidebar.update(cx, |sidebar, cx| sidebar.refresh(cx));
    }

    pub fn set_editor_options(&mut self, options: BotEditorOptions) {
        self.options = Some(options);
    }

    pub fn new_bot(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.sidebar.update(cx, |sidebar, cx| {
            if let Some(options) = self.options.take() {
                sidebar.set_editor_options(options);
            }
            sidebar.new_bot(window, cx);
        });
    }

    #[cfg(feature = "ui-frames")]
    pub fn frame_crew_ready(&self, window: &mut Window, cx: &mut gpui::App) -> bool {
        self.crew.iter().all(|image| {
            image.is_asset_cached(cx) && image.clone().get_render_image(window, cx).is_some()
        })
    }

    fn empty(&self, cx: &Context<Self>) -> Div {
        column().items_center().text_center()
            .child(self.crew())
            .child(div().mt(px(18.)).font_weight(FontWeight::BOLD)
                .text_size(px(17.)).child("No Bots Yet"))
            .child(muted("Bots are assistants that stick around. Give each one a name and a look, then message it any time.", cx)
                .max_w(px(360.)).mt(px(8.)).line_height(px(17.)))
            .child(div().mt(px(24.)).child(self.new_button(cx).primary().rounded(px(20.)).min_w(px(100.))
                .h(px(32.)).font_weight(FontWeight::SEMIBOLD).accessibility_id("sidebar.emptyNewBot")))
    }

    fn crew(&self) -> Div {
        let figure = |index: usize, side, left| {
            img(self.crew[index].clone())
                .absolute()
                .bottom_0()
                .left(px(left))
                .size(px(side))
        };
        div()
            .relative()
            .w(px(304.))
            .h(px(152.))
            .flex_shrink_0()
            .child(figure(0, 116., 0.))
            .child(figure(2, 116., 188.))
            .child(figure(1, 152., 76.))
    }

    fn unselected(&self, cx: &Context<Self>) -> Div {
        column()
            .items_center()
            .text_center()
            .max_w(px(360.))
            .gap(px(8.))
            .child(icon(IconName::MessagesSquare, 38.).text_color(cx.theme().muted_foreground))
            .child(
                div()
                    .text_size(px(17.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("No Bot Selected"),
            )
            .child(muted(
                "Choose a bot from the sidebar to continue the conversation.",
                cx,
            ))
            .child(div().mt(px(6.)).child(self.new_button(cx)))
    }

    fn new_button(&self, cx: &Context<Self>) -> Button {
        Button::new("new-bot")
            .label("New Bot")
            .on_click(cx.listener(|home, _, window, cx| home.new_bot(window, cx)))
    }
}

impl Render for BotsHome {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let pane = column()
            .size_full()
            .items_center()
            .justify_center()
            .p(px(32.))
            .text_size(px(13.))
            .text_color(cx.theme().foreground)
            .bg(cx.theme().background);
        let sidebar = self.sidebar.read(cx);
        match sidebar.availability() {
            Availability::Offline => pane
                .gap(px(10.))
                .child(icon(IconName::MessagesSquare, 38.).text_color(cx.theme().muted_foreground))
                .child(
                    div()
                        .text_size(px(17.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .child("Bots Unavailable"),
                )
                .child(muted(
                    "Reconnect to a bot’s machine to open its conversation.",
                    cx,
                ))
                .when(sidebar.can_retry(), |pane| {
                    pane.child(
                        Button::new("retry-bots")
                            .label("Try Again")
                            .on_click(cx.listener(|home, _, _, cx| home.refresh(cx))),
                    )
                })
                .when(sidebar.can_create_bot(), |pane| {
                    pane.child(self.new_button(cx))
                }),
            Availability::Loading => pane.child(Spinner::new()),
            Availability::Empty => pane.child(self.empty(cx)),
            Availability::Unselected => pane.child(self.unselected(cx)),
            Availability::Failed(message) => pane
                .gap(px(12.))
                .child(sheet::error(message, cx))
                .when(sidebar.can_retry(), |pane| {
                    pane.child(
                        Button::new("retry-bots")
                            .label("Try Again")
                            .on_click(cx.listener(|home, _, _, cx| home.refresh(cx))),
                    )
                }),
        }
    }
}

fn crew_images() -> [Arc<Image>; 3] {
    macro_rules! crew {
        ($member:literal) => {
            include_bytes!(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/",
                "BotsEmptyCrew.xcassets/bots-empty-crew-",
                $member,
                ".imageset/bots-empty-crew-",
                $member,
                ".png"
            ))
            .as_slice()
        };
    }
    [crew!("left"), crew!("leader"), crew!("right")]
        .map(|bytes| Arc::new(Image::from_bytes(ImageFormat::Png, bytes.to_vec())))
}
