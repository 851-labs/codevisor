use crate::{column, muted, row};
use desktop_callbacks::{Callbacks, Registration};
use gpui::{App, Context, Entity, Global, Render, Window, prelude::*, px};
use gpui_component::{Disableable, Sizable, button::Button};

struct Handler(Entity<SignIn>);

impl Global for Handler {}

pub struct SignIn {
    target: Option<Callbacks>,
    state: Option<Registration>,
    busy: bool,
}

pub fn install(target: Option<Callbacks>, cx: &mut App) {
    let view = cx.new(|cx| {
        let mut view = SignIn {
            target,
            state: None,
            busy: false,
        };
        view.apply(None, cx);
        view
    });
    cx.set_global(Handler(view));
}

pub fn disconnected(cx: &mut App) {
    if let Some(view) = setting(cx) {
        view.update(cx, |view, cx| {
            view.target = None;
            view.state = None;
            cx.notify();
        });
    }
}

pub fn setting(cx: &App) -> Option<Entity<SignIn>> {
    cx.try_global::<Handler>().map(|handler| handler.0.clone())
}

pub fn scheme(cx: &App) -> Option<String> {
    setting(cx)?
        .read(cx)
        .target
        .as_ref()
        .map(|target| target.scheme().to_owned())
}

pub fn ready(cx: &App) -> bool {
    setting(cx).is_some_and(|view| {
        let sign_in = view.read(cx);
        sign_in.target.is_some() && !sign_in.busy && sign_in.state == Some(Registration::Registered)
    })
}

impl SignIn {
    fn apply(&mut self, change: Option<bool>, cx: &mut Context<Self>) {
        let Some(target) = self.target.clone().filter(|_| !self.busy) else {
            return;
        };
        self.busy = true;
        cx.notify();
        crate::run(
            cx,
            async move {
                match change {
                    Some(true) => target.register()?,
                    Some(false) => target.unregister()?,
                    None => {}
                }
                Ok(target.registration()?)
            },
            |this, result, _| {
                this.state = result.ok();
                this.busy = false;
            },
        )
        .detach();
    }
}

impl Render for SignIn {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let (detail, label, change) = match self.state {
            _ if self.target.is_none() => {
                ("Restart Codevisor to accept sign-in links.", None, None)
            }
            None if self.busy => ("Checking for a sign-in handler…", None, None),
            None => (
                "Couldn’t update sign-in links. Check your desktop settings.",
                Some("Retry"),
                None,
            ),
            Some(Registration::Available) => (
                "Allow this profile to open Cloud and plugin sign-in links.",
                Some("Enable"),
                Some(true),
            ),
            Some(Registration::Registered) => (
                "Sign-in links open in this profile.",
                Some("Disable"),
                Some(false),
            ),
            Some(Registration::Conflict) => (
                "Another app or profile handles these sign-in links.",
                Some("Check Again"),
                None,
            ),
        };
        row()
            .gap(px(12.))
            .w_full()
            .child(
                column()
                    .flex_1()
                    .gap(px(2.))
                    .child("Browser Sign-In")
                    .child(muted(detail, cx).text_size(px(12.)).line_height(px(16.))),
            )
            .when_some(label, |row, label| {
                row.child(
                    Button::new("toggle-browser-sign-in")
                        .small()
                        .label(label)
                        .disabled(self.busy)
                        .on_click(cx.listener(move |this, _, _, cx| this.apply(change, cx))),
                )
            })
    }
}
