use super::*;
use email::{Fields, Outcome};
use gpui::{AppContext, Entity, Subscription};
use gpui_component::input::{InputEvent, InputState};

pub(super) struct Form {
    pub step: Step,
    pub email: Entity<InputState>,
    pub password: Entity<InputState>,
    pub code: Entity<InputState>,
    pub resent: bool,
    _subscriptions: Vec<Subscription>,
}
impl Form {
    pub fn fields(&self, cx: &App) -> Fields {
        Fields {
            email: email::normalize(&self.email.read(cx).value()),
            password: self.password.read(cx).text().to_string(),
            code: self.code.read(cx).text().to_string(),
        }
    }
    fn new(
        step: Step,
        address: String,
        manual: bool,
        window: &mut Window,
        cx: &mut Context<AccountPane>,
    ) -> Self {
        let email = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder(if manual {
                    "Code or approval link"
                } else {
                    "you@example.com"
                })
                .default_value(address)
        });
        let password = cx.new(|cx| {
            InputState::new(window, cx)
                .masked(true)
                .placeholder(if step == Step::SignIn {
                    "Password"
                } else {
                    "At least 8 characters"
                })
        });
        let code = cx.new(|cx| InputState::new(window, cx).placeholder("6-digit code"));
        let mut subscriptions = vec![];
        for input in [&email, &password, &code] {
            subscriptions.push(cx.subscribe_in(
                input,
                window,
                |pane, field, event: &InputEvent, window, cx| match event {
                    InputEvent::Change => {
                        if let Page::Email(form) = &mut pane.page {
                            form.resent = false;
                            if field == &form.code {
                                let value = field.read(cx).value();
                                let clean = email::digits(&value);
                                if value.as_ref() != clean {
                                    field.update(cx, |s, cx| s.set_value(clean, window, cx))
                                }
                            }
                        }
                        cx.notify()
                    }
                    InputEvent::PressEnter { .. } if !pane.busy() => {
                        if let Page::Email(form) = &pane.page
                            && field == &form.email
                            && form.step.password()
                        {
                            form.password.update(cx, |s, cx| s.focus(window, cx));
                        } else {
                            pane.submit(false, window, cx)
                        }
                    }
                    _ => {}
                },
            ));
        }
        if step != Step::Updated {
            let target = if step.code() { &code } else { &email };
            target.update(cx, |s, cx| s.focus(window, cx));
        }
        Self {
            step,
            email,
            password,
            code,
            resent: false,
            _subscriptions: subscriptions,
        }
    }
}

impl AccountPane {
    pub(super) fn enter_code(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.error = None;
        self.page = Page::EnterCode(Form::new(Step::SignIn, String::new(), true, window, cx));
        cx.notify()
    }
    pub(super) fn email(
        &mut self,
        step: Step,
        address: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.job = None;
        self.error = None;
        self.page = Page::Email(Form::new(step, address, false, window, cx));
        cx.notify()
    }
    pub(super) fn navigate(&mut self, step: Step, window: &mut Window, cx: &mut Context<Self>) {
        if let Page::Email(form) = &self.page {
            self.email(step, form.email.read(cx).value().to_string(), window, cx)
        }
    }
    pub(super) fn submit(&mut self, resend: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let Some(cloud) = self.cloud.clone() else {
            return;
        };
        if let Page::EnterCode(form) = &self.page {
            match DeviceLink::from_input(&form.email.read(cx).value(), &cloud.origin) {
                Some(link) => self.review(link, cx),
                None => {
                    self.error = Some(Problem::InvalidCode);
                    cx.notify()
                }
            }
            return;
        }
        let Page::Email(form) = &self.page else {
            return;
        };
        let step = form.step;
        if step == Step::Updated {
            return self.navigate(Step::SignIn, window, cx);
        }
        let fields = form.fields(cx);
        if !resend && !fields.valid(step) {
            return;
        }
        self.error = None;
        self.job = Some(desktop_ui::run_in(
            window,
            cx,
            async move { Ok(fields.submit(cloud, step, resend).await) },
            |pane, result, window, cx| {
                pane.job = None;
                match result.unwrap_or(Err(Problem::Network)) {
                    Ok(Outcome::Session(t)) => pane.adopt(Ok(t), cx),
                    Ok(Outcome::Next(step, error)) => {
                        pane.navigate(step, window, cx);
                        pane.error = error
                    }
                    Ok(Outcome::Resent) => {
                        if let Page::Email(f) = &mut pane.page {
                            f.code.update(cx, |s, cx| {
                                s.set_value("", window, cx);
                                s.focus(window, cx)
                            });
                            f.resent = true;
                        }
                    }
                    Err(e) => pane.error = Some(e),
                }
            },
        ));
        cx.notify();
    }
}
