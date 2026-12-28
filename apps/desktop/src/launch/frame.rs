mod project;

use super::{Catalog, Control, Launcher, Menu, ModelSelection};
use crate::startup::frame::{Frame, FrameStatus, LaunchChoice};
use anyhow::{Context as _, Result, ensure};
use desktop_chat::{
    FrameDraft, Setting,
    model_picker::{PickerEvent, PickerKind},
};
use gpui::{Context, Focusable, Window};

#[derive(Debug, PartialEq)]
enum FrameStep {
    Wait,
    Pick(PickerEvent),
    Ready,
}

impl Launcher {
    pub(crate) fn load_frame_models(&mut self, spec: &Frame, cx: &mut Context<Self>) {
        if spec.project.is_some() {
            return;
        }
        if !spec.models
            && let Some(choice) = spec.launch.as_ref()
            && self.client.is_worktree_preview()
            && let Some(query) = Catalog::preferred_directory(
                &self.client,
                self.cwd(),
                &(choice.harness.clone(), choice.model.clone()),
                cx,
            )
        {
            self.request_models(query, false, cx);
        } else {
            self.reload(cx);
        }
    }

    pub(crate) fn prepare_frame(
        &mut self,
        spec: &Frame,
        draft: Option<&mut FrameDraft<'_>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<FrameStatus> {
        self.load_pending_machines(cx);
        if self.fleet.loading_catalog() || self.loading.is_some() {
            return Ok(FrameStatus::Loading);
        }
        if !self.models_ready() {
            return Ok(FrameStatus::Layout);
        }
        ensure!(
            matches!(self.fleet.catalog.machines.as_slice(), [machine]
                if machine.is_current && machine.id == self.draft.machine
                    && machine.connection_id == Some(self.client.connection_id())),
            "The worktree launch machine is unavailable."
        );
        ensure!(
            spec.matches_worktree(&self.client)
                && self.client.verified_server_id() == Some(self.draft.machine.as_str())
                && self.draft.target.pane().is_none()
                && (self.draft.slot.is_none() || spec.opening && self.following_active()),
            "Expected a worktree New Chat composer."
        );
        if spec.opening && self.following_active() {
            ensure!(self.draft.slot.is_some(), "Opening draft was not reserved.");
            if spec.lightbox {
                return self
                    .frame_lightbox(window, cx)
                    .map(FrameStatus::from_layout);
            }
            let next = self
                .following
                .as_ref()
                .context("Missing follow-up composer.")?;
            ensure!(
                self.writing_follow_up() && self.error.is_none() && self.routed(),
                "Opening was interrupted."
            );
            return Ok(FrameStatus::from_layout(
                next.editor.focus_handle(cx).is_rendered(window)
                    && next.editor.read(cx).text_bounds().is_some(),
            ));
        }
        ensure!(
            self.error.is_none() && !self.configuration_locked() && self.routed(),
            "Could not load the requested New Chat model settings."
        );
        if let Some(id) = spec.project
            && !self.prepare_frame_project(id, spec, cx)?
        {
            return Ok(FrameStatus::Layout);
        }
        let choice = self.prepare_frame_choice(spec.launch.as_ref(), cx)?;
        if choice != FrameStatus::Ready {
            return Ok(choice);
        }
        if self.loading_skills() {
            return Ok(FrameStatus::Loading);
        }
        self.prepare_frame_composer(spec, draft, window, cx)
            .map(FrameStatus::from_layout)
    }

    fn prepare_frame_composer(
        &mut self,
        spec: &Frame,
        draft: Option<&mut FrameDraft<'_>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        if let Some(draft) = draft
            && !draft.prepare(&self.editor, window, cx)?
        {
            return Ok(false);
        }
        if let Some(path) = &spec.attachment
            && !self.frame_attachment(path, window, cx)?
        {
            return Ok(false);
        }
        if spec.opening {
            ensure!(
                self.can_submit(cx) && self.selection.ready() && !self.show_commands(),
                "The opening message is unavailable."
            );
            ensure!(self.begin_send(cx), "The opening draft could not be saved.");
            self.sending = Some(gpui::Task::ready(()));
            self.begin_following(None, window, cx);
            cx.notify();
            return Ok(false);
        }
        if !spec.wants_picker() {
            return Ok(true);
        }
        ensure!(!self.catalog.stale(), "The New Chat model catalog changed.");
        if spec.parameters {
            return self.show_frame_parameters(spec, window, cx);
        }
        if spec.projects || spec.locations {
            return self.show_frame_projects(spec, window, cx);
        }
        self.show_frame_models(window, cx)
    }

    fn prepare_frame_choice(
        &mut self,
        choice: Option<&LaunchChoice>,
        cx: &mut Context<Self>,
    ) -> Result<FrameStatus> {
        match self.selection.frame_step(&self.catalog, choice)? {
            FrameStep::Ready => return Ok(FrameStatus::Ready),
            FrameStep::Wait => return Ok(FrameStatus::Loading),
            FrameStep::Pick(PickerEvent::Model(model)) => self.resolve_model(model, false, cx),
            FrameStep::Pick(setting) => self.configure(&setting, cx),
        }
        Ok(FrameStatus::Layout)
    }

    fn show_frame_models(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Result<bool> {
        if let Some(picker) = self.model_picker() {
            return picker
                .read(cx)
                .prepare_models_frame(self.selection.model(), window, cx);
        }
        ensure!(self.menu.is_none(), "Another New Chat menu is open.");
        self.show_picker(PickerKind::Models, window, cx);
        ensure!(
            self.model_picker().is_some(),
            "The New Chat model chooser is unavailable."
        );
        Ok(false)
    }

    fn show_frame_parameters(
        &mut self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(
            self.selection.ready() && self.draft.store.memory_only(),
            "Expected a resolved New Chat model in an isolated frame."
        );
        if spec.new_chat_picker.get().is_none() {
            ensure!(self.menu.is_none(), "Another New Chat menu is open.");
            self.show_picker(PickerKind::Parameters, window, cx);
        }
        let picker = self
            .model_picker()
            .context("The New Chat parameter picker is unavailable.")?;
        let id = picker.entity_id();
        ensure!(
            *spec.new_chat_picker.get_or_init(|| id) == id,
            "The New Chat parameter picker changed during capture."
        );
        picker
            .read(cx)
            .prepare_parameters_frame(self.selection.options(), window, cx)
    }

    fn show_frame_projects(
        &mut self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let control = if spec.locations {
            Control::Location
        } else {
            Control::Project
        };
        if spec.new_chat_picker.get().is_none() {
            ensure!(self.menu.is_none(), "Another New Chat menu is open.");
            if spec.project.is_some() {
                self.open_frame_project_picker(control, window, cx)?;
            } else {
                self.open_picker(control, window, cx);
            }
        }
        let Some(Menu::Picker(active, picker)) = &self.menu else {
            anyhow::bail!("The New Chat project picker is unavailable.");
        };
        let id = picker.entity_id();
        ensure!(
            *active == control && *spec.new_chat_picker.get_or_init(|| id) == id,
            "The New Chat project picker changed during capture."
        );
        if spec.locations {
            return picker
                .read(cx)
                .locations_frame_ready(&self.client, window, cx);
        }
        picker
            .read(cx)
            .projects_frame_ready(&self.client, window, cx)
    }
}

impl ModelSelection {
    fn frame_step(&self, catalog: &Catalog, choice: Option<&LaunchChoice>) -> Result<FrameStep> {
        let Some(choice) = choice else {
            if self.pending() {
                return Ok(FrameStep::Wait);
            }
            return Ok(FrameStep::Ready);
        };
        let requested = catalog
            .frame_model(&choice.harness, &choice.model)
            .context("Expected one available model matching --harness and --model.")?;
        match self {
            Self::Empty | Self::Prepared { .. } => {
                Ok(FrameStep::Pick(PickerEvent::Model(requested)))
            }
            Self::Resolving { .. } => Ok(FrameStep::Wait),
            Self::Retry { .. } => anyhow::bail!("The requested New Chat model did not resolve."),
            Self::Ready {
                model,
                scoped,
                config,
            } => {
                ensure!(*model == requested, "The selected New Chat model changed.");
                if let Some(scoped) = scoped {
                    scoped
                        .frame_model(&choice.harness, &choice.model)
                        .context("Could not verify the requested model in its settings.")?;
                }
                match &choice.effort {
                    Some(value) => effort_step(config.options(), value),
                    None => Ok(FrameStep::Ready),
                }
            }
        }
    }
}

fn effort_step(options: &[Setting], value: &str) -> Result<FrameStep> {
    let mut fields = options.iter().filter(|setting| setting.frame_effort());
    let field = fields
        .next()
        .context("The selected model has no effort setting.")?;
    ensure!(
        fields.next().is_none() && options.iter().filter(|s| s.id == field.id).count() == 1,
        "The selected model has ambiguous effort settings."
    );
    ensure!(
        field
            .options
            .iter()
            .filter(|option| option.value == value)
            .count()
            == 1,
        "Expected one available --effort choice ID for the selected model."
    );
    if field.current_value == value {
        return Ok(FrameStep::Ready);
    }
    Ok(FrameStep::Pick(PickerEvent::Setting {
        id: field.id.clone(),
        value: value.to_owned(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_chat::composer::ComposerConfig;
    use serde_json::{Value, json};

    fn choice(effort: Option<&str>) -> LaunchChoice {
        LaunchChoice {
            harness: "studio".into(),
            model: "lab/spark-1.3".into(),
            effort: effort.map(str::to_owned),
        }
    }

    fn capability() -> Value {
        json!({
            "harness":{"id":"studio","enabled":true},
            "configOptions":[
                {"id":"provider.model","category":"model","name":"Model","currentValue":"small",
                 "options":[{"name":"Small","value":"small"},{"name":"Spark","value":"lab/spark-1.3"}]}
            ]
        })
    }

    fn catalog(harnesses: Vec<Value>) -> Catalog {
        serde_json::from_value(json!({"harnesses":harnesses})).unwrap()
    }

    fn effort() -> Value {
        json!({"id":"tokens","category":"thought_level","name":"Reasoning","currentValue":"high",
            "options":[{"name":"High","value":"high"},{"name":"Max","value":"max"}]})
    }

    #[test]
    fn new_chat_waits_for_the_requested_models_own_settings_before_choosing_effort() {
        let base = catalog(vec![capability()]);
        let initial = ModelSelection::Prepared {
            harness: "studio".into(),
            config: ComposerConfig::before_model(&base, "studio", &Default::default()).unwrap(),
        };
        assert_eq!(initial.frame_step(&base, None).unwrap(), FrameStep::Ready);
        let request = choice(Some("max"));
        let step = initial.frame_step(&base, Some(&request)).unwrap();
        let FrameStep::Pick(PickerEvent::Model(model)) = step else {
            panic!("Expected a model pick");
        };
        assert_eq!(model.name, "Spark");
        assert_eq!(model.field.as_deref(), Some("provider.model"));
        let pending = ModelSelection::Resolving {
            model: model.clone(),
            retry: None,
            _task: gpui::Task::ready(()),
        };
        assert_eq!(pending.frame_step(&base, None).unwrap(), FrameStep::Wait);
        assert_eq!(
            pending.frame_step(&base, Some(&request)).unwrap(),
            FrameStep::Wait
        );

        let mut response = capability();
        response["configOptions"][0]["currentValue"] = json!("lab/spark-1.3");
        response["configOptions"]
            .as_array_mut()
            .unwrap()
            .push(effort());
        let scoped = catalog(vec![response]);
        let config =
            ComposerConfig::resolve_draft(&base, Some(&scoped), &model, &mut Default::default())
                .unwrap();
        let ready = ModelSelection::Ready {
            model,
            config,
            scoped: Some(scoped),
        };
        let step = |effort| ready.frame_step(&base, Some(&choice(effort)));
        assert_eq!(step(None).unwrap(), FrameStep::Ready);
        assert_eq!(step(Some("high")).unwrap(), FrameStep::Ready);
        assert_eq!(
            step(Some("max")).unwrap(),
            FrameStep::Pick(PickerEvent::Setting {
                id: "tokens".into(),
                value: "max".into(),
            })
        );
        assert!(step(Some("Max")).is_err());
    }

    #[test]
    fn missing_unavailable_and_ambiguous_models_never_fall_back_to_the_current_model() {
        let request = choice(None);
        let pick = |entries| ModelSelection::Empty.frame_step(&catalog(entries), Some(&request));
        let mut other = capability();
        other["harness"]["id"] = json!("other");
        assert!(pick(vec![other.clone(), capability()]).is_ok());
        assert!(pick(vec![other]).is_err());
        assert!(pick(vec![capability(), capability()]).is_err());

        let mut disabled = capability();
        disabled["harness"]["enabled"] = json!(false);
        let mut failed = capability();
        failed["inspectionFailed"] = json!(true);
        let mut missing = capability();
        missing["configOptions"][0]["options"]
            .as_array_mut()
            .unwrap()
            .pop();
        let mut duplicate = capability();
        duplicate["configOptions"][0]["options"][0]["value"] = json!("lab/spark-1.3");
        let mut fields = capability();
        fields["configOptions"]
            .as_array_mut()
            .unwrap()
            .push(capability()["configOptions"][0].clone());
        let mut conflicting = capability();
        let mut collision = effort();
        collision["id"] = conflicting["configOptions"][0]["id"].clone();
        conflicting["configOptions"]
            .as_array_mut()
            .unwrap()
            .push(collision);
        for entry in [disabled, failed, missing, duplicate, fields, conflicting] {
            assert!(pick(vec![entry]).is_err());
        }
    }

    #[test]
    fn explicit_frames_require_consistent_account_markers_when_present() {
        let active = json!({"id":"a","label":"Primary","isActive":true});
        let other = json!({"id":"b","label":"Secondary","isActive":true});
        for (auth, valid) in [
            (json!({"accounts":[active]}), true),
            (json!({"activeAccountId":"a","accounts":[active]}), true),
            (json!({"activeAccountId":"b","accounts":[active]}), false),
            (json!({"accounts":[active,other]}), false),
            (json!({"activeAccountId":" "}), false),
        ] {
            let mut entry = capability();
            entry["harness"]["auth"] = auth;
            let step = ModelSelection::Empty.frame_step(&catalog(vec![entry]), Some(&choice(None)));
            assert_eq!(step.is_ok(), valid);
        }
    }

    #[test]
    fn effort_cannot_select_an_unrelated_or_ambiguous_option() {
        let mut speed = effort();
        speed["category"] = json!("speed");
        speed["id"] = json!("speed");
        let mut second = effort();
        second["id"] = json!("effort");
        let mut repeated = effort();
        repeated["options"][0]["value"] = json!("max");
        for fields in [vec![speed], vec![effort(), second], vec![repeated]] {
            let settings: Vec<Setting> = serde_json::from_value(json!(fields)).unwrap();
            assert!(effort_step(&settings, "max").is_err());
        }
    }
}
