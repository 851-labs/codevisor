use super::*;
impl Review {
    fn scope_picker(&self, cx: &App, weak: WeakEntity<Self>) -> impl IntoElement + use<> {
        let current = self.preferences.mode;
        Button::new("scope")
            .small()
            .ghost()
            .label(current.title())
            .dropdown_caret(true)
            .text_color(cx.theme().foreground)
            .dropdown_menu(move |mut menu, _, _| {
                for scope in Scope::ALL {
                    let weak = weak.clone();
                    menu = menu.item(
                        PopupMenuItem::new(scope.title())
                            .checked(scope == current)
                            .on_click(move |_, _, cx| {
                                let _ = weak.update(cx, |this, cx| this.change_scope(scope, cx));
                            }),
                    );
                }
                menu
            })
    }

    fn base_picker(&self, cx: &Context<Self>) -> Stateful<Div> {
        let current = self
            .requested_base()
            .map(str::to_owned)
            .or_else(|| self.snapshot.as_ref()?.base.clone())
            .or_else(|| self.refs.default_base.clone());
        button(
            "base",
            current.unwrap_or_else(|| "Base branch".into()),
            self.picking,
            cx,
        )
        .max_w(px(170.))
        .truncate()
        .on_click(cx.listener(|this, _, win, cx| {
            this.picking = !this.picking;
            if this.picking {
                this.load_refs(cx);
                this.branch.update(cx, |state, cx| {
                    state.set_value("", win, cx);
                    state.focus(win, cx);
                });
            }
            cx.notify();
        }))
    }

    fn choices(&self, cx: &Context<Self>) -> Div {
        let query = self.branch.read(cx).value();
        let names = self.refs.matches(&query);
        column()
            .px(px(8.))
            .gap(px(2.))
            .child(Input::new(&self.branch).small())
            .when(names.is_empty(), |s| {
                s.child(muted("No matching branches", cx))
            })
            .children(names.into_iter().enumerate().map(|(i, name)| {
                let name = name.to_owned();
                button(("ref", i), name.clone(), i == 0, cx)
                    .justify_start()
                    .truncate()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.change_base(name.clone(), cx);
                    }))
            }))
    }
    fn file_picker(&self, cx: &Context<Self>) -> Div {
        let Some(data) = self.snapshot.clone() else {
            return div();
        };
        let weak = cx.weak_entity();
        let selected = self.selected;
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
            return bar.child(label(paths::relative(&self.cwd, &self.target)));
        }
        let picker = Button::new("changes")
            .small()
            .ghost()
            .label(format!("{count} changed"))
            .dropdown_caret(true)
            .dropdown_menu(move |mut menu, _, _| {
                let all = weak.clone();
                menu = menu
                    .item(PopupMenuItem::new("All files").on_click(move |_, _, cx| {
                        let _ = all.update(cx, |this, cx| this.select(None, cx));
                    }))
                    .separator();
                for (ix, file) in data.files.iter().enumerate() {
                    let weak = weak.clone();
                    menu = menu.item(
                        PopupMenuItem::new(file.path.clone())
                            .checked(selected == Some(ix))
                            .on_click(move |_, _, cx| {
                                let _ = weak.update(cx, |this, cx| this.select(Some(ix), cx));
                            }),
                    );
                }
                menu.scrollable(true).max_h(px(380.)).max_w(px(500.))
            });
        let target = self.target.clone();
        let title = if self.target == self.cwd {
            let n = self
                .prepared
                .files
                .iter()
                .filter(|f| self.preferences.viewed.has(f))
                .count();
            format!("{n} viewed")
        } else {
            paths::relative(&self.cwd, &target)
        };
        bar = bar.child(picker).child(label(title));
        if let Some(ix) = selected
            && let Some(data) = &self.snapshot
        {
            let file = &data.files[ix];
            bar = bar.child(muted(file.status.clone(), cx));
            if file.status != "deleted" {
                bar = bar.child(tool("open-file", I::FilePen, "Open file", cx).on_click(
                    cx.listener(move |_, _, _, cx| {
                        cx.emit(InspectorEvent::OpenFile(target.clone()))
                    }),
                ));
            }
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
            .when(self.preferences.mode == Scope::Branch, |bar| {
                bar.child(self.base_picker(cx))
            })
            .child(div().flex_1())
            .when(self.work.is_some() && self.state.is_none(), |bar| {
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
                    .on_click(cx.listener(|this, _, _, cx| this.load(cx))),
            )
    }
}

impl Render for Review {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let weak = cx.weak_entity();
        let notices = self.prepared.clone();
        column()
            .track_focus(&self.focus)
            .size_full()
            .min_h_0()
            .text_size(px(12.))
            .overflow_hidden()
            .child(self.controls(cx))
            .when(self.picking, |v| v.child(self.choices(cx)))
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
            .when_some(self.message.clone(), |view, text| {
                view.child(hint("Changes", text, I::GitCompare, cx))
            })
            .when_some(self.state.as_ref(), |view, state| {
                view.child(
                    div().min_h_0().flex_1().w_full().child(
                        Diff::new(state)
                            .sticky_header(true)
                            .notice(move |file, _, cx| {
                                notices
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
            let file = review.prepared.find(&path)?;
            file.can_mark().then(|| review.preferences.viewed.has(file))
        })
        .ok()
        .flatten();
    let Some(checked) = checked else {
        return div().into_any_element();
    };
    let (glyph, title, color) = if checked {
        (I::CircleCheck, "Mark as Not Viewed", cx.theme().primary)
    } else {
        (I::Circle, "Mark as Viewed", cx.theme().muted_foreground)
    };
    tool(format!("view-{path}"), glyph, title, cx)
        .text_color(color)
        .role(Role::Button)
        .aria_label(title)
        .on_click(move |_, _, cx| {
            cx.stop_propagation();
            let _ = weak.update(cx, |this, cx| this.toggle_viewed(path.clone(), cx));
        })
        .into_any_element()
}
