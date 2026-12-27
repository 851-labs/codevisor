use super::{buffer::SharedBuffer, *};
use crate::{document::Snapshot, keyboard::CloseMedia};
use desktop_ui::{ActionButton, column, muted, row, source, system_icon, typography};
use gpui_component::{
    ActiveTheme, Disableable, StyledExt, WindowExt, button::ButtonVariants, label::Label,
};
use gpui_kit_assets::IconName;

#[cfg(test)]
mod tests;

const TITLE: &str = "Review changes";
const DESCRIPTION: &str = "The file changed on the machine while you were editing. Your edits are preserved. Choose which version to continue with.";
const NOT_TEXT: &str = "This file is no longer editable text.";
const LINE_HEIGHT: Pixels = px(16.);

pub(super) struct ConflictReview {
    pub version: String,
    pub revision: u64,
    local: SharedString,
    remote: SharedString,
    cancel: FocusHandle,
    scroll: ScrollHandle,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Choice {
    Cancel,
    Machine,
    Keep,
}

#[derive(Debug, PartialEq)]
enum ReviewKey {
    Cancel,
    SuppressRepeat,
    Scroll(Scroll),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Scroll {
    Up,
    Down,
    PageUp,
    PageDown,
    Home,
    End,
}

impl Source {
    pub(super) fn conflict_banner(
        &self,
        view: Stateful<Div>,
        version: SharedString,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let allowed = self.editing_allowed(cx);
        let banner = conflict_notice(allowed, cx);
        if !allowed {
            return view.child(banner);
        }

        let focus = window
            .use_keyed_state("review-focus", cx, |_, cx| cx.focus_handle())
            .read(cx)
            .clone();
        let revision = self.document.read(cx).content.revision;
        let expected = version.clone();
        let entry = ActionButton::new(
            (ElementId::from(("review", revision)), version.clone()),
            cx.listener(move |this, event, window, cx| {
                cx.stop_propagation();
                if deliberate_click(event) {
                    this.review_conflict(&version, revision, window, cx);
                }
            }),
        )
        .track_focus(&focus)
        .label("Review Changes")
        .tooltip("Press F6 in the editor to focus Review Changes")
        .disabled(!self.document.read(cx).active());

        view.child(banner.child(row().gap(px(6.)).child(entry).child(muted("F6", cx))))
            .capture_key_down(cx.listener(move |this, event: &KeyDownEvent, window, cx| {
                if !focus_shortcut(event) || !this.focus.contains_focused(window, cx) {
                    return;
                }
                if !focus.is_rendered(window) || !this.can_start_review(window, cx) {
                    return;
                }
                let content = &this.document.read(cx).content;
                if conflict_at(content, &expected, revision).is_none() {
                    return;
                }
                focus.focus(window, cx);
                window.prevent_default();
                cx.stop_propagation();
            }))
    }

    pub(super) fn conflict(&self, cx: &Context<Self>) -> Option<Stateful<Div>> {
        let review = self.reviewing.as_ref()?;
        let content = &self.document.read(cx).content;
        let latest = conflict_at(content, &review.version, review.revision)?;
        let cancel = review.cancel.clone();
        let close = cancel.clone();
        let dialog = column()
            .id((ElementId::from(&review.cancel), "conflict"))
            .role(Role::Dialog)
            .aria_label(TITLE)
            .aria_description(DESCRIPTION)
            .track_focus(&self.focus)
            .tab_group()
            .size_full()
            .min_h_0()
            .min_w_0()
            .gap(px(16.))
            .p(px(20.))
            .child(heading(TITLE, 1))
            .child(muted(DESCRIPTION, cx))
            .child(review.versions(cx))
            .child(self.conflict_actions(review, latest, cx))
            .on_action(cx.listener(move |this, _: &CloseMedia, window, cx| {
                if window.modifiers().secondary(cx) {
                    cx.propagate();
                    return;
                }
                this.finish_review(&close, Choice::Cancel, window, cx);
            }))
            .capture_key_down(cx.listener(move |this, event, window, cx| {
                this.review_key(&cancel, event, window, cx);
            }));
        Some(dialog)
    }

    fn conflict_interactive(&self, window: &mut Window, cx: &mut App) -> bool {
        window.is_window_active()
            && self.current_page(cx)
            && self.document.read(cx).active()
            && self.focus.is_rendered(window)
            && !self.covered
            && !cx.has_active_drag()
            && !window.has_active_prompt()
            && !window.has_active_dialog(cx)
    }

    fn can_start_review(&self, window: &mut Window, cx: &mut App) -> bool {
        self.reviewing.is_none()
            && self.editing_allowed(cx)
            && !self.editor.read(cx).is_composing()
            && !(self.show_line && self.line.read(cx).is_composing())
            && self.conflict_interactive(window, cx)
    }

    fn review_conflict(
        &mut self,
        version: &str,
        revision: u64,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.can_start_review(window, cx) {
            return;
        }
        let content = &self.document.read(cx).content;
        let Some(latest) = conflict_at(content, version, revision) else {
            return;
        };
        let cancel = cx.focus_handle();
        self.reviewing = Some(ConflictReview {
            version: latest.version.clone(),
            revision: content.revision,
            local: content.text.to_string().into(),
            remote: SharedString::new(latest.content.as_deref().unwrap_or(NOT_TEXT)),
            cancel: cancel.clone(),
            scroll: ScrollHandle::new(),
        });
        self.cancel_find_navigation();
        cancel.focus(window, cx);
        cx.notify();
    }

    fn conflict_actions(
        &self,
        review: &ConflictReview,
        latest: &Snapshot,
        cx: &Context<Self>,
    ) -> Div {
        let editable = self.document.read(cx).active() && self.editing_allowed(cx);
        let button = |id: &'static str, choice: Choice| {
            let cancel = review.cancel.clone();
            let reason = choice.disabled_reason(latest, editable);
            ActionButton::new(
                id,
                cx.listener(move |this, event, window, cx| {
                    cx.stop_propagation();
                    if deliberate_click(event) {
                        this.finish_review(&cancel, choice, window, cx);
                    }
                }),
            )
            .disabled(reason.is_some())
            .tooltip(reason.unwrap_or_else(|| choice.hint()))
        };

        row()
            .w_full()
            .flex_none()
            .gap(px(16.))
            .flex_wrap()
            .child(
                button("cancel", Choice::Cancel)
                    .track_focus(&review.cancel)
                    .label("Cancel"),
            )
            .child(
                button("disk", Choice::Machine)
                    .label("Use Machine Version")
                    .danger(),
            )
            .child(
                button("keep", Choice::Keep)
                    .label("Keep My Edits")
                    .primary(),
            )
    }

    fn review_key(
        &mut self,
        cancel: &FocusHandle,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(review) = self.reviewing.as_ref().filter(|r| r.cancel == *cancel) else {
            return;
        };
        if window.has_active_prompt() {
            return;
        }
        match ReviewKey::resolve(event) {
            None => return,
            Some(ReviewKey::Cancel) => self.finish_review(cancel, Choice::Cancel, window, cx),
            Some(ReviewKey::SuppressRepeat) => {}
            Some(ReviewKey::Scroll(step)) => step.apply(&review.scroll, window),
        }
        window.prevent_default();
        cx.stop_propagation();
    }

    fn finish_review(
        &mut self,
        cancel: &FocusHandle,
        choice: Choice,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(review) = self.reviewing.as_ref().filter(|r| r.cancel == *cancel) else {
            return;
        };
        if !cancel.is_rendered(window) || !self.conflict_interactive(window, cx) {
            return;
        }
        let doc = self.document.read(cx);
        let Some(latest) = conflict_at(&doc.content, &review.version, review.revision) else {
            return;
        };
        if choice
            .disabled_reason(latest, self.editing_allowed(cx))
            .is_some()
        {
            return;
        }
        if choice != Choice::Cancel {
            self.document.update(cx, |doc, cx| {
                doc.resolve(&review.version, review.revision, choice == Choice::Keep, cx);
            });
            if self.buffer(cx).issue.is_some() {
                return;
            }
        }

        self.reviewing = None;
        if self.has_text(cx) {
            self.show_source();
            self.focus(window, cx);
        } else {
            self.focus.focus(window, cx);
        }
        cx.notify();
    }
}

impl Choice {
    fn disabled_reason(self, latest: &Snapshot, editable: bool) -> Option<&'static str> {
        match self {
            Self::Cancel => None,
            _ if !editable => Some("Editing is unavailable."),
            Self::Keep if latest.content.is_none() => Some(NOT_TEXT),
            Self::Keep if !latest.writable => Some("This file is read-only."),
            _ => None,
        }
    }

    fn hint(self) -> &'static str {
        match self {
            Self::Cancel => "Cancel review (Esc)",
            Self::Machine => "Discard your edits and use the version on the machine",
            Self::Keep => "Save your edits over the version on the machine",
        }
    }
}

impl ConflictReview {
    fn versions(&self, cx: &App) -> Stateful<Div> {
        let scroll = self.scroll.clone();
        let mut versions = column()
            .id("versions")
            .role(Role::ScrollView)
            .aria_label("File versions")
            .track_scroll(&self.scroll)
            .a11y_synthetic_children(move |tree| {
                let node = tree.parent_node();
                node.set_scroll_y_min(0.);
                node.set_scroll_y_max(scroll.max_offset().y.into());
                node.set_scroll_y((-scroll.offset().y).into());
            })
            .flex_1()
            .min_h_0()
            .gap(px(14.))
            .overflow_y_scroll()
            .child(version("Your edits", self.local.clone(), cx))
            .child(div().h(px(1.)).flex_none().bg(cx.theme().border))
            .child(version("On the machine", self.remote.clone(), cx));
        for (action, step) in [
            (AccessibleAction::ScrollUp, Scroll::PageUp),
            (AccessibleAction::ScrollDown, Scroll::PageDown),
        ] {
            let scroll = self.scroll.clone();
            versions = versions.on_a11y_action(action, move |_, window, _| {
                step.apply(&scroll, window);
            });
        }
        versions
    }
}

impl ReviewKey {
    fn resolve(event: &KeyDownEvent) -> Option<Self> {
        if event.keystroke.modifiers.modified() {
            return None;
        }
        let step = match event.keystroke.key.as_str() {
            "enter" | "space" | "escape" if event.is_held => return Some(Self::SuppressRepeat),
            "escape" => return Some(Self::Cancel),
            "up" => Scroll::Up,
            "down" => Scroll::Down,
            "pageup" => Scroll::PageUp,
            "pagedown" => Scroll::PageDown,
            "home" => Scroll::Home,
            "end" => Scroll::End,
            _ => return None,
        };
        Some(Self::Scroll(step))
    }
}

impl Scroll {
    fn apply(self, scroll: &ScrollHandle, window: &mut Window) {
        let mut offset = scroll.offset();
        let page = scroll.bounds().size.height;
        offset.y = self.destination(offset.y, page, scroll.max_offset().y);
        scroll.set_offset(offset);
        window.refresh();
    }

    fn destination(self, y: Pixels, page: Pixels, max: Pixels) -> Pixels {
        let next = match self {
            Self::Up => y + LINE_HEIGHT,
            Self::Down => y - LINE_HEIGHT,
            Self::PageUp => y + page,
            Self::PageDown => y - page,
            Self::Home => px(0.),
            Self::End => -max,
        };
        next.clamp(-max, px(0.))
    }
}

fn conflict_at<'a>(
    content: &'a SharedBuffer,
    version: &str,
    revision: u64,
) -> Option<&'a Snapshot> {
    let Some(Issue::Conflict(latest)) = &content.buffer.issue else {
        return None;
    };
    (content.revision == revision && latest.version == version).then_some(latest)
}

fn deliberate_click(event: &ClickEvent) -> bool {
    event.standard_click()
        && event.click_count() == 1
        && !event.first_focus()
        && !event.modifiers().modified()
        && !matches!(event, ClickEvent::Mouse(mouse) if mouse.down.modifiers.modified())
}

fn focus_shortcut(event: &KeyDownEvent) -> bool {
    !event.is_held && !event.keystroke.modifiers.modified() && event.keystroke.key == "f6"
}

fn conflict_notice(allowed: bool, cx: &App) -> Div {
    let text = if allowed {
        "This file changed elsewhere"
    } else {
        "This file changed elsewhere. Open the editor to review the changes."
    };
    row()
        .w_full()
        .flex_none()
        .flex_wrap()
        .justify_between()
        .p(px(12.))
        .gap(px(8.))
        .text_size(px(12.))
        .bg(cx.theme().warning.opacity(0.12))
        .child(
            row()
                .id("conflict-notice")
                .role(Role::Status)
                .aria_label(text)
                .gap(px(6.))
                .child(system_icon(
                    "exclamationmark.triangle",
                    IconName::TriangleAlert,
                    14,
                ))
                .child(text),
        )
}

fn heading(title: &'static str, level: u8) -> Stateful<Div> {
    div()
        .id((ElementId::from("heading"), title))
        .role(Role::Heading)
        .aria_level(level.into())
        .aria_label(title)
        .refine_style(&typography::heading(level + 1))
        .child(title)
}

fn version(title: &'static str, text: SharedString, cx: &App) -> Div {
    column()
        .flex_shrink_0()
        .gap(px(14.))
        .child(heading(title, 2))
        .child(
            Label::new(text)
                .id(title)
                .selectable(true)
                .w_full()
                .font_family(source::family(cx))
                .font_features(source::TABULAR_DIGITS.clone())
                .text_size(px(12.))
                .line_height(LINE_HEIGHT),
        )
}
