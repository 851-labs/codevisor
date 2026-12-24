use super::*;
use crate::{document, widgets::button};
use desktop_ui::{column, muted, row};
use gpui_component::{ActiveTheme, label::Label};

pub(super) struct ConflictReview {
    pub version: String,
    pub revision: u64,
    local: SharedString,
    remote: SharedString,
}

impl Source {
    pub(super) fn review_conflict(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.editing_allowed(cx) || !self.current_page(cx) {
            return;
        }
        let content = &self.document.read(cx).content;
        let Some(Issue::Conflict(latest)) = &content.buffer.issue else {
            return;
        };
        self.reviewing = Some(ConflictReview {
            version: latest.version.clone(),
            revision: content.revision,
            local: content.text.to_string().into(),
            remote: latest
                .content
                .as_deref()
                .unwrap_or("This file is no longer editable text.")
                .to_owned()
                .into(),
        });
        self.focus.focus(window, cx);
        cx.notify();
    }

    pub(super) fn conflict(
        &self,
        review: &ConflictReview,
        latest: &document::Snapshot,
        cx: &Context<Self>,
    ) -> Div {
        let description = "The file changed on the machine while you were editing. Your edits are preserved. Choose which version to continue with.";
        let versions = column()
            .id("versions")
            .flex_1()
            .min_h_0()
            .gap(px(14.))
            .overflow_y_scroll()
            .child(version("Your edits", review.local.clone(), cx))
            .child(div().h(px(1.)).bg(cx.theme().border))
            .child(version("On the machine", review.remote.clone(), cx));
        column()
            .size_full()
            .gap(px(16.))
            .p(px(16.))
            .child(
                div()
                    .text_size(px(20.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("Review changes"),
            )
            .child(muted(description, cx))
            .child(versions)
            .child(self.conflict_actions(latest, review.revision, cx))
    }

    fn conflict_actions(
        &self,
        latest: &document::Snapshot,
        revision: u64,
        cx: &Context<Self>,
    ) -> Div {
        let version = latest.version.clone();
        let keep_version = version.clone();
        row()
            .gap(px(8.))
            .flex_wrap()
            .child(
                button("cancel", "Cancel", false, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.reviewing = None;
                    cx.notify();
                })),
            )
            .child(
                button("disk", "Use Machine Version", false, cx)
                    .text_color(cx.theme().danger)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !this.editing_allowed(cx) || !this.current_page(cx) {
                            return;
                        }
                        this.document
                            .update(cx, |doc, cx| doc.resolve(&version, revision, false, cx))
                    })),
            )
            .when(latest.writable && latest.content.is_some(), |bar| {
                bar.child(
                    button("keep", "Keep My Edits", true, cx).on_click(cx.listener(
                        move |this, _, _, cx| {
                            if !this.editing_allowed(cx) || !this.current_page(cx) {
                                return;
                            }
                            this.document.update(cx, |doc, cx| {
                                doc.resolve(&keep_version, revision, true, cx)
                            })
                        },
                    )),
                )
            })
    }
}

fn version(title: &'static str, text: SharedString, cx: &App) -> Div {
    column()
        .flex_shrink_0()
        .gap(px(8.))
        .child(div().font_weight(FontWeight::SEMIBOLD).child(title))
        .child(
            Label::new(text)
                .id(title)
                .selectable(true)
                .font_family(cx.theme().mono_font_family.clone())
                .text_size(px(12.)),
        )
}
