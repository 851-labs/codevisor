use crate::{
    git::{
        Activity, CloneSheet, Phase, Presentation, Purpose, Running,
        api::{Access, AuthStatus, Check},
    },
    picker::AddEvent,
    routes::Routes,
};
use desktop_core::Client;
use desktop_ui::column;
use gpui::{
    Bounds, Context, Entity, Focusable, Modifiers, Pixels, Render, ScrollHandle, Task,
    TestAppContext, VisualTestContext, Window, div, point, prelude::*, px, size,
};
use tokio::sync::oneshot;

struct Dialog {
    sheet: Entity<CloneSheet>,
    panel: ScrollHandle,
    cancellations: usize,
    _routes: Routes,
}

impl Render for Dialog {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div().size_full().flex().items_center().child(
            column()
                .id("panel")
                .track_scroll(&self.panel)
                .w(px(CloneSheet::PICKER_WIDTH))
                .max_h_full()
                .overflow_hidden()
                .child(self.sheet.clone()),
        )
    }
}

fn mount(app: &mut TestAppContext, frame: bool) -> (Entity<Dialog>, &mut VisualTestContext) {
    app.update(gpui_component::init);
    app.add_window_view(move |window, cx| {
        let client = Client::new("https://clone.invalid", None).unwrap();
        let mut routes = Routes::new(client, Some("local".into()));
        routes.current.name = Some("This Mac".into());
        let target = routes.current.clone().into();
        let sheet = cx.new(|cx| {
            if frame {
                CloneSheet::frame(target, window, cx)
            } else {
                CloneSheet::build_with_details(
                    target,
                    Purpose::Clone,
                    Presentation::AddProject,
                    false,
                    window,
                    cx,
                )
            }
        });
        cx.subscribe(&sheet, |dialog: &mut Dialog, _, event: &AddEvent, _| {
            if matches!(event, AddEvent::Cancel) {
                dialog.cancellations += 1;
            }
        })
        .detach();
        Dialog {
            sheet,
            panel: ScrollHandle::new(),
            cancellations: 0,
            _routes: routes,
        }
    })
}

fn draw(dialog: &Entity<Dialog>, cx: &mut VisualTestContext) -> Bounds<Pixels> {
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        dialog.read(cx).panel.bounds()
    })
}

fn painted(window: &mut Window, panel: Bounds<Pixels>, x: f32, y: f32, w: f32, h: f32) -> bool {
    let bounds = Bounds::new(
        point(panel.left() + px(x), panel.top() + px(y)),
        size(px(w), px(h)),
    )
    .scale(window.scale_factor());
    window
        .painted_quads()
        .iter()
        .any(|quad| quad.bounds == bounds)
}

#[test]
fn empty_clone_and_frame_fit_the_native_card_divider_and_footer() {
    for frame in [false, true] {
        let mut app = TestAppContext::single();
        let (dialog, cx) = mount(&mut app, frame);
        let sheet = dialog.read_with(cx, |dialog, _| dialog.sheet.clone());
        if !frame {
            sheet.update(cx, |sheet, cx| {
                sheet.base_folder = Some("/projects".into());
                cx.notify();
            });
        }
        let panel = draw(&dialog, cx);
        assert_eq!(panel.size, size(px(460.), px(227.)));
        cx.update(|window, cx| {
            let sheet = sheet.read(cx);
            assert!(sheet.url.focus_handle(cx).is_focused(window));
            if frame {
                assert!(sheet.empty_frame(cx));
            }
            for (input, center) in [(&sheet.url, 100.), (&sheet.name, 137.)] {
                let bounds = input.read(cx).input_bounds();
                assert_eq!(bounds.right(), panel.right() - px(34.));
                assert!((bounds.center().y - panel.top() - px(center)).abs() <= px(1.));
            }
            assert!(painted(window, panel, 24., 82., 412., 73.));
            assert!(painted(window, panel, 34., 118., 392., 1.));
            assert!(painted(window, panel, 24., 175., 70., 28.));
            assert!(painted(window, panel, 373., 175., 63., 28.));
            assert!(!painted(window, panel, 221., 175., 144., 28.));
        });
    }
}

#[test]
fn entering_a_url_reveals_access_and_destination_and_preserves_a_custom_name() {
    let mut app = TestAppContext::single();
    let (dialog, cx) = mount(&mut app, false);
    let sheet = dialog.read_with(cx, |dialog, _| dialog.sheet.clone());
    sheet.update(cx, |sheet, cx| {
        sheet.base_folder = Some("/projects".into());
        cx.notify();
    });
    let empty = draw(&dialog, cx);
    cx.simulate_keystrokes("space enter");
    assert_eq!(draw(&dialog, cx).size, empty.size);
    cx.simulate_input("https://example.invalid/team/project.git");
    let filled = draw(&dialog, cx);
    assert!(filled.size.height > empty.size.height);
    cx.update(|window, cx| {
        let sheet = sheet.read(cx);
        assert_eq!(sheet.name.read(cx).value().as_str(), "project");
        assert!(sheet.can_start(cx));
        assert!(sheet.can_check(cx));
        assert!(painted(window, filled, 221., 203., 144., 28.));
    });
    cx.simulate_click(
        point(filled.right() - px(50.), filled.top() + px(137.)),
        Modifiers::none(),
    );
    draw(&dialog, cx);
    cx.simulate_input("custom");
    let edited = sheet.read_with(cx, |sheet, cx| sheet.name.read(cx).value());
    assert!(edited.contains("custom"));
    cx.update(|window, cx| {
        sheet.read(cx).url.focus_handle(cx).focus(window, cx);
    });
    draw(&dialog, cx);
    cx.simulate_input("/other.git");
    sheet.read_with(cx, |sheet, cx| {
        assert!(sheet.url.read(cx).value().contains("other.git"));
        assert_eq!(sheet.name.read(cx).value(), edited);
    });
}

#[test]
fn cancel_stops_a_check_before_dismissing_the_form() {
    let mut app = TestAppContext::single();
    let (dialog, cx) = mount(&mut app, false);
    let sheet = dialog.read_with(cx, |dialog, _| dialog.sheet.clone());
    draw(&dialog, cx);
    cx.simulate_input("git@example.invalid:team/project.git");
    sheet.update(cx, |sheet, cx| {
        sheet.phase = Phase::Checking {
            _task: Task::ready(()),
        };
        cx.notify();
    });
    let checking = draw(&dialog, cx);
    cx.simulate_click(
        point(checking.left() + px(59.), checking.bottom() - px(38.)),
        Modifiers::none(),
    );
    let panel = draw(&dialog, cx);
    cx.update(|window, cx| {
        assert_eq!(dialog.read(cx).cancellations, 0);
        assert!(matches!(sheet.read(cx).phase, Phase::Editing));
        assert!(sheet.read(cx).url.focus_handle(cx).is_focused(window));
    });
    cx.simulate_click(
        point(panel.left() + px(59.), panel.top() + px(189.)),
        Modifiers::none(),
    );
    dialog.read_with(cx, |dialog, _| assert_eq!(dialog.cancellations, 1));
}

#[test]
fn escape_from_sign_in_restores_the_url_after_an_access_failure() {
    let mut app = TestAppContext::single();
    let (dialog, cx) = mount(&mut app, false);
    let sheet = dialog.read_with(cx, |dialog, _| dialog.sheet.clone());
    draw(&dialog, cx);
    let url = "https://example.invalid/team/project.git";
    cx.simulate_input(url);
    let ready = draw(&dialog, cx);
    sheet.update(cx, |sheet, cx| {
        sheet.phase = Phase::Checked(Check {
            access: Access {
                ok: false,
                code: Some("auth_failed".into()),
            },
            status: Some(AuthStatus {
                host: "example.invalid".into(),
                provider: None,
                cli: None,
                supported: true,
                cli_installed: true,
                signed_in: false,
                copies_to_sandboxes: None,
                account: None,
            }),
            source: None,
        });
        cx.notify();
    });
    let failed = draw(&dialog, cx);
    assert!(failed.size.height > ready.size.height);
    cx.simulate_click(
        point(failed.right() - px(55.), failed.bottom() - px(84.)),
        Modifiers::none(),
    );
    draw(&dialog, cx);
    cx.update(|window, cx| {
        let sheet = sheet.read(cx);
        assert!(matches!(sheet.phase, Phase::Confirm(_)));
        assert!(sheet.focus.is_focused(window));
    });
    cx.simulate_keystrokes("escape");
    assert_eq!(draw(&dialog, cx).size, ready.size);
    cx.update(|window, cx| {
        let sheet = sheet.read(cx);
        assert!(sheet.url.focus_handle(cx).is_focused(window));
        assert_eq!(sheet.url.read(cx).value().as_str(), url);
        assert_eq!(dialog.read(cx).cancellations, 0);
    });
}

#[test]
fn cancelling_a_running_clone_stops_the_job_without_dismissing_the_sheet() {
    let mut app = TestAppContext::single();
    let (dialog, cx) = mount(&mut app, false);
    let sheet = dialog.read_with(cx, |dialog, _| dialog.sheet.clone());
    let (stop, mut stopped) = oneshot::channel();
    cx.update(|window, cx| {
        sheet.update(cx, |sheet, cx| {
            sheet.phase = Phase::Running(Running {
                activity: Activity::Cloning {
                    progress: None,
                    lines: ["Receiving objects".into()].into(),
                    scroll: ScrollHandle::new(),
                },
                cancel: Some(stop),
                _follow: Task::ready(()),
            });
            window.focus(&sheet.focus, cx);
            cx.notify();
        });
    });
    let panel = draw(&dialog, cx);
    assert!(panel.size.height > px(227.));
    cx.simulate_click(
        point(panel.left() + px(59.), panel.bottom() - px(38.)),
        Modifiers::none(),
    );
    stopped.try_recv().unwrap();
    cx.simulate_keystrokes("escape");
    dialog.read_with(cx, |dialog, _| assert_eq!(dialog.cancellations, 0));
}
