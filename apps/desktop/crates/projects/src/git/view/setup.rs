use crate::{
    git::{CloneSheet, Phase, api::Check, progress::byte_count},
    widgets::caption,
};
use desktop_ui::{column, row};
use gpui::{Context, Div, prelude::*, px};
use gpui_component::{Disableable as _, Sizable as _, checkbox::Checkbox, tooltip::Tooltip};

impl CloneSheet {
    pub(super) fn destination_hint(&self) -> Option<String> {
        if let Phase::Checked(check) = &self.phase
            && let Some(review) = &check.source
            && let Some(path) = &review.snapshot.home_relative_path
        {
            return Some(format!("Prefer ~/{path} on {}", self.machine));
        }
        self.base_folder.clone()
    }

    pub(super) fn copy_approved(&self) -> bool {
        matches!(&self.phase, Phase::Checked(check) if check.source.as_ref().is_some_and(|review| review.approval()))
    }

    pub(super) fn setup_files(&self, check: &Check, cx: &Context<Self>) -> Div {
        let Some(review) = &check.source else {
            return caption(
                "Couldn’t check env files. Clone without them or check Git access again.",
                cx,
            );
        };
        let files = &review.snapshot.env_files;
        if files.is_empty() {
            return caption("No local env files to copy.", cx);
        }
        let shown = review.snapshot.clone();
        let source = self
            .target
            .plan
            .as_ref()
            .and_then(|plan| plan.source.name.as_deref())
            .unwrap_or("the source machine");
        let allowed = shown.fits();
        let note = if allowed {
            format!(
                "These files may contain secrets. Only copy from {source} to {} if you trust the machine and repository.",
                self.machine
            )
        } else {
            "The env files exceed 8 MiB in total. Clone without them or reduce their size and check again.".to_owned()
        };
        column()
            .w_full()
            .gap(px(6.))
            .child(
                Checkbox::new("copy-env-files")
                    .small()
                    .label(format!("Copy env files ({})", files.len()))
                    .checked(review.approval())
                    .disabled(!allowed || !self.connected())
                    .on_change(cx.listener(move |this, checked, _, cx| {
                        if this.connected()
                            && let Phase::Checked(check) = &mut this.phase
                            && let Some(review) = &mut check.source
                        {
                            review.set_copy(&shown, *checked);
                            cx.notify();
                        }
                    })),
            )
            .child(caption(note, cx))
            .child(
                column()
                    .id("setup-env-files")
                    .w_full()
                    .max_h(px(80.))
                    .overflow_y_scroll()
                    .children(files.iter().map(|file| {
                        let path = file.path.clone();
                        row()
                            .w_full()
                            .flex_none()
                            .gap(px(8.))
                            .child(
                                caption(path.clone(), cx)
                                    .id(path.clone())
                                    .min_w_0()
                                    .flex_1()
                                    .truncate()
                                    .tooltip(move |window, cx| {
                                        Tooltip::new(path.clone()).build(window, cx)
                                    }),
                            )
                            .child(caption(byte_count(file.size as f64), cx))
                    })),
            )
    }
}
