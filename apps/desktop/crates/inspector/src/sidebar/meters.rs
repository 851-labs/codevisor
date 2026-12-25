use super::{Inspector, data::*};
use crate::widgets::{bytes, label};
use desktop_ui::{column, muted, row};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;

mod usage;

fn tokens(n: f64) -> String {
    let (value, suffix) = if n >= 1_000_000. {
        (n / 1_000_000., "M")
    } else if n >= 1_000. {
        (n / 1_000., "k")
    } else {
        (n, "")
    };
    format!("{}{suffix}", format!("{value:.1}").trim_end_matches(".0"))
}

fn pair(key: impl Into<SharedString>, value: impl Into<SharedString>, cx: &App) -> Div {
    row()
        .gap(px(8.))
        .w_full()
        .child(label(key))
        .child(muted(value, cx).max_w(relative(0.68)).truncate())
}

fn tint(used: f64, cx: &App) -> Hsla {
    if used >= 90. {
        cx.theme().danger
    } else if used >= 75. {
        cx.theme().warning
    } else {
        cx.theme().link
    }
}

fn meter(parts: impl IntoIterator<Item = (f64, Hsla)>, cx: &App) -> Div {
    row()
        .w_full()
        .h(px(8.))
        .rounded_full()
        .overflow_hidden()
        .bg(cx.theme().foreground.opacity(0.075))
        .children(
            parts
                .into_iter()
                .filter(|(value, _)| *value > 0.)
                .map(|(value, color)| {
                    div()
                        .w(relative(value.min(1.) as f32))
                        .h_full()
                        .pr(px(1.))
                        .flex_shrink_0()
                        .child(div().size_full().bg(color))
                }),
        )
}

fn rank(category: &Category) -> u8 {
    match category.name.as_str() {
        _ if category.is_deferred => 3,
        "Autocompact buffer" => 1,
        "Free space" => 2,
        _ => 0,
    }
}

fn categories(input: &[Category]) -> Vec<&Category> {
    let mut categories = input.iter().collect::<Vec<_>>();
    categories.sort_by(|a, b| {
        rank(a).cmp(&rank(b)).then_with(|| {
            if a.is_deferred {
                std::cmp::Ordering::Equal
            } else {
                b.tokens.total_cmp(&a.tokens)
            }
        })
    });
    categories
}

fn category_color(category: &Category, cx: &App) -> Hsla {
    let t = cx.theme();
    match category.name.as_str() {
        _ if category.is_deferred => t.muted_foreground.opacity(0.35),
        "Free space" => t.muted_foreground.opacity(0.15),
        "Autocompact buffer" => t.muted_foreground.opacity(0.35),
        "Messages" | "Input" => t.blue,
        "Cached input" | "Custom agents" => gpui_component::teal_500(),
        "Output" | "MCP tools" => t.green,
        "Reasoning" => gpui_component::indigo_500(),
        "System tools" => gpui_component::orange_500(),
        "System prompt" => t.yellow,
        "Memory files" => gpui_component::purple_500(),
        "Skills" | "MCP server instructions" | "Slash commands" => t.muted_foreground,
        _ => match category.color.as_deref() {
            Some("claude") => gpui_component::orange_500(),
            Some("warning") => t.yellow,
            Some("success") => t.green,
            Some("permission" | "suggestion") => t.blue,
            _ => t.muted_foreground,
        },
    }
}

fn usage_meter(reading: &usage::Reading, cx: &App) -> Div {
    div()
        .relative()
        .w_full()
        .py(px(2.))
        .child(meter([(reading.used / 100., tint(reading.used, cx))], cx))
        .when_some(reading.pace.as_ref(), |bar, pace| {
            let color = if pace.reserve >= 0. {
                cx.theme().green
            } else {
                cx.theme().red
            };
            bar.child(
                div()
                    .absolute()
                    .top_0()
                    .left(relative((pace.expected / 100.) as f32))
                    .ml(px(-2.))
                    .px(px(1.))
                    .bg(cx.theme().sidebar)
                    .child(div().w(px(2.)).h(px(12.)).rounded_full().bg(color)),
            )
        })
}

impl Inspector {
    pub(super) fn harness(&self, cx: &Context<Self>) -> Vec<Div> {
        let mut cards = Vec::new();
        if let Some(limits) = &self.data.limits {
            let mut rows = Vec::new();
            if let Some(account) = limits
                .account_email
                .as_ref()
                .or(limits.account_label.as_ref())
            {
                rows.push(pair("Account", account.clone(), cx).into_any_element());
            }
            if let Some(plan) = &limits.plan {
                rows.push(pair("Plan", plan.clone(), cx).into_any_element());
            }
            let now = chrono::Utc::now();
            for (index, window) in limits.windows.iter().enumerate() {
                let reading = window.reading(now);
                let used = format!("{:.0}%", reading.used);
                let mut description = format!("{}, {used} used", window.label);
                if let Some(caption) = &reading.caption {
                    description.push_str(", ");
                    description.push_str(&caption.replace('\u{a0}', " "));
                }
                rows.push(
                    column()
                        .id(("usage-window", index))
                        .role(Role::Label)
                        .aria_label(description)
                        .gap(px(5.))
                        .child(pair(window.label.clone(), used, cx))
                        .child(usage_meter(&reading, cx))
                        .when_some(reading.caption, |s, caption| {
                            s.child(muted(caption, cx).text_size(px(11.)).w_full())
                        })
                        .into_any_element(),
                );
            }
            if let Some(credit) = &limits.credits
                && (credit.has_credits || credit.unlimited)
            {
                rows.push(pair("Credits", credit.display(), cx).into_any_element());
            }
            if limits.state == "unavailable"
                && let Some(msg) = &limits.detail
            {
                rows.push(muted(msg.clone(), cx).into_any_element());
            }
            if !rows.is_empty() {
                cards.push(self.card("Usage", rows, cx));
            }
        }
        let usage = self.data.usage(self.session_id.as_deref());
        let context = self.data.context.as_ref();
        let totals = context
            .map(|v| (v.total_tokens, v.max_tokens))
            .or_else(|| Some((usage?.used?, usage?.size?)));
        if let Some((used, max)) = totals
            && max > 0.
        {
            cards.push(self.context_card(used, max, cx));
        }
        if let Some(usage) = usage {
            let mut rows = Vec::new();
            for (name, n) in [
                ("Input", usage.input_tokens),
                ("Cached input", usage.cached_input_tokens),
                ("Output", usage.output_tokens),
                ("Reasoning", usage.reasoning_output_tokens),
                ("Total", usage.total_tokens),
            ] {
                if let Some(n) = n {
                    rows.push(pair(name, tokens(n), cx).into_any_element());
                }
            }
            if let Some(cost) = usage.cost_amount {
                rows.push(
                    pair(
                        "Cost",
                        format!("{cost:.4} {}", usage.cost_currency.as_deref().unwrap_or("")),
                        cx,
                    )
                    .into_any_element(),
                );
            }
            if !rows.is_empty() {
                cards.push(self.card("Tokens", rows, cx));
            }
        }
        if let Some(context) = context
            && !context.mcp_tools.is_empty()
        {
            let rows = context
                .mcp_tools
                .iter()
                .map(|tool| {
                    let state = if tool.is_loaded == Some(false) {
                        " · Deferred"
                    } else {
                        ""
                    };
                    column()
                        .child(pair(tool.name.clone(), tokens(tool.tokens), cx))
                        .child(muted(format!("{}{state}", tool.server_name), cx).text_size(px(11.)))
                        .into_any_element()
                })
                .collect();
            cards.push(self.card("MCP Tools", rows, cx));
        }
        cards
    }

    fn context_card(&self, used: f64, max: f64, cx: &Context<Self>) -> Div {
        let mut rows = Vec::new();
        let mut segments = Vec::new();
        if let Some(context) = &self.data.context {
            for category in categories(&context.categories) {
                let color = category_color(category, cx);
                if !category.is_deferred && category.name != "Free space" {
                    segments.push((category.tokens / max, color));
                }
                let count = tokens(category.tokens);
                let percent = if category.is_deferred {
                    "Deferred".to_owned()
                } else {
                    format!("{:.1}%", category.tokens / max * 100.)
                };
                rows.push(
                    row()
                        .id(("context-category", rows.len()))
                        .role(Role::Label)
                        .aria_label(format!("{}, {count} tokens, {percent}", category.name))
                        .gap(px(6.))
                        .child(div().size(px(10.)).flex_none().rounded(px(2.)).bg(color))
                        .child(
                            div()
                                .min_w_0()
                                .flex_1()
                                .line_clamp(2)
                                .when(category.is_deferred, |s| {
                                    s.text_color(cx.theme().muted_foreground)
                                })
                                .child(category.name.clone()),
                        )
                        .child(muted(count, cx).flex_none())
                        .child(
                            div()
                                .min_w(px(44.))
                                .flex_none()
                                .text_right()
                                .when(category.is_deferred, |s| {
                                    s.text_color(cx.theme().muted_foreground)
                                })
                                .child(percent),
                        )
                        .into_any_element(),
                );
            }
        }
        if segments.is_empty() {
            segments.push((used / max, cx.theme().link));
        }
        let pct = (used / max * 100.).round();
        let summary = column()
            .gap(px(9.))
            .child(pair(
                format!("{pct:.0}% used"),
                format!("{} / {}", tokens(used), tokens(max)),
                cx,
            ))
            .child(
                meter(segments, cx)
                    .id("context-used")
                    .role(Role::Label)
                    .aria_label(format!(
                        "Context used, {pct:.0}%, {} of {} tokens",
                        tokens(used),
                        tokens(max)
                    )),
            )
            .when_some(
                self.data.context.as_ref().and_then(|c| c.model.clone()),
                |s, name| s.child(muted(name, cx).text_size(px(11.))),
            );
        rows.insert(0, summary.into_any_element());
        self.card("Context", rows, cx)
    }

    pub(super) fn stats(&self, cx: &Context<Self>) -> Vec<Div> {
        let mut cards = Vec::new();
        if let Some(desktop) = self.desktop_card(cx) {
            cards.push(desktop);
        }
        let Some(stats) = &self.data.stats else {
            return cards;
        };
        let mut rows = vec![processor("CPU", &stats.cpu, cx)];
        if let Some(gpu) = &stats.gpu {
            rows.push(processor("GPU", gpu, cx));
        }
        rows.push(storage("Memory", &stats.memory, cx));
        if let Some(disk) = &stats.disk {
            rows.push(storage("Disk", disk, cx));
        }
        if let Some(ms) = self.data.latency {
            let digits = usize::from(ms < 10.);
            rows.push(pair("Latency", format!("{ms:.digits$} ms"), cx).into_any_element());
        }
        rows.push(pair("Uptime", uptime(stats.uptime_seconds as u64), cx).into_any_element());
        cards.push(self.card("Stats", rows, cx));
        cards
    }
}

fn uptime(seconds: u64) -> String {
    let hours = seconds / 3600;
    if hours >= 24 {
        format!("{}d {}h", hours / 24, hours % 24)
    } else {
        format!("{hours}h {}m", seconds % 3600 / 60)
    }
}

fn processor(title: &'static str, cpu: &Processor, cx: &App) -> AnyElement {
    let pct = cpu
        .used_percent
        .map(|n| format!("{n:.0}%"))
        .unwrap_or_else(|| "Measuring…".into());
    let mut detail = cpu.model.clone().unwrap_or_default();
    if let Some(cores) = cpu.cores {
        if !detail.is_empty() {
            detail.push_str(" · ");
        }
        detail.push_str(&format!("{cores} cores"));
    }
    let samples = &cpu.history[cpu.history.len().saturating_sub(100)..];
    let graph = row()
        .w_full()
        .h(px(32.))
        .items_end()
        .justify_end()
        .bg(cx.theme().foreground.opacity(0.04))
        .children(samples.iter().map(|s| {
            div()
                .w(relative(0.01))
                .h(relative((s.used_percent as f32 / 100.).clamp(0.03, 1.)))
                .bg(tint(s.used_percent, cx).opacity(0.85))
        }));
    column()
        .gap(px(6.))
        .child(pair(title, pct, cx))
        .when(!samples.is_empty(), |s| s.child(graph))
        .when(!detail.is_empty(), |s| {
            s.child(muted(detail, cx).text_size(px(11.)))
        })
        .into_any_element()
}

fn storage(title: &'static str, usage: &Storage, cx: &App) -> AnyElement {
    let ratio = usage.used_bytes as f64 / usage.total_bytes.max(1) as f64;
    column()
        .gap(px(6.))
        .child(pair(
            title,
            format!("{} / {}", bytes(usage.used_bytes), bytes(usage.total_bytes)),
            cx,
        ))
        .child(meter([(ratio, tint(ratio * 100., cx))], cx))
        .into_any_element()
}

#[cfg(test)]
mod tests;
