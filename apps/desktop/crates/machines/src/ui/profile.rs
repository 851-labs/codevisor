use super::*;
use crate::editor::OptionLoad;

impl View<'_, '_> {
    pub(super) fn profile_page(&self, editor: &Editor) -> Div {
        let mut body = self.fields(editor);
        if let Target::Profile { id: Some(id), .. } = &editor.target {
            let id = id.clone();
            let mut actions = self.actions();
            if editor.dirty() && (editor.invalid.is_some() || self.pane.error.is_some()) {
                actions = actions.child(self.button(
                    "discard-profile",
                    "Discard Changes",
                    MachinesPane::home,
                ));
            }
            body = body.child(
                actions.child(
                    self.button("delete-profile", "Delete…", move |pane, cx| {
                        pane.request(Operation::DeleteProfile(id.clone()), cx);
                    })
                    .tooltip("Delete this profile"),
                ),
            );
        }
        body
    }

    pub(super) fn profile_heading(&self, title: String, vendor: &str, options: &OptionLoad) -> Div {
        let header = row()
            .gap(px(6.))
            .child(desktop_icons::sandbox_vendor(vendor).icon(16.))
            .child(self.heading(title));
        match options {
            OptionLoad::Ready => header,
            OptionLoad::Loading => header.child(
                self.note("Updating options…")
                    .id("profile-options-loading")
                    .role(gpui::Role::Status),
            ),
            OptionLoad::Unavailable => column().gap(px(6.)).child(header).child(
                row()
                    .gap(px(8.))
                    .child(
                        self.note("Couldn’t refresh provider options.")
                            .id("profile-options-unavailable")
                            .role(gpui::Role::Status),
                    )
                    .child(
                        self.button(
                            "retry-options",
                            "Try Again",
                            MachinesPane::load_profile_options,
                        )
                        .link(),
                    ),
            ),
        }
    }
}
