use super::{LiveWorktree, Stage, log::Log};
use desktop_ui::{column, icon, row};
use gpui::{Context, Div, Render, Role, Window, div, prelude::*, px};
use gpui_component::{ActiveTheme, IconName};

impl Render for LiveWorktree {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let data = self.updates.borrow();
        let stage = data.stage;
        if stage == Stage::Waiting {
            return div();
        }
        let title = stage.title();
        let failed = matches!(stage, Stage::Failed | Stage::Interrupted);
        let log = &data.log;
        let expanded = stage.disclose(self.last, self.expanded);
        let mut header = row()
            .id("worktree-progress")
            .role(Role::Status)
            .aria_label(title.clone())
            .text_color(cx.theme().muted_foreground)
            .gap(px(6.))
            .when(failed, |d| {
                d.text_color(cx.theme().warning)
                    .child(icon(IconName::TriangleAlert, 13.))
            })
            .child(title);
        if log.len() > 0 {
            header = header
                .role(Role::Button)
                .aria_expanded(expanded)
                .cursor_pointer()
                .child(icon(
                    if expanded {
                        IconName::ChevronDown
                    } else {
                        IconName::ChevronRight
                    },
                    11.,
                ))
                .on_click(cx.listener(move |view, _, _, cx| {
                    if view.updates.borrow().stage != stage {
                        return;
                    }
                    if view.last != stage {
                        view.refresh(stage, cx);
                    }
                    view.expanded = !expanded;
                    if view.expanded && view.running() {
                        view.scroll.scroll_to_bottom();
                    }
                    cx.notify();
                }));
        }
        column()
            .min_w_0()
            .w_full()
            .flex_none()
            .px(px(8.))
            .text_size(px(12.))
            .gap(px(6.))
            .child(header)
            .when(expanded && log.len() > 0, |d| d.child(self.logs(log, cx)))
    }
}

impl LiveWorktree {
    fn logs(&self, log: &Log, cx: &Context<Self>) -> Div {
        let tone = cx.theme().muted_foreground;
        let label = if log.omitted == 0 {
            "Logs".to_owned()
        } else {
            format!("Logs · {} earlier lines omitted", log.omitted)
        };
        let copy = row()
            .id("copy-setup")
            .role(Role::Button)
            .aria_label("Copy worktree logs")
            .cursor_pointer()
            .rounded(px(5.))
            .p(px(4.))
            .hover(|d| d.bg(cx.theme().accent))
            .child(icon(IconName::Copy, 13.))
            .on_click(cx.listener(|view, _, _, cx| {
                let text = view.updates.borrow().log.text();
                crate::media::copy_text(text, cx);
            }));
        let body = column()
            .id("worktree-lines")
            .role(Role::Log)
            .aria_label("Worktree setup output")
            .w_full()
            .min_w_0()
            .max_h(px(144.))
            .track_scroll(&self.scroll)
            .overflow_scroll()
            .font_family(cx.theme().mono_font_family.clone())
            .line_height(px(18.))
            .whitespace_nowrap()
            .children(log.lines().map(|line| div().flex_none().child(line)));
        column()
            .min_w_0()
            .w_full()
            .rounded(px(10.))
            .p(px(8.))
            .gap(px(4.))
            .bg(cx.theme().foreground.opacity(0.045))
            .child(
                row()
                    .text_color(tone)
                    .text_size(px(11.))
                    .gap_1()
                    .child(label)
                    .child(div().flex_1())
                    .child(copy),
            )
            .child(body)
    }
}
