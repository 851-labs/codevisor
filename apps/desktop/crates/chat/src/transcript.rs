use super::{ChatEvent, ChatPane, OpenDocument};
use desktop_transcript::{TranscriptEvent, TranscriptPane};
use gpui::{Context, Entity, Window};

impl gpui::EventEmitter<desktop_browser::PluginSettings> for ChatPane {}

impl ChatPane {
    pub fn is_setting_up(&self, cx: &gpui::App) -> bool {
        self.transcript.read(cx).is_setting_up()
    }

    pub(super) fn observe_transcript(
        transcript: &Entity<TranscriptPane>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        Self::wire_retry(transcript, window, cx);
        cx.subscribe(
            transcript,
            |_, _, request: &desktop_browser::PluginSettings, cx| cx.emit(request.clone()),
        )
        .detach();
        cx.subscribe(transcript, Self::session_progress).detach();
        cx.subscribe(transcript, Self::queue_update).detach();
        cx.subscribe(transcript, Self::session_summary).detach();
        cx.subscribe(
            transcript,
            |pane, _, action: &desktop_transcript::BotAction, cx| {
                pane.bot_action(action, cx);
            },
        )
        .detach();
        cx.subscribe(
            transcript,
            |this, _, event: &desktop_transcript::OpenHarnessAccounts, cx| {
                if !this.api.client.is_runner()
                    && this.can_compose(cx)
                    && event.session_id == this.session_id
                    && event.connection_id == this.connection_id()
                {
                    cx.emit(event.clone());
                }
            },
        )
        .detach();
        cx.subscribe(
            transcript,
            |_, _, agent: &desktop_transcript::OpenSubagent, cx| {
                cx.emit(agent.clone());
            },
        )
        .detach();
        cx.subscribe(
            transcript,
            |_, _, link: &desktop_transcript::OpenMarkdownLink, cx| {
                cx.emit(link.clone());
            },
        )
        .detach();
        cx.subscribe(transcript, |_, _, target: &OpenDocument, cx| {
            cx.emit(ChatEvent::OpenDocument(target.clone()));
        })
        .detach();
        cx.subscribe_in(
            transcript,
            window,
            |this, _, _: &desktop_transcript::DismissLivePreview, window, cx| {
                this.dismiss_live_preview(cx);
                this.sync_previews(window, cx);
            },
        )
        .detach();
        cx.subscribe(transcript, Self::model_fallback).detach();
        let mut idle = false;
        let mut setting_up = false;
        cx.observe_in(transcript, window, move |this, transcript, window, cx| {
            let setup = transcript.read(cx).is_setting_up();
            if setting_up != setup {
                setting_up = setup;
                cx.emit(ChatEvent::SetupChanged);
            }
            this.sync_thread(transcript.read(cx).has_open_bot_thread(), cx);
            this.confirm_messages(cx);
            if !this.api.client.is_runner() {
                this.sync_previews(window, cx);
                this.restore_plugin_tabs(window, cx);
                this.reconcile_plugin(window, cx);
            }
            this.sync_active_question(window, cx);
            let ready = transcript.read(cx).can_release();
            if ready != idle {
                idle = ready;
                if this.previews.hidden_since.is_some() {
                    cx.notify();
                }
            }
        })
        .detach();
        cx.subscribe_in(
            transcript,
            window,
            |this, _, event: &TranscriptEvent, window, cx| match event {
                TranscriptEvent::Quote(text) => this.insert(text.clone(), window, cx),
                TranscriptEvent::OpenFile(path) => cx.emit(ChatEvent::OpenFile(path.clone())),
                TranscriptEvent::RefreshSession => this.refresh(cx),
            },
        )
        .detach();
    }
}
