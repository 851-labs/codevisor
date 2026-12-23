use super::{Desk, Overlay};
use crate::controls::pill;
use desktop_core::segment;
use desktop_ui::{column, row, run_in};
use gpui::{Context, Entity, EventEmitter, Window, prelude::*};
use gpui_component::input::{Input, InputEvent, InputState};
use serde_json::{Value, json};

struct Rename {
    original: String,
    input: Entity<InputState>,
}

enum Decision {
    Save(String),
    Cancel,
}

impl EventEmitter<Decision> for Rename {}

fn changed_name<'a>(original: &str, input: &'a str) -> Option<&'a str> {
    let name = input.trim();
    (!name.is_empty() && name != original).then_some(name)
}

impl Rename {
    fn new(original: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let input = cx.new(|cx| InputState::new(window, cx).default_value(original.clone()));
        input.update(cx, |field, cx| {
            field.focus(window, cx);
            field.select_all(window, cx);
        });
        cx.subscribe(&input, |this, _, event: &InputEvent, cx| match event {
            InputEvent::PressEnter { .. } => this.submit(cx),
            InputEvent::Change => cx.notify(),
            _ => {}
        })
        .detach();
        Self { original, input }
    }

    fn submit(&self, cx: &mut Context<Self>) {
        let value = self.input.read(cx).value();
        if let Some(name) = changed_name(&self.original, &value) {
            cx.emit(Decision::Save(name.to_owned()));
        }
    }
}

impl Render for Rename {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let enabled = changed_name(&self.original, &self.input.read(cx).value()).is_some();
        column()
            .p_4()
            .gap_3()
            .child("Rename workspace")
            .child(Input::new(&self.input))
            .child(
                row()
                    .justify_end()
                    .gap_2()
                    .child(
                        pill("cancel", "Cancel", cx)
                            .child("Cancel")
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(Decision::Cancel))),
                    )
                    .child(
                        pill("save", "Rename", cx)
                            .child("Rename")
                            .when(!enabled, |button| button.opacity(0.45).cursor_default())
                            .when(enabled, |button| {
                                button.on_click(cx.listener(|this, _, _, cx| this.submit(cx)))
                            }),
                    ),
            )
    }
}

impl Desk {
    pub(super) fn rename_workspace(
        &mut self,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(workspace) = self.nav.workspace(id) else {
            return;
        };
        let path = format!("/v1/workspaces/{}", segment(id));
        let dialog = cx.new(|cx| Rename::new(workspace.name.clone(), window, cx));
        cx.subscribe_in(
            &dialog,
            window,
            move |this, _, decision: &Decision, window, cx| {
                this.dismiss(window, cx);
                let Decision::Save(name) = decision else {
                    return;
                };
                let body = json!({"name": name, "hasCustomName": true});
                let client = this.client.clone();
                let path = path.clone();
                run_in(
                    window,
                    cx,
                    async move { client.patch::<Value>(&path, &body).await },
                    |this, result, _, _| match result {
                        Ok(_) => this.refresh(),
                        Err(error) => this.notice = Some(error.to_string()),
                    },
                )
                .detach();
            },
        )
        .detach();
        self.overlay = Some(Overlay::new(dialog, 380., 152.));
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rename_preserves_internal_spaces_and_rejects_empty_or_unchanged_names() {
        assert_eq!(changed_name("old", "  "), None);
        assert_eq!(changed_name("old", " old "), None);
        assert_eq!(changed_name("old", " 🦀  notes \n"), Some("🦀  notes"));
    }
}
