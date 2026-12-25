use super::*;
use gpui_component::WindowExt;

pub(super) fn toggled(checked: bool) -> Toggled {
    if checked {
        Toggled::True
    } else {
        Toggled::False
    }
}

fn interactive(item: Stateful<Div>, cx: &App) -> Stateful<Div> {
    item.focusable()
        .tab_stop(true)
        .focus_visible(|s| s.border_2().border_color(cx.theme().ring))
}

pub(super) fn text_button(id: &'static str, label: &'static str, cx: &App) -> Stateful<Div> {
    interactive(button(id, label, true, cx), cx)
}

pub(super) fn icon_button(
    id: impl Into<ElementId>,
    glyph: I,
    label: &'static str,
    cx: &App,
) -> Stateful<Div> {
    interactive(tool(id, glyph, label, cx), cx)
}

pub(super) fn totals(prepared: &Prepared, cx: &App) -> Option<Stateful<Div>> {
    let (added, removed) = prepared.line_totals()?;
    Some(
        row()
            .id("line-totals")
            .role(Role::Label)
            .aria_label(format!("{added} lines added, {removed} lines removed"))
            .flex_shrink_0()
            .gap(px(5.))
            .px(px(4.))
            .text_size(px(11.))
            .font_family(cx.theme().mono_font_family.clone())
            .child(
                div()
                    .text_color(cx.theme().green)
                    .child(format!("+{added}")),
            )
            .child(
                div()
                    .text_color(cx.theme().red)
                    .child(format!("−{removed}")),
            ),
    )
}

pub(super) fn viewed_button(
    weak: WeakEntity<Review>,
    path: SharedString,
    window: &mut Window,
    cx: &mut App,
) -> AnyElement {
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
    let id: SharedString = format!("view-{path}").into();
    let focus = window
        .use_keyed_state(id.clone(), cx, |_, cx| cx.focus_handle())
        .read(cx)
        .clone();
    icon_button(id, glyph, title, cx)
        .track_focus(&focus)
        .role(Role::CheckBox)
        .aria_label(format!("Viewed, {path}"))
        .aria_toggled(toggled(checked))
        .text_color(color)
        .on_activate(move |_, window, cx| {
            if window.has_active_dialog(cx) {
                return;
            }
            cx.stop_propagation();
            let accepted = weak.update(cx, |this, cx| {
                this.toggle_viewed(&path, &prepared, checked, cx)
            });
            if matches!(accepted, Ok(true)) {
                focus.focus(window, cx);
            }
        })
        .into_any_element()
}
