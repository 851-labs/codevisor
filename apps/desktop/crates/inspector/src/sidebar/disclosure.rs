use super::{Inspector, desktop};
use gpui::Context;
use std::collections::BTreeSet;

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct InspectorDisclosure(pub Vec<String>);

impl Inspector {
    pub fn set_collapsed_sections(&mut self, sections: &[String], cx: &mut Context<Self>) {
        let next = restored(sections);
        if next == self.collapsed {
            return;
        }
        let changed = next.contains(desktop::TITLE) != self.collapsed.contains(desktop::TITLE);
        self.collapsed = next;
        self.disclosure_changed(changed, cx);
    }

    pub(super) fn toggle_section(&mut self, title: &'static str, cx: &mut Context<Self>) {
        if !self.collapsed.remove(title) {
            self.collapsed.insert(title.to_owned());
        }
        self.disclosure_changed(title == desktop::TITLE, cx);
        cx.emit(InspectorDisclosure::from(&self.collapsed));
    }

    fn disclosure_changed(&mut self, desktop_changed: bool, cx: &mut Context<Self>) {
        self.reconcile_activity();
        if desktop_changed {
            self.desktop.hide();
            self.load_desktop(cx);
        }
        cx.notify();
    }
}

fn restored(sections: &[String]) -> BTreeSet<String> {
    sections
        .iter()
        .map(|key| match key.as_str() {
            "Subscriptions" => "Automations".to_owned(),
            _ => key.clone(),
        })
        .collect()
}

impl From<&BTreeSet<String>> for InspectorDisclosure {
    fn from(sections: &BTreeSet<String>) -> Self {
        Self(
            sections
                .iter()
                .map(|section| match section.as_str() {
                    "Automations" => "Subscriptions".to_owned(),
                    _ => section.clone(),
                })
                .collect(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preference_keys_are_independent_of_visible_cards_and_automation_title() {
        let mut sections = restored(&[
            "Desktop".into(),
            "Desktop".into(),
            "Subscriptions".into(),
            "Future".into(),
        ]);
        assert!(sections.contains("Automations"));
        assert!(!sections.contains("Stats"));
        sections.remove("Desktop");
        assert_eq!(
            InspectorDisclosure::from(&sections).0,
            ["Subscriptions", "Future"]
        );
    }
}
