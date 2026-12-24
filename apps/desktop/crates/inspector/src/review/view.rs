use super::*;
impl Review {
    fn scope_picker(&self, cx: &App, weak: WeakEntity<Self>) -> impl IntoElement + use<> {
        let focus = self.focus.clone();
        let current = self.changes.preferences.mode;
        let runner = self.client.is_runner();
        Button::new("scope")
            .small()
            .ghost()
            .label(current.title())
            .dropdown_caret(true)
            .text_color(cx.theme().foreground)
            .dropdown_menu(move |mut menu, _, _| {
                for scope in Scope::ALL {
                    if runner && scope == Scope::LastTurn {
                        continue;
                    }
                    let weak = weak.clone();
                    menu = menu.item(
                        PopupMenuItem::new(scope.title())
                            .checked(scope == current)
                            .on_click(move |_, _, cx| {
                                let _ = weak.update(cx, |this, cx| this.change_scope(scope, cx));
                            }),
                    );
                }
                menu.action_context(focus.clone())
            })
    }

    fn base_picker(&self, cx: &Context<Self>) -> Stateful<Div> {
        button(
            "base",
            self.base_name().unwrap_or("Base branch").to_owned(),
            self.picking,
            cx,
        )
        .max_w(px(170.))
        .truncate()
        .on_click(cx.listener(|this, _, win, cx| {
            if this.picking {
                this.picking = false;
                this.focus.focus(win, cx);
                cx.notify();
            } else {
                this.choose_branch(win, cx);
            }
        }))
    }

    fn choose_branch(&mut self, win: &mut Window, cx: &mut Context<Self>) {
        self.picking = true;
        self.load_refs(cx);
        self.branch.update(cx, |state, cx| {
            state.set_value("", win, cx);
            state.focus(win, cx);
        });
        cx.notify();
    }

    fn choose_branch_button(&self, cx: &Context<Self>) -> Stateful<Div> {
        button("choose-branch", "Choose Branch", true, cx)
            .on_click(cx.listener(|this, _, win, cx| this.choose_branch(win, cx)))
    }

    fn failure_hint(&self, error: &failure::Failure, cx: &Context<Self>) -> Div {
        use failure::Kind;
        match error.kind {
            Kind::NotGitRepository => hint(
                "Not a Git Repository",
                "Choose a workspace in a Git repository to review changes.",
                I::GitCompare,
                cx,
            ),
            Kind::NoTurnSnapshot => {
                let show = button("show-uncommitted", "Show Uncommitted Changes", true, cx)
                    .on_click(
                        cx.listener(|this, _, _, cx| this.change_scope(Scope::Uncommitted, cx)),
                    );
                hint(
                    "No Agent Turns Yet",
                    "Codevisor records the folder when a chat turn starts. Send a prompt, then check back.",
                    I::GitCompare,
                    cx,
                ).child(show)
            }
            Kind::UnknownBase => hint("Branch Not Found", error.message.clone(), I::GitCompare, cx)
                .child(self.choose_branch_button(cx)),
            Kind::Other => {
                let retry = button("retry-load", "Try Again", true, cx)
                    .on_click(cx.listener(|this, _, _, cx| this.load(Load::Refresh, cx)));
                hint(
                    "Couldn’t Load Changes",
                    error.message.clone(),
                    I::GitCompare,
                    cx,
                )
                .child(retry)
            }
        }
    }

    fn placeholder(&self, cx: &Context<Self>) -> Option<Div> {
        let page = match &self.changes.display {
            Display::Loading => return None,
            Display::Failed(error) => return Some(self.failure_hint(error, cx)),
            Display::Ready(page) => page,
        };
        if !page.prepared.files.is_empty() {
            return None;
        }
        if page.data.truncated || !page.data.files.is_empty() {
            let text = if page.data.truncated {
                "This file is outside the returned change list."
            } else {
                "This file isn’t in the comparison. Choose another changed file above."
            };
            return Some(hint("Changes", text, I::GitCompare, cx));
        }
        let scope = self.changes.preferences.mode;
        let summary = match scope {
            Scope::Branch => {
                let base = self.base_name().unwrap_or("the base branch");
                format!("All changes since this branch left {base}, including uncommitted work.")
            }
            Scope::Uncommitted => "Changes not yet committed, staged or not.".into(),
            Scope::Staged => "Changes staged for the next commit.".into(),
            Scope::Unstaged => "Changes not yet staged.".into(),
            Scope::LastTurn => "Changes made since the latest agent turn started.".into(),
        };
        Some(
            hint(scope.empty(), summary, I::GitCompare, cx).when(scope == Scope::Branch, |view| {
                view.child(self.choose_branch_button(cx))
            }),
        )
    }

    fn choices(&self, cx: &Context<Self>) -> Div {
        let names = self.branch_names(cx);
        let current = self
            .refs
            .as_ref()
            .and_then(|refs| refs.current_branch.as_deref());
        column()
            .px(px(8.))
            .gap(px(2.))
            .child(Input::new(&self.branch).small())
            .when(names.is_empty(), |list| {
                if self.refs_work.is_some() {
                    list.child(muted("Loading branches…", cx))
                } else if self.refs.is_none() {
                    list.child(
                        row()
                            .gap(px(6.))
                            .child(muted("Couldn’t load branches", cx))
                            .child(
                                button("retry-branches", "Try Again", true, cx)
                                    .on_click(cx.listener(|this, _, _, cx| this.load_refs(cx))),
                            ),
                    )
                } else {
                    list.child(muted("No matching branches", cx))
                }
            })
            .children(names.into_iter().enumerate().map(|(i, name)| {
                let title = if current == Some(name) {
                    format!("{name} (current)")
                } else {
                    name.to_owned()
                };
                let name = name.to_owned();
                button(("ref", i), title, i == 0, cx)
                    .justify_start()
                    .truncate()
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.change_base(name.clone(), cx);
                        this.focus.focus(window, cx);
                    }))
            }))
    }

    fn file_picker(&self, cx: &Context<Self>) -> Div {
        let Some(page) = self.changes.page() else {
            return div();
        };
        let data = page.data.clone();
        let weak = cx.weak_entity();
        let count = data.files.len();
        let mut bar = row()
            .px(px(8.))
            .gap(px(5.))
            .w_full()
            .min_w_0()
            .h(px(30.))
            .flex_shrink_0();
        if data.truncated {
            bar = bar.child(muted("Partial list", cx));
        }
        if count == 0 {
            return bar.child(label(
                page.target
                    .as_deref()
                    .map(|path| paths::relative(&self.cwd, path))
                    .unwrap_or_else(|| "All files".into()),
            ));
        }
        let selected = page.target.clone();
        let focus = self.focus.clone();
        let picker = Button::new("changes")
            .small()
            .ghost()
            .label(format!("{count} changed"))
            .dropdown_caret(true)
            .dropdown_menu(move |mut menu, _, _| {
                let all = weak.clone();
                menu = menu
                    .item(
                        PopupMenuItem::new("All files")
                            .checked(selected.is_none())
                            .on_click(move |_, _, cx| {
                                let _ =
                                    all.update(cx, |this, cx| this.load(Load::Select(None), cx));
                            }),
                    )
                    .separator();
                for file in &data.files {
                    let weak = weak.clone();
                    let path = snapshot::absolute(&data, file);
                    menu = menu.item(
                        PopupMenuItem::new(file.path.clone())
                            .checked(selected.as_ref() == Some(&path))
                            .on_click(move |_, _, cx| {
                                let _ = weak.update(cx, |this, cx| {
                                    this.load(Load::Select(Some(path.clone())), cx)
                                });
                            }),
                    );
                }
                menu.action_context(focus.clone())
                    .scrollable(true)
                    .max_h(px(380.))
                    .max_w(px(500.))
            });
        let title = if let Some(target) = &page.target {
            paths::relative(&self.cwd, target)
        } else {
            let n = page
                .prepared
                .files
                .iter()
                .filter(|file| self.changes.preferences.viewed.has(file))
                .count();
            format!("{n} viewed")
        };
        bar = bar.child(picker).child(label(title));
        if let Some(file) = page.selected() {
            bar = bar.child(muted(file.status.clone(), cx));
        }
        if let Some(target) = page.open_path().map(str::to_owned) {
            bar = bar.child(
                tool("open-file", I::FilePen, "Open file", cx).on_click(cx.listener(
                    move |this, _, _, cx| {
                        if this.active()
                            && this.changes.page().and_then(snapshot::Page::open_path)
                                == Some(target.as_str())
                        {
                            cx.emit(InspectorEvent::OpenFile(target.clone()));
                        }
                    },
                )),
            );
        }
        bar
    }

    fn controls(&self, cx: &Context<Self>) -> Div {
        let split = self.mode == DiffMode::Split;
        row()
            .w_full()
            .gap(px(3.))
            .flex_wrap()
            .p(px(6.))
            .flex_shrink_0()
            .child(self.scope_picker(cx, cx.weak_entity()))
            .when(self.changes.preferences.mode == Scope::Branch, |bar| {
                bar.child(self.base_picker(cx))
            })
            .child(div().flex_1())
            .when(matches!(self.changes.display, Display::Loading), |bar| {
                bar.child(muted("Loading…", cx))
            })
            .child(
                button("layout", if split { "Split" } else { "Unified" }, true, cx).on_click(
                    cx.listener(move |this, _, _, cx| {
                        this.mode = if split {
                            DiffMode::Unified
                        } else {
                            DiffMode::Split
                        };
                        if let Some(state) = &this.state {
                            state.update(cx, |s, cx| s.set_mode(this.mode, cx));
                        }
                        cx.notify();
                    }),
                ),
            )
            .child(
                tool("wrap", I::TextWrap, "Wrap lines", cx)
                    .when(self.wrap, |s| s.bg(cx.theme().accent))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.wrap = !this.wrap;
                        cx.notify();
                    })),
            )
            .children(
                [
                    ("prev", I::ChevronUp, "Previous change"),
                    ("next", I::ChevronDown, "Next change"),
                ]
                .into_iter()
                .map(|(id, glyph, title)| {
                    tool(id, glyph, title, cx).on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(state) = &this.state {
                            state.update(cx, |s, cx| {
                                if id == "prev" {
                                    s.previous_change(cx)
                                } else {
                                    s.next_change(cx)
                                }
                            });
                        }
                    }))
                }),
            )
            .child(
                tool("reload", I::RefreshCw, "Refresh changes", cx)
                    .on_click(cx.listener(|this, _, _, cx| this.load(Load::Refresh, cx))),
            )
    }
}

impl Render for Review {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let weak = cx.weak_entity();
        let notices = self.changes.page().map(|page| page.prepared.clone());
        column()
            .track_focus(&self.focus)
            .size_full()
            .min_h_0()
            .text_size(px(12.))
            .overflow_hidden()
            .child(self.controls(cx))
            .when(self.picking, |v| {
                v.child(self.choices(cx).capture_action(cx.listener(
                    |this, _: &gpui_component::input::Escape, window, cx| {
                        if !this.branch.read(cx).is_composing() {
                            this.picking = false;
                            this.focus.focus(window, cx);
                            cx.stop_propagation();
                            cx.notify();
                        }
                    },
                )))
            })
            .child(
                self.file_picker(cx)
                    .border_b_1()
                    .border_color(cx.theme().border),
            )
            .when_some(self.sync_error.clone(), |view, error| {
                view.child(
                    row().gap(px(8.)).px(px(8.)).child(label(error)).child(
                        button("retry-sync", "Retry", true, cx)
                            .on_click(cx.listener(|this, _, _, cx| this.persist(cx))),
                    ),
                )
            })
            .children(self.placeholder(cx))
            .when_some(self.state.as_ref(), |view, state| {
                view.child(
                    div().min_h_0().flex_1().w_full().child(
                        Diff::new(state)
                            .sticky_header(true)
                            .notice(move |file, _, cx| {
                                notices
                                    .as_ref()?
                                    .find(file.path())?
                                    .notice
                                    .map(|text| muted(text, cx))
                            })
                            .render_header_suffix(move |file, _, cx| {
                                viewed_button(weak.clone(), file.path().clone(), cx)
                            })
                            .syntax_highlight(true)
                            .soft_wrap(self.wrap)
                            .size_full(),
                    ),
                )
            })
    }
}

fn viewed_button(weak: WeakEntity<Review>, path: SharedString, cx: &App) -> AnyElement {
    let checked = weak
        .read_with(cx, |review, _| {
            let prepared = &review.changes.page()?.prepared;
            let file = prepared.find(&path)?;
            file.can_mark().then(|| {
                (
                    review.changes.preferences.viewed.has(file),
                    prepared.clone(),
                )
            })
        })
        .ok()
        .flatten();
    let Some((checked, prepared)) = checked else {
        return div().into_any_element();
    };
    let (glyph, title, color) = if checked {
        (I::CircleCheck, "Mark as Not Viewed", cx.theme().primary)
    } else {
        (I::Circle, "Mark as Viewed", cx.theme().muted_foreground)
    };
    tool(format!("view-{path}"), glyph, title, cx)
        .text_color(color)
        .on_click(move |_, _, cx| {
            cx.stop_propagation();
            let _ = weak.update(cx, |this, cx| this.toggle_viewed(&path, &prepared, cx));
        })
        .into_any_element()
}
