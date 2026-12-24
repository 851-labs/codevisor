use crate::{ChatPane, Setting, controls::tool};
use desktop_transcript::{ModelFallback, TranscriptPane};
use gpui::{Context, Div, Entity, prelude::*};
use gpui_kit_assets::IconName;

#[derive(Default)]
pub(crate) struct FallbackNotice {
    cursor: u64,
    current: Option<ModelFallback>,
}

impl FallbackNotice {
    pub(crate) fn pending(&self) -> bool {
        self.current.is_some()
    }

    fn apply(&mut self, event: &ModelFallback) -> bool {
        if event.cursor <= self.cursor {
            return false;
        }
        self.cursor = event.cursor;
        self.current = Some(event.clone());
        true
    }

    pub(crate) fn cursor(&self) -> u64 {
        self.cursor
    }

    pub(crate) fn dismiss(&mut self, cursor: u64) {
        if self.cursor == cursor {
            self.current = None;
        }
    }
}

fn model_name<'a>(options: Option<&'a Setting>, value: &'a str) -> &'a str {
    options
        .and_then(|option| option.options.iter().find(|o| o.value == value))
        .map(|choice| choice.name.trim())
        .filter(|name| !name.is_empty())
        .unwrap_or(value)
}

impl ChatPane {
    pub(crate) fn model_fallback(
        &mut self,
        source: Entity<TranscriptPane>,
        event: &ModelFallback,
        cx: &mut Context<Self>,
    ) {
        if source == self.transcript
            && self.connection_id() == event.connection_id
            && self.session_id == event.session_id
            && self.api.client.verified_server_id() == Some(&event.server_id)
            && !self.api.client.is_runner()
            && self.fallback.apply(event)
        {
            cx.notify();
        }
    }
    pub(super) fn fallback_notice(&self, cx: &Context<Self>) -> Option<Div> {
        let fallback = self.fallback.current.as_ref()?;
        let option = self.configuration.model();
        let from = model_name(option, &fallback.original);
        let to = model_name(option, &fallback.replacement);
        let cursor = fallback.cursor;
        let message =
            format!("{from} declined this request. Using {to} for the rest of this chat.");
        Some(
            super::notice_with_icon(message, IconName::GitBranch, cx).child(
                tool("dismiss-fallback", IconName::X, "Dismiss model warning", cx).on_click(
                    cx.listener(move |pane, _, _, cx| {
                        pane.fallback.dismiss(cursor);
                        cx.notify();
                    }),
                ),
            ),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn display_names_follow_the_current_model_catalog() {
        let models: Setting = serde_json::from_value(json!({
            "id": "model",
            "name": "Model",
            "currentValue": "to",
            "options": [
                {"name": "Earlier", "value": "from"},
                {"name": "Replacement", "value": "to"},
                {"name": "  ", "value": "blank"}
            ]
        }))
        .unwrap();
        assert_eq!(model_name(Some(&models), "from"), "Earlier");
        assert_eq!(model_name(Some(&models), "to"), "Replacement");
        assert_eq!(model_name(Some(&models), "blank"), "blank");
        assert_eq!(model_name(Some(&models), "new"), "new");
        assert_eq!(model_name(None, "new"), "new");
    }

    #[test]
    fn dismissing_or_completing_a_model_change_affects_only_the_seen_event() {
        let connection_id = desktop_core::Client::new("http://localhost", None)
            .unwrap()
            .connection_id();
        let event = |cursor| ModelFallback {
            connection_id,
            session_id: "s".into(),
            server_id: "m".into(),
            cursor,
            original: "from".into(),
            replacement: "to".into(),
        };
        let mut notice = FallbackNotice::default();
        assert!(notice.apply(&event(1)));
        notice.dismiss(1);
        assert!(!notice.apply(&event(1)));
        assert!(notice.current.is_none());
        assert!(notice.apply(&event(3)));
        notice.dismiss(1);
        assert!(!notice.apply(&event(2)));
        assert_eq!(notice.current, Some(event(3)));
        notice.dismiss(3);
        assert!(notice.current.is_none());
    }
}
