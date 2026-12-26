use super::{Launcher, ModelSelection, Promotion, Target};
use desktop_chat::composer::{ComposerSkills, Selection, Suggestions};
use desktop_ui::run;
use gpui::{
    Context, Div, Focusable, KeyDownEvent, ScrollStrategy, Task, UniformListScrollHandle, Window,
    prelude::*,
};
use gpui_component::input::{Escape, IndentInline, MoveDown, MoveUp, OutdentInline};

#[derive(Default)]
pub(super) struct Commands {
    pub suggestions: Suggestions,
    pub scroll: UniformListScrollHandle,
    skills: ComposerSkills,
    loading: Option<Task<()>>,
    dismissed: bool,
}

impl Launcher {
    pub(super) fn reset_skills(&mut self, cx: &mut Context<Self>) {
        let dismissed = self.commands.dismissed && self.commands.suggestions.active();
        self.commands = Commands::default();
        self.sync_commands(cx);
        self.commands.dismissed = dismissed;
        self.merge_commands(cx);
    }

    fn load_skills(&mut self, cx: &mut Context<Self>) {
        if !self.routed() || self.commands.loading.is_some() {
            return;
        }
        let project = match &self.draft.target {
            Target::Pane(tab) => Some(tab.project.clone()),
            target => target.selection().map(|selection| selection.id.clone()),
        };
        let session = match (&self.draft.target, &self.promotion) {
            (Target::Pane(_), Promotion::Bound(_)) => self.pending_session().map(str::to_owned),
            _ => None,
        };
        let client = self.client.clone();
        self.commands.loading = Some(run(
            cx,
            async move { ComposerSkills::load(&client, project.as_deref(), session.as_deref()).await },
            |this, result, cx| {
                this.commands.loading = None;
                if let Ok(skills) = result {
                    this.commands.skills = skills;
                    this.merge_commands(cx);
                }
            },
        ));
    }

    pub(super) fn merge_commands(&mut self, cx: &mut Context<Self>) {
        let catalog = match &self.selection {
            ModelSelection::Ready {
                scoped: Some(scoped),
                ..
            } => scoped,
            _ => &self.catalog,
        };
        self.commands
            .suggestions
            .merge(catalog, self.selection.harness(), &self.commands.skills);
        self.refresh_commands(cx);
    }

    pub(super) fn refresh_commands(&mut self, cx: &mut Context<Self>) {
        self.commands.suggestions.refresh(
            self.selection.config(),
            self.draft.previous_effort(),
            !self.draft.identity.created(),
        );
        cx.notify();
    }

    pub(super) fn sync_commands(&mut self, cx: &mut Context<Self>) {
        if self.runner_destination() {
            return;
        }
        let active = self.commands.suggestions.active();
        if !self.commands.suggestions.track(self.editor.read(cx)) {
            return;
        }
        self.commands.dismissed = false;
        self.commands.scroll = UniformListScrollHandle::new();
        if !active && self.commands.suggestions.active() {
            self.load_skills(cx);
        }
        self.refresh_commands(cx);
    }

    pub(super) fn dismiss_commands(&mut self, cx: &mut Context<Self>) {
        self.commands.dismissed = true;
        cx.notify();
    }

    pub(super) fn loading_commands(&self) -> bool {
        !self.runner_destination()
            && self.commands.suggestions.active()
            && !self.commands.dismissed
            && (self.loading.is_some()
                || self.selection.pending()
                || self.resolving.is_some() && self.draft.target.pending()
                || self.commands.suggestions.is_empty() && self.commands.loading.is_some())
    }

    pub(super) fn show_commands(&self) -> bool {
        !self.runner_destination()
            && self.menu.is_none()
            && !self.readonly()
            && !self.commands.dismissed
            && (self.loading_commands() || !self.commands.suggestions.is_empty())
    }

    pub(super) fn accept_command(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        self.sync_commands(cx);
        if !self.show_commands() {
            return false;
        }
        if let Some(index) = self.commands.suggestions.selected() {
            self.choose_command(index, window, cx);
        }
        true
    }

    pub(super) fn choose_command(
        &mut self,
        index: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.show_commands() || self.loading_commands() {
            return;
        }
        let Some(choice) = self.editor.update(cx, |editor, cx| {
            self.commands.suggestions.choose(index, editor, window, cx)
        }) else {
            self.sync_commands(cx);
            return;
        };
        self.sync_commands(cx);
        match choice {
            Selection::Insert => {}
            Selection::Configure(pick) => self.configure(&pick, cx),
            Selection::Goal => self.toggle_goal(cx),
        }
        self.save_draft(cx);
        self.focus(window, cx);
    }

    pub(super) fn toggle_goal(&mut self, cx: &mut Context<Self>) {
        if self.readonly() {
            return;
        }
        if !self.draft.goal {
            if self.runner_destination()
                || !self.selection.config().is_some_and(|c| c.supports_goals())
            {
                return;
            }
            if let Some((true, exit)) = self.plan() {
                self.configure(&exit, cx);
            }
        }
        self.draft.goal = !self.draft.goal;
        self.selection.remember_prepared(&mut self.draft);
        self.save_draft(cx);
        cx.notify();
    }

    fn navigate(&mut self, up: bool, cx: &mut Context<Self>) {
        if !self.show_commands() || self.editor.read(cx).is_composing() {
            return;
        }
        self.commands.suggestions.navigate(up);
        if let Some(index) = self.commands.suggestions.selected() {
            self.commands
                .scroll
                .scroll_to_item(index, ScrollStrategy::Nearest);
        }
        cx.stop_propagation();
        cx.notify();
    }

    pub(super) fn bindings(&self, card: Div, cx: &Context<Self>) -> Div {
        if self.menu.is_some() || self.sending.is_some() || self.attachments.preview.is_some() {
            return card;
        }
        card.capture_action(cx.listener(|this, _: &MoveUp, _, cx| this.navigate(true, cx)))
            .capture_action(cx.listener(|this, _: &MoveDown, _, cx| this.navigate(false, cx)))
            .capture_action(cx.listener(|this, _: &Escape, _, cx| {
                if this.editor.read(cx).is_composing() {
                    return;
                }
                if this.show_commands() {
                    this.dismiss_commands(cx);
                } else if this.draft.goal {
                    this.toggle_goal(cx);
                } else {
                    return;
                }
                cx.stop_propagation();
            }))
            .capture_action(cx.listener(|this, _: &IndentInline, window, cx| {
                if this.editor.read(cx).is_composing() {
                    return;
                }
                if !this.accept_command(window, cx) {
                    window.focus_next(cx);
                }
                cx.stop_propagation();
            }))
            .capture_action(cx.listener(|this, _: &OutdentInline, window, cx| {
                if this.editor.read(cx).is_composing() {
                    return;
                }
                if !this.show_commands() {
                    window.focus_prev(cx);
                }
                cx.stop_propagation();
            }))
            .capture_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| {
                if event.keystroke.key == "enter"
                    && event.keystroke.modifiers.alt
                    && this.editor.focus_handle(cx).is_focused(window)
                    && !this.editor.read(cx).is_composing()
                {
                    this.insert("\n".into(), window, cx);
                    cx.stop_propagation();
                    window.prevent_default();
                }
            }))
    }
}
