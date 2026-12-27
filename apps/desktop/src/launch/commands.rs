mod bindings;

use super::{Launcher, ModelSelection, Promotion, Target};
use desktop_chat::composer::{ComposerSkills, Selection, Suggestions};
use desktop_ui::run;
use gpui::{Context, Entity, Task, UniformListScrollHandle, Window};
use gpui_component::input::TextareaState;
use std::rc::Rc;

#[derive(Default)]
pub(super) struct Commands {
    opening: Choices,
    following: Choices,
    skills: ComposerSkills,
    loading: Option<Task<()>>,
}

#[derive(Default)]
pub(super) struct Choices {
    pub suggestions: Suggestions,
    pub scroll: UniformListScrollHandle,
    pub version: Rc<()>,
    dismissed: bool,
}

impl Launcher {
    fn command_editor(&self) -> &Entity<TextareaState> {
        self.following
            .as_ref()
            .filter(|_| self.following_active())
            .map_or(&self.editor, |next| &next.editor)
    }

    pub(super) fn choices(&self) -> &Choices {
        if self.following_active() {
            &self.commands.following
        } else {
            &self.commands.opening
        }
    }

    fn choices_mut(&mut self) -> &mut Choices {
        if self.following_active() {
            &mut self.commands.following
        } else {
            &mut self.commands.opening
        }
    }

    pub(super) fn reset_skills(&mut self, cx: &mut Context<Self>) {
        let dismissed = self.choices().dismissed && self.choices().suggestions.active();
        self.commands = Commands::default();
        self.sync_commands(cx);
        self.choices_mut().dismissed = dismissed;
        self.merge_commands(cx);
    }

    pub(super) fn loading_skills(&self) -> bool {
        self.commands.loading.is_some()
    }

    fn load_skills(&mut self, cx: &mut Context<Self>) {
        if !self.routed() || self.loading_skills() {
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
        self.commands.opening.suggestions.merge(
            catalog,
            self.selection.harness(),
            &self.commands.skills,
        );
        self.commands
            .following
            .suggestions
            .share_catalog(&self.commands.opening.suggestions);
        self.refresh_commands(cx);
    }

    pub(super) fn refresh_commands(&mut self, cx: &mut Context<Self>) {
        self.commands.opening.version = Rc::new(());
        self.commands.following.version = Rc::new(());
        self.commands.opening.suggestions.refresh(
            self.selection.config(),
            self.draft.previous_effort(),
            !self.draft.identity.created(),
        );
        let mut list = std::mem::take(&mut self.commands.following.suggestions);
        let config = self.next_selection().and_then(ModelSelection::config);
        let effort = self
            .draft
            .next
            .settings
            .as_ref()
            .and_then(|s| s.previous_effort())
            .or_else(|| self.draft.previous_effort());
        list.refresh(config, effort, config.is_some());
        self.commands.following.suggestions = list;
        cx.notify();
    }

    pub(super) fn sync_commands(&mut self, cx: &mut Context<Self>) {
        if self.runner_destination() {
            return;
        }
        let editor = self.command_editor().clone();
        let list = self.choices_mut();
        let active = list.suggestions.active();
        if !list.suggestions.track(editor.read(cx)) {
            return;
        }
        list.dismissed = false;
        list.scroll = UniformListScrollHandle::new();
        if !active && list.suggestions.active() {
            self.load_skills(cx);
        }
        self.refresh_commands(cx);
    }

    pub(super) fn dismiss_commands(&mut self, cx: &mut Context<Self>) {
        self.choices_mut().dismissed = true;
        cx.notify();
    }

    pub(super) fn loading_commands(&self) -> bool {
        !self.runner_destination()
            && self.choices().suggestions.active()
            && !self.choices().dismissed
            && (self.loading.is_some()
                || self.selection.pending()
                || self.next_selection().is_some_and(ModelSelection::pending)
                || self.resolving.is_some() && self.draft.target.pending()
                || self.choices().suggestions.is_empty() && self.loading_skills())
    }

    pub(super) fn show_commands(&self) -> bool {
        !self.runner_destination()
            && self.menu.is_none()
            && (!self.readonly() || self.writing_follow_up())
            && !self.choices().dismissed
            && (self.loading_commands() || !self.choices().suggestions.is_empty())
    }

    pub(super) fn accept_command(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        self.sync_commands(cx);
        if !self.show_commands() {
            return false;
        }
        if let Some(index) = self.choices().suggestions.selected() {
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
        let Some(choice) = self.command_editor().update(cx, |editor, cx| {
            self.choices().suggestions.choose(index, editor, window, cx)
        }) else {
            self.sync_commands(cx);
            return;
        };
        self.sync_commands(cx);
        if self.writing_follow_up() {
            match choice {
                Selection::Insert => {}
                Selection::Configure(pick) => self.configure_next(&pick, cx),
                Selection::Goal => self.toggle_next_goal(cx),
            }
            self.save_follow_up(cx);
            self.focus(window, cx);
            return;
        }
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
}
