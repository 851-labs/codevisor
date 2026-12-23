mod files;
mod preferences;
mod sync;
mod view;
use preferences::{Binding, Preferences};

use crate::{
    InspectorEvent,
    git::{Refs, Scope, Snapshot},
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
    target: String,
    profile: Option<crate::InspectorProfile>,
    binding: Option<Binding>,
    preferences: Preferences,
    sync_error: Option<String>,
    refs: Arc<Refs>,
    project_base: Option<String>,
    snapshot: Option<Arc<Snapshot>>,
    selected: Option<usize>,
    state: Option<Entity<DiffState>>,
    message: Option<String>,
    work: Option<Task<()>>,
    mode: DiffMode,
    wrap: bool,
    focus: FocusHandle,
    prepared: Arc<Prepared>,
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
        let scope = if path == cwd {
            Scope::Branch
        } else {
            Scope::Uncommitted
        };
        let branch = cx.new(|cx| InputState::new(window, cx).placeholder("Search branches"));
        cx.subscribe(&branch, |this, input, event: &InputEvent, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) {
                let query = input.read(cx).value();
                if let Some(name) = this.refs.matches(&query).first() {
                    this.change_base(name.to_string(), cx);
                }
            }
            cx.notify();
        })
        .detach();
        let mut review = Self {
            client,
            cwd,
            target: path,
            preferences: Preferences::new(scope),
            profile,
            binding: None,
            sync_error: None,
            project_base: None,
            refs: Arc::default(),
            snapshot: None,
            selected: None,
            state: None,
            message: None,
            work: None,
            mode: DiffMode::Unified,
            wrap: false,
            focus: cx.focus_handle(),
            prepared: Arc::default(),
            branch,
            picking: false,
        };
        review.load_refs(cx);
        review.load(cx);
        cx.spawn_in(window, async move |weak, cx| {
            loop {
                cx.background_executor().timer(Duration::from_secs(2)).await;
                let alive = cx.update(|window, cx| {
                    weak.update(cx, |this, cx| {
                        if window.is_window_active()
                            && this.focus.is_rendered(window)
                            && this.active()
                            && this.work.is_none()
                            && this.snapshot.is_some()
                        {
                            this.load(cx);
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
        if !self.active() {
            return;
        }
        let url = paths::fs("git/refs", &self.cwd);
        let client = self.client.clone();
        run(
            cx,
            async move { client.get(&url).await },
            |this, result, _| {
                if let Ok(refs) = result {
                    this.refs = Arc::new(refs);
                }
            },
        )
        .detach();
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        if !self.active() {
            return;
        }
        let client = self.client.clone();
        let query = self.preferences.mode.query(
            &self.cwd,
            self.requested_base(),
            self.snapshot.as_ref().map(|s| s.revision.as_str()),
        );
        self.work = Some(run(
            cx,
            async move { client.get::<Snapshot>(&query).await },
            |this, result, cx| {
                this.work = None;
                match result {
                    Err(err) => this.message = Some(err.to_string()),
                    Ok(data) if data.unchanged => {
                        if this.state.is_some() {
                            this.message = None;
                        }
                    }
                    Ok(data) => {
                        let index = data.index(&this.cwd, &this.target);
                        let all = this.target == this.cwd;
                        this.snapshot = Some(Arc::new(data));
                        this.prepare(index, all, cx);
                    }
                }
            },
        ));
        if self.snapshot.is_none() {
            cx.notify();
        }
    }

    fn select(&mut self, index: Option<usize>, cx: &mut Context<Self>) {
        self.target = match (self.snapshot.as_ref(), index) {
            (Some(data), Some(ix)) => paths::absolute(&data.repository_root, &data.files[ix].path),
            _ => self.cwd.clone(),
        };
        self.prepare(index, index.is_none(), cx);
    }

    fn prepare(&mut self, index: Option<usize>, all: bool, cx: &mut Context<Self>) {
        let Some(data) = self.snapshot.clone() else {
            return;
        };
        self.selected = if all { None } else { index };
        self.message = None;
        if data.files.is_empty() || (!all && index.is_none()) {
            self.work = None;
            self.state = None;
            self.prepared = Arc::default();
            self.message = Some(
                if data.truncated {
                    "This file is outside the returned change list."
                } else if data.files.is_empty() {
                    self.preferences.mode.empty()
                } else {
                    "This file is unchanged. Choose another changed file above."
                }
                .into(),
            );
            cx.notify();
            return;
        }
        let previous = self.prepared.clone();
        let selected = self.selected;
        self.work = Some(run(
            cx,
            async move {
                tokio::task::spawn_blocking(move || Prepared::build(&data, selected, &previous))
                    .await?
            },
            |this, result, cx| {
                this.work = None;
                match result {
                    Ok(prepared) => this.install(prepared, cx),
                    Err(err) => {
                        this.message = Some(err.to_string());
                        this.state = None;
                    }
                }
            },
        ));
        cx.notify();
    }

    fn install(&mut self, prepared: Prepared, cx: &mut Context<Self>) {
        let files = prepared.files.iter().map(|file| file.diff.clone());
        let (collapse, expand) =
            self.preferences
                .viewed
                .reconcile(&self.preferences.viewed, &self.prepared, &prepared);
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
        self.prepared = Arc::new(prepared);
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.snapshot = None;
        self.selected = None;
        self.state = None;
        self.prepared = Arc::default();
        self.message = None;
        self.picking = false;
        self.load(cx);
    }

    fn toggle_viewed(&mut self, path: SharedString, cx: &mut Context<Self>) {
        let Some(file) = self.prepared.find(&path) else {
            return;
        };
        let Some(snapshot) = &self.snapshot else {
            return;
        };
        if !self.active() || !file.can_mark() {
            return;
        }
        let mark = self.preferences.viewed.toggle(file, snapshot);
        self.persist(cx);
        if let Some(state) = &self.state {
            state.update(cx, |s, cx| s.set_file_collapsed(&path, mark, cx));
        }
        cx.notify();
    }
}
