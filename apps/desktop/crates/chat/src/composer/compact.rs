use crate::{BotState, ChatPane, controls};
use desktop_ui::row;
use gpui::{App, Context, Div, prelude::*, px};
use gpui_component::ActiveTheme;

const DIAMETER: f32 = 36.;
const GAP: f32 = 10.;
const SURFACE_BORDER: f32 = 1.;
const FIELD_INSET: f32 = 14.;
const TEXT_INSET: f32 = 10.;
const EDITOR_BOX_PADDING: f32 = 4.;
const EDITOR_SPACING: f32 = TEXT_INSET - EDITOR_BOX_PADDING;
const ACTION_GAP: f32 = 8.;
const ACTION_ROW_HEIGHT: f32 = DIAMETER - 2. * SURFACE_BORDER;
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
        let show_actions = self.has_draft(cx) || self.saving();
        let actions = show_actions.then(|| self.actions(cx));
        let field = slim_field(input, !self.files.is_empty(), actions, cx);

        row()
            .w_full()
            .min_w_0()
            .gap(px(GAP))
            .items_end()
            .child(
                self.attach_button(cx)
                    .size(px(DIAMETER))
                    .bg(cx.theme().background)
                    .border_1()
                    .border_color(cx.theme().foreground.opacity(0.12))
                    .text_color(cx.theme().foreground)
                    .shadow_sm(),
            )
            .child(field)
    }
}

fn slim_field(input: Div, has_chips: bool, actions: Option<Div>, cx: &App) -> Div {
    let top = if has_chips {
        FIELD_INSET
    } else {
        EDITOR_SPACING
    };
    let stack = input
        .flex_1()
        .gap(px(EDITOR_SPACING))
        .pt(px(top - SURFACE_BORDER))
        .pb(px(EDITOR_SPACING - SURFACE_BORDER));

    controls::surface(cx)
        .flex_row()
        .flex_1()
        .items_end()
        .min_h(px(DIAMETER))
        .rounded(px(DIAMETER / 2.))
        .px(px(FIELD_INSET - SURFACE_BORDER))
        .gap(px(ACTION_GAP))
        .child(stack)
        .children(actions.map(|buttons| buttons.h(px(ACTION_ROW_HEIGHT))))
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
