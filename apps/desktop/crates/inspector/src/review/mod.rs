mod failure;
mod files;
mod load;
mod preferences;
mod snapshot;
mod sync;
mod view;
use load::{Changes, Display, Load};
use preferences::{Binding, Preferences};

use crate::{
    InspectorEvent,
    git::{Refs, Scope},
    paths,
    widgets::*,
};
use desktop_core::Client;
use desktop_ui::{column, muted, row, run};
use files::{Prepared, Viewed};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    diff::{Diff, DiffMode, DiffState},
    input::{Input, InputEvent, InputState},
    menu::{DropdownMenu, PopupMenuItem},
};
use gpui_kit_assets::IconName as I;
use std::{sync::Arc, time::Duration};

pub struct Review {
    client: Client,
    cwd: String,
    changes: Changes,
    profile: Option<crate::InspectorProfile>,
    binding: Option<Binding>,
    preferences: Preferences,
    sync_error: Option<String>,
    refs: Option<Refs>,
    refs_work: Option<Task<()>>,
    project_base: Option<String>,
    state: Option<Entity<DiffState>>,
    work: Option<Task<()>>,
    mode: DiffMode,
    wrap: bool,
    focus: FocusHandle,
    branch: Entity<InputState>,
    picking: bool,
}

impl EventEmitter<InspectorEvent> for Review {}

impl Review {
    pub fn new(
        client: Client,
        cwd: String,
        path: String,
        profile: Option<crate::InspectorProfile>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let target = (path != cwd && !path.is_empty()).then_some(path);
        let scope = if target.is_none() {
            Scope::Branch
        } else {
            Scope::Uncommitted
        };
        let branch = cx.new(|cx| InputState::new(window, cx).placeholder("Search branches"));
        cx.subscribe(&branch, |this, _, event: &InputEvent, cx| {
            if this.picking
                && matches!(event, InputEvent::PressEnter { .. })
                && let Some(name) = this.branch_names(cx).first()
            {
                this.change_base(name.to_string(), cx);
            }
            cx.notify();
        })
        .detach();
        let mut review = Self {
            client,
            cwd,
            changes: Changes::new(target),
            preferences: Preferences::new(scope),
            profile,
            binding: None,
            sync_error: None,
            project_base: None,
            refs: None,
            refs_work: None,
            state: None,
            work: None,
            mode: DiffMode::Unified,
            wrap: false,
            focus: cx.focus_handle(),
            branch,
            picking: false,
        };
        review.load_refs(cx);
        review.load(Load::Refresh, cx);
        cx.spawn_in(window, async move |weak, cx| {
            loop {
                cx.background_executor().timer(Duration::from_secs(2)).await;
                let alive = cx.update(|window, cx| {
                    weak.update(cx, |this, cx| {
                        if window.is_window_active() && this.focus.is_rendered(window) {
                            this.load(Load::Poll, cx);
                        }
                    })
                    .is_ok()
                });
                if !matches!(alive, Ok(true)) {
                    break;
                }
            }
        })
        .detach();
        review
    }

    fn load_refs(&mut self, cx: &mut Context<Self>) {
        if !self.active() || self.refs_work.is_some() {
            return;
        }
        let url = paths::fs("git/refs", &self.cwd);
        let client = self.client.clone();
        self.refs_work = Some(run(
            cx,
            async move { client.get(&url).await },
            |this, result, _| {
                this.refs_work = None;
                if this.active() {
                    this.refs = result.ok();
                }
            },
        ));
        cx.notify();
    }

    fn branch_names(&self, cx: &App) -> Vec<&str> {
        self.refs
            .as_ref()
            .map(|refs| refs.matches(&self.branch.read(cx).value()))
            .unwrap_or_default()
    }

    fn base_name(&self) -> Option<&str> {
        self.requested_base()
            .or_else(|| self.changes.page()?.data.base.as_deref())
            .or_else(|| self.refs.as_ref()?.default_base.as_deref())
    }

    fn load(&mut self, load: Load, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        if matches!(load, Load::Poll)
            && (self.work.is_some() || (self.client.is_runner() && self.changes.page().is_none()))
        {
            return;
        }
        let Some(request) = self.changes.begin(load) else {
            return;
        };
        let ticket = request.ticket;
        self.work = Some(run(
            cx,
            request.run(
                self.client.clone(),
                self.preferences.mode,
                self.cwd.clone(),
                self.requested_base().map(str::to_owned),
            ),
            move |this, result, cx| {
                let previous = this
                    .changes
                    .page()
                    .map(|page| page.prepared.clone())
                    .unwrap_or_default();
                if !this.active() || !this.changes.finish(ticket, result) {
                    return;
                }
                this.work = None;
                this.install(&previous, cx);
            },
        ));
        if !matches!(self.changes.display, Display::Ready(_)) {
            cx.notify();
        }
    }

    fn install(&mut self, previous: &Arc<Prepared>, cx: &mut Context<Self>) {
        let Some(page) = self
            .changes
            .page()
            .filter(|page| !page.prepared.files.is_empty())
        else {
            self.state = None;
            return;
        };
        let prepared = &page.prepared;
        if Arc::ptr_eq(previous, prepared) {
            return;
        }
        let files = prepared.files.iter().map(|file| file.diff.clone());
        let (collapse, expand) =
            self.preferences
                .viewed
                .reconcile(&self.preferences.viewed, previous, prepared);
        if let Some(state) = &self.state {
            state.update(cx, |state, cx| {
                state.set_files(files, cx);
                state.set_files_collapsed(collapse, true, cx);
                state.set_files_collapsed(expand, false, cx);
            });
        } else {
            self.state = Some(cx.new(|cx| {
                let mut state = DiffState::new(files, cx)
                    .with_mode(self.mode)
                    .with_context_lines(Some(3));
                state.set_files_collapsed(collapse, true, cx);
                state
            }));
        }
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.changes.display = Display::Loading;
        self.state = None;
        self.picking = false;
        self.load(Load::Refresh, cx);
    }

    fn toggle_viewed(
        &mut self,
        path: &SharedString,
        visible: &Arc<Prepared>,
        cx: &mut Context<Self>,
    ) {
        let Some(page) = self
            .changes
            .page()
            .filter(|page| Arc::ptr_eq(visible, &page.prepared))
        else {
            return;
        };
        let Some(file) = page.prepared.find(path) else {
            return;
        };
        if !self.active() || !file.can_mark() {
            return;
        }
        let mark = self.preferences.viewed.toggle(file, &page.data);
        self.persist(cx);
        if let Some(state) = &self.state {
            state.update(cx, |s, cx| s.set_file_collapsed(path, mark, cx));
        }
        cx.notify();
    }
}
