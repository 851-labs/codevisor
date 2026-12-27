use super::{
    AttachButton, DOCK_BOTTOM, DOCK_GAP, EDITOR_GAP, EDITOR_LINE_HEIGHT, EDITOR_MAX_ROWS,
    EDITOR_TEXT_INSET, dock,
};
use crate::{BotState, ChatPane, controls};
use desktop_ui::{column, row};
use gpui::{
    AnyElement, App, ClickEvent, Context, Div, Entity, Pixels, Stateful, Window, container_query,
    div, prelude::*, px,
};
use gpui_component::{ActiveTheme, input::TextareaState};
use std::cell::Cell;

const DIAMETER: f32 = 36.;
const GAP: f32 = 10.;
const SURFACE_BORDER: f32 = 1.;
const HORIZONTAL_PADDING: f32 = 14.;
const VERTICAL_PADDING: f32 = 4.;
const ACTION_GAP: f32 = 8.;
const BUTTON_GROUP: &str = "slim-composer-buttons";
const MIN_TRANSCRIPT_HEIGHT: f32 = 48.;
const IMAGE_HEIGHT: f32 = 96.;
pub(super) const INSET: f32 = DIAMETER + GAP;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Layout {
    Standard,
    Compact,
    Expanded,
}

impl Layout {
    fn for_chat(bot: BotState, editing: bool, model_required: bool, expanded: bool) -> Self {
        if bot != BotState::Active || editing || model_required {
            Self::Standard
        } else if expanded {
            Self::Expanded
        } else {
            Self::Compact
        }
    }

    fn toggle(self) -> Option<bool> {
        match self {
            Self::Standard => None,
            Self::Compact => Some(true),
            Self::Expanded => Some(false),
        }
    }
}

impl ChatPane {
    fn bot_layout(&self) -> Layout {
        let editing = self.draft.revising()
            || self.draft.queue_id().is_some()
            || self.question.as_ref().is_some_and(|q| !q.request.in_turn());
        let model_required = self.bot == BotState::Active
            && self
                .detail
                .as_ref()
                .is_some_and(|detail| self.configuration.requires_selection(detail));
        Layout::for_chat(self.bot, editing, model_required, self.menu.bot_controls)
    }

    pub(super) fn compact_bot(&self) -> bool {
        self.bot_layout() == Layout::Compact
    }

    pub(crate) fn bot_model_toggle(&self) -> Option<bool> {
        self.bot_layout().toggle()
    }

    pub(super) fn bot_composer(&self, input: Div, cx: &mut Context<Self>) -> Div {
        let actions = self.slim_actions(cx);
        let field = slim_field(input, !self.files.is_empty(), cx);
        slim_bar(self.attach_button(cx), field, actions, cx)
    }

    fn slim_actions(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if self.saving() || self.running() {
            return Some(self.actions(cx).flex_col().into_any_element());
        }
        self.has_draft(cx).then(|| {
            let submit = cx.listener(|this, _, window, cx| this.submit(false, window, cx));
            slim_send(self.enabled(cx), submit, cx).into_any_element()
        })
    }
}

fn slim_send(
    enabled: bool,
    submit: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    cx: &App,
) -> Stateful<Div> {
    super::send_button(enabled, cx)
        .opacity(0.)
        .group_hover(BUTTON_GROUP, |s| s.opacity(1.))
        .when(enabled, |button| {
            button
                .tab_index(0)
                .focus_visible(|s| s.opacity(1.).border_2().border_color(cx.theme().ring))
                .on_click(submit)
        })
}

fn slim_bar(
    attach: AttachButton,
    field: impl IntoElement,
    actions: Option<AnyElement>,
    cx: &App,
) -> Div {
    let attach = attach
        .size(px(DIAMETER))
        .bg(cx.theme().background)
        .border_1()
        .border_color(cx.theme().foreground.opacity(0.12))
        .text_color(cx.theme().foreground)
        .shadow_sm();
    let buttons = column()
        .absolute()
        .left_0()
        .bottom_0()
        .w_full()
        .group(BUTTON_GROUP)
        .block_mouse_except_scroll()
        .items_center()
        .gap(px(ACTION_GAP))
        .children(actions)
        .child(attach);

    row()
        .w_full()
        .min_w_0()
        .gap(px(GAP))
        .items_end()
        .child(
            div()
                .relative()
                .flex_none()
                .size(px(DIAMETER))
                .child(buttons),
        )
        .child(field)
}

fn top_padding(has_chips: bool) -> f32 {
    if has_chips {
        HORIZONTAL_PADDING
    } else {
        VERTICAL_PADDING
    }
}

fn slim_field(input: Div, has_chips: bool, cx: &App) -> Div {
    controls::surface(cx)
        .flex_1()
        .min_h(px(DIAMETER))
        .rounded(px(DIAMETER / 2.))
        .px(px(HORIZONTAL_PADDING - SURFACE_BORDER))
        .pt(px(top_padding(has_chips) - SURFACE_BORDER))
        .pb(px(VERTICAL_PADDING - SURFACE_BORDER))
        .child(input)
}

pub(super) struct EditorRows {
    editor: Entity<TextareaState>,
    limit: Entity<Cell<Option<usize>>>,
}

impl EditorRows {
    pub(super) fn new(editor: &Entity<TextareaState>, window: &mut Window, cx: &mut App) -> Self {
        Self {
            editor: editor.clone(),
            limit: window.use_state(cx, |_, _| Cell::new(None)),
        }
    }

    pub(super) fn restore(&self, cx: &mut App) {
        self.set(EDITOR_MAX_ROWS, cx);
    }

    fn set(&self, rows: usize, cx: &mut App) {
        if self.limit.read(cx).replace(Some(rows)) != Some(rows) {
            self.editor
                .update(cx, |editor, cx| editor.set_auto_grow(1, rows, cx));
        }
    }
}

pub(super) fn pane(
    transcript: Div,
    panels: Vec<AnyElement>,
    chips: Option<AnyElement>,
    rows: EditorRows,
    render: impl FnOnce(Option<AnyElement>, &mut Window, &mut App) -> Div + 'static,
) -> impl IntoElement {
    container_query(move |bounds, window, cx| {
        let insets =
            DOCK_BOTTOM + top_padding(chips.is_some()) + VERTICAL_PADDING + 2. * EDITOR_TEXT_INSET;
        let mut available = bounds.height - px(MIN_TRANSCRIPT_HEIGHT + insets);
        if chips.is_some() {
            available -= px(EDITOR_GAP);
        }
        if !panels.is_empty() {
            available -= px(DOCK_GAP);
        }

        let mut spare = (available - px(EDITOR_LINE_HEIGHT)).max(px(0.));
        let chips = chips.map(|strip| {
            let reserve = if panels.is_empty() {
                px(0.)
            } else {
                px(DIAMETER).min(spare / 2.)
            };
            let (strip, height) = fit_block(
                "slim-attachments",
                strip,
                px(IMAGE_HEIGHT),
                spare - reserve,
                window,
                cx,
            );
            spare -= height;
            strip
        });
        let panels = (!panels.is_empty()).then(|| {
            let list = column().w_full().gap(px(DOCK_GAP)).children(panels);
            let (list, height) = fit_block(
                "slim-panels",
                list.into_any_element(),
                px(DIAMETER),
                spare,
                window,
                cx,
            );
            spare -= height;
            list
        });
        let extra_rows = (spare / px(EDITOR_LINE_HEIGHT)) as usize;
        rows.set((1 + extra_rows).min(EDITOR_MAX_ROWS), cx);
        let dock = dock()
            .flex_none()
            .children(panels)
            .child(render(chips, window, cx));
        column()
            .size_full()
            .items_center()
            .child(transcript)
            .child(dock)
    })
}

fn fit_block(
    id: &'static str,
    content: AnyElement,
    initial: Pixels,
    available: Pixels,
    window: &mut Window,
    cx: &mut App,
) -> (AnyElement, Pixels) {
    let measured = window.use_keyed_state(id, cx, |_, _| Cell::new(initial));
    let height = measured.read(cx).get().min(available);
    let block = column()
        .w_full()
        .flex_none()
        .max_h(height)
        .on_children_prepainted(move |children, window, cx| {
            if let Some(child) = children.first()
                && measured.read(cx).replace(child.size.height) != child.size.height
            {
                window.request_animation_frame();
            }
        })
        .id(id)
        .overflow_y_scroll()
        .child(column().w_full().flex_none().child(content));
    (block.into_any_element(), height)
}

#[cfg(all(test, feature = "ui-frames"))]
mod field_tests;

#[cfg(test)]
mod tests {
    use super::{BotState, Layout};

    #[test]
    fn only_active_bot_conversations_default_to_the_compact_field() {
        for bot in [BotState::Ordinary, BotState::Loading, BotState::Archived] {
            assert_eq!(Layout::for_chat(bot, false, false, false), Layout::Standard);
            assert_eq!(Layout::for_chat(bot, false, false, true).toggle(), None);
        }
        let layout = Layout::for_chat(BotState::Active, false, false, false);
        assert_eq!(layout, Layout::Compact);
        assert_eq!(layout.toggle(), Some(true));
        let expanded = Layout::for_chat(BotState::Active, false, false, true);
        assert_eq!(expanded, Layout::Expanded);
        assert_eq!(expanded.toggle(), Some(false));
    }

    #[test]
    fn editing_and_missing_models_cannot_hide_required_controls() {
        for expanded in [true, false] {
            for (editing, required) in [(false, true), (true, false), (true, true)] {
                let layout = Layout::for_chat(BotState::Active, editing, required, expanded);
                assert_eq!(layout, Layout::Standard);
                assert_eq!(layout.toggle(), None);
            }
        }
    }
}
