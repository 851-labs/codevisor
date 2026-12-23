use crate::{
    BotEditorOptions, BotEvent,
    conversation::Bot,
    editor::{Editor, Target},
    sheet,
};
use desktop_core::Client;
use desktop_ui::{column, icon, muted, run};
use gpui::{
    Context, Div, EventEmitter, FontWeight, Image, ImageFormat, IntoElement, Render, Task, Window,
    div, img, prelude::*, px,
};
use gpui_component::{
    ActiveTheme,
    button::{Button, ButtonVariants},
};
use gpui_kit_assets::IconName;
use std::sync::Arc;

/// The detail pane shown in Bots mode when the shell has no selected session.
pub struct BotsHome {
    client: Client,
    editor_options: BotEditorOptions,
    has_bots: Option<bool>,
    error: Option<String>,
    load: Option<Task<()>>,
    crew: [Arc<Image>; 3],
}

impl EventEmitter<BotEvent> for BotsHome {}

impl BotsHome {
    pub fn new(client: Client, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut home = Self {
            client,
            editor_options: BotEditorOptions::default(),
            has_bots: None,
            error: None,
            load: None,
            crew: crew_images(),
        };
        home.refresh(cx);
        home
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
        self.load = Some(run(
            cx,
            async move { Ok(!client.get::<Vec<Bot>>("/v1/bots").await?.is_empty()) },
            |home, result, _| match result {
                Ok(has_bots) => {
                    home.has_bots = Some(has_bots);
                    home.error = None;
                }
                Err(error) => home.error = Some(error.to_string()),
            },
        ));
    }

    /// Applies to subsequently opened sheets.
    pub fn set_editor_options(&mut self, options: BotEditorOptions) {
        self.editor_options = options;
    }

    pub fn new_bot(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let editor = Editor::open(
            self.client.clone(),
            self.editor_options.clone(),
            Target::Create,
            window,
            cx,
        );
        cx.subscribe(&editor, |home, _, event: &BotEvent, cx| {
            if matches!(event, BotEvent::Changed) {
                home.refresh(cx);
            }
            cx.emit(event.clone());
        })
        .detach();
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
        if let Some(message) = &self.error {
            return pane
                .gap(px(12.))
                .child(sheet::error(message.clone(), cx))
                .child(
                    Button::new("retry-bots")
                        .label("Try Again")
                        .on_click(cx.listener(|home, _, _, cx| home.refresh(cx))),
                );
        }
        match self.has_bots {
            None => pane,
            Some(false) => pane.child(self.empty(cx)),
            Some(true) => pane.child(self.unselected(cx)),
        }
    }
}

// Use the app's original artwork, without a runtime dependency on the checkout.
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
