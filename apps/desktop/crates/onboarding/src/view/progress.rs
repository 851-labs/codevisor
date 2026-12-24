use super::*;
use crate::{
    Step,
    api::Found,
    progress::{Kind, Phase, Row},
};
use gpui_component::tooltip::Tooltip;

const INDICATOR: f32 = 18.;
const ROW_GAP: f32 = 10.;
const MIN_SPACER: f32 = 12.;
const DETAIL_SIZE: f32 = 12.;
const DETAIL_WIDTH: f32 = 200.;

impl View<'_, '_> {
    pub(super) fn progress(&self, setup: &Setup, window: &Window) -> Div {
        let ready = setup.ready();
        let title = match setup.phase() {
            Phase::Failed(_) => "Some setup steps need attention",
            _ if ready && setup.models == Step::Skipped => "Setup complete",
            _ if ready => "You're all set",
            _ => "Getting things set up",
        };
        stack()
            .child(self.tile())
            .child(
                column()
                    .items_center()
                    .w_full()
                    .gap(px(4.))
                    .child(self.fade(title, 300, div().child(heading(title))))
                    .when(!setup.machine.is_empty(), |d| {
                        d.child(
                            muted(setup.machine.clone(), self.cx)
                                .max_w_full()
                                .truncate(),
                        )
                    }),
            )
            .child(
                self.card()
                    .gap(px(10.))
                    .children(setup.rows().into_iter().map(|step| self.step(step, window))),
            )
            .child(self.progress_actions(setup))
            .child(self.setup_links(setup))
    }

    fn progress_actions(&self, setup: &Setup) -> Div {
        let connection = setup.connection;
        let controls = column().w_full().items_center().min_h(px(36.)).gap(px(14.));
        match setup.phase() {
            Phase::Failed(kind) => {
                self.failed_step(controls, kind, Event::RefreshSetup(connection))
            }
            Phase::Ready | Phase::Slow => controls
                .when_some(start_note(setup), |d, note| {
                    d.child(muted(note, self.cx).text_size(px(12.)).text_center())
                })
                .child(
                    self.fade(
                        "started",
                        300,
                        div().child(
                            self.button("start", "Get Started", Event::GetStarted(connection))
                                .large()
                                .primary(),
                        ),
                    ),
                ),
            Phase::Working => {
                controls.child(self.button("hide", "Hide Setup", Event::Dismiss).ghost())
            }
            _ => controls,
        }
    }

    fn failed_step(&self, controls: Div, kind: Kind, refresh: Event) -> Div {
        let (note, retry) = match kind {
            Kind::Harnesses => (
                "Codevisor couldn’t find your harnesses. Open Harnesses to check your setup.",
                "Check Again",
            ),
            Kind::Projects => (
                "Codevisor couldn’t add all recent projects. You can add them in Projects.",
                "Check Again",
            ),
            Kind::Models => (
                "Codevisor couldn’t load models. Try again or open Harnesses to check your account.",
                "Try Again",
            ),
        };
        let alert = muted(note, self.cx)
            .text_center()
            .text_size(px(12.))
            .id("setup-failure")
            .role(Role::Alert)
            .aria_label(note);
        let buttons = actions()
            .child(self.button("refresh", retry, refresh).large().primary())
            .child(
                self.button("continue", "Continue Anyway", Event::Dismiss)
                    .large(),
            );
        controls.child(alert).child(buttons)
    }

    fn setup_links(&self, setup: &Setup) -> Div {
        let connection = setup.connection;
        actions()
            .child(
                self.button("harnesses", "Harnesses…", Event::Harnesses(connection))
                    .link(),
            )
            .child(
                self.button("projects", "Projects…", Event::Projects(connection))
                    .link(),
            )
            .child(
                self.button(
                    "machines",
                    "Machine Setup…",
                    Event::MachineSetup(connection),
                )
                .link(),
            )
            .child(
                self.button("server", "Change Server…", Event::Connect)
                    .link(),
            )
    }

    fn step(&self, step: Row<'_>, window: &Window) -> impl IntoElement + use<> {
        let theme = self.cx.theme();
        let (indicator, state) = self.indicator(step.state);
        let detail = match step.state {
            Some(Step::Skipped) => Detail::plain(state),
            Some(Step::Failed) if step.found.is_empty() => Detail::plain(state),
            None => Detail::plain(""),
            _ => {
                let available = detail_width(window, step.title);
                details(step.kind, step.found, |text| {
                    width(window, text, DETAIL_SIZE) <= available
                })
            }
        };
        let value = if detail.full.is_empty() || detail.full == state {
            state.to_owned()
        } else {
            format!("{state}, {}", detail.full)
        };
        row()
            .id(step.title)
            .role(Role::Status)
            .aria_label(step.title)
            .aria_value(value)
            .h(px(22.))
            .gap(px(ROW_GAP))
            .child(
                row()
                    .size(px(INDICATOR))
                    .flex_none()
                    .justify_center()
                    .child(indicator),
            )
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .when(step.state.is_none(), |d| {
                        d.text_color(theme.muted_foreground)
                    })
                    .child(step.title),
            )
            .child(div().flex_1().min_w(px(MIN_SPACER)))
            .when(detail.visible != detail.full, |d| {
                d.tooltip(move |window, cx| Tooltip::new(detail.full.clone()).build(window, cx))
            })
            .when(!detail.visible.is_empty(), |d| {
                let label = muted(detail.visible, self.cx)
                    .max_w(px(DETAIL_WIDTH))
                    .min_w_0()
                    .truncate()
                    .text_size(px(DETAIL_SIZE));
                d.child(self.fade(("detail", step.found.len()), 180, label))
            })
    }

    fn indicator(&self, step: Option<Step>) -> (AnyElement, &'static str) {
        let theme = self.cx.theme();
        let (indicator, state) = match step {
            None => (
                icon(IconName::CircleDashed, 15.)
                    .text_color(theme.muted_foreground)
                    .into_any_element(),
                "Pending",
            ),
            Some(Step::Running) => (Spinner::new().small().into_any_element(), "In progress"),
            Some(Step::Done) => (
                icon(IconName::CircleCheck, 15.)
                    .text_color(theme.success)
                    .into_any_element(),
                "Done",
            ),
            Some(Step::Skipped) => (
                icon(IconName::CircleMinus, 15.)
                    .text_color(theme.muted_foreground)
                    .into_any_element(),
                "Skipped",
            ),
            Some(Step::Failed) => (
                icon(IconName::TriangleAlert, 15.)
                    .text_color(theme.warning)
                    .into_any_element(),
                "Failed",
            ),
        };
        (self.fade(state, 200, row().child(indicator)), state)
    }
}

fn start_note(setup: &Setup) -> Option<&'static str> {
    if setup.phase() == Phase::Slow {
        return Some("Setup is taking a while. You can get started while it finishes.");
    }
    if setup.models == Step::Skipped {
        return Some("No models are available yet. Open Harnesses to set one up or sign in.");
    }
    None
}

struct Detail {
    full: String,
    visible: String,
}

impl Detail {
    fn plain(text: &str) -> Self {
        Self {
            full: text.to_owned(),
            visible: text.to_owned(),
        }
    }
}

fn detail_width(window: &Window, title: &str) -> f32 {
    let viewport = f32::from(window.viewport_size().width);
    let card = (viewport - 2. * horizontal_inset(window)).min(CARD_WIDTH);
    let padding = 2. * (CARD_PADDING + 1.);
    let fixed = INDICATOR + ROW_GAP * 3. + MIN_SPACER + width(window, title, 13.);
    (card - padding - fixed).clamp(0., DETAIL_WIDTH)
}

fn width(window: &Window, text: &str, size: f32) -> f32 {
    let run = window.text_style().to_run(text.len());
    let line = window
        .text_system()
        .shape_line(text.to_owned().into(), px(size), &[run], None);
    f32::from(line.width)
}

fn details(kind: Kind, found: &[Found], fits: impl Fn(&str) -> bool) -> Detail {
    let names: Vec<_> = found.iter().map(|item| item.name.as_str()).collect();
    let full = match names.as_slice() {
        [] => return Detail::plain(""),
        [one] => one.to_string(),
        [one, two] => format!("{one} and {two}"),
        [first @ .., last] => format!("{}, and {last}", first.join(", ")),
    };
    if fits(&full) {
        return Detail {
            visible: full.clone(),
            full,
        };
    }

    let count = names.len();
    let noun = match (kind, count) {
        (Kind::Harnesses, 1) => "harness",
        (Kind::Harnesses, _) => "harnesses",
        (Kind::Projects, 1) => "project",
        (Kind::Projects, _) => "projects",
        (Kind::Models, _) => return Detail::plain(""),
    };
    let mut visible = format!("{count} {noun}");
    if !fits(&visible) {
        visible.clear();
    }
    for shown in 1..count {
        let candidate = format!("{} +{}", names[..shown].join(", "), count - shown);
        if !fits(&candidate) {
            break;
        }
        visible = candidate;
    }
    Detail { full, visible }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_details_keep_the_full_list_and_use_the_widest_fitting_summary() {
        let found =
            ["Claude Code", "Codex", "Pi", "Muse Code"].map(|name| Found { name: name.into() });
        for (width, expected) in [
            (40, "Claude Code, Codex, Pi, and Muse Code"),
            (21, "Claude Code, Codex +2"),
            (14, "Claude Code +3"),
            (12, "4 harnesses"),
            (5, ""),
        ] {
            let detail = details(Kind::Harnesses, &found, |text| text.len() <= width);
            assert_eq!(detail.visible, expected);
            assert_eq!(detail.full, "Claude Code, Codex, Pi, and Muse Code");
        }
        let detail = details(Kind::Projects, &found[..1], |text| text.len() <= 9);
        assert_eq!(detail.visible, "1 project");
        assert_eq!(detail.full, "Claude Code");
    }
}
