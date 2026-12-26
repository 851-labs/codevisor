use crate::{
    Setting,
    config::{Configuration, Pick},
    model_picker::{Catalog, Model, PickerEvent, PickerKind, PickerMenu, capability_path},
    navigation::{Cursor, Move, Navigation},
    slash::{Availability, Command, Commands, ComposerSkills, Item, Token},
};
use desktop_core::Client;
use gpui::{Context, Window};
use gpui_component::input::TextareaState;
use std::{collections::BTreeMap, rc::Rc};

mod draft;

#[derive(Clone, Default)]
pub struct ComposerConfig {
    configuration: Configuration,
    model_only: bool,
}

impl ComposerConfig {
    pub fn first_harness(catalog: &Catalog) -> Option<&str> {
        catalog
            .harnesses
            .iter()
            .find(|cap| cap.offers_models() && !cap.harness.id.is_empty())
            .map(|cap| cap.harness.id.as_str())
    }

    pub async fn inspect(
        client: &Client,
        cwd: Option<&str>,
        model: &Model,
        parameters: &BTreeMap<String, String>,
    ) -> anyhow::Result<Catalog> {
        client
            .get(&capability_path(
                cwd,
                Some(&model.harness),
                &model.selections(parameters),
            ))
            .await
    }

    pub fn model_only(&self) -> bool {
        self.model_only
    }

    pub fn options(&self) -> &[Setting] {
        &self.configuration.options
    }

    pub fn setting_mut(&mut self, id: &str) -> Option<&mut Setting> {
        self.configuration
            .options
            .iter_mut()
            .find(|s| !s.model() && s.id == id)
    }

    pub fn supports_goals(&self) -> bool {
        self.configuration.goals
    }

    pub fn plan(&self) -> Option<(bool, PickerEvent)> {
        self.configuration
            .plan()
            .map(|(on, pick)| (on, event(pick)))
    }

    pub fn current_mode(&self) -> Option<&str> {
        self.configuration
            .modes
            .as_ref()
            .map(|mode| mode.current_mode_id.as_str())
    }

    pub fn mode_title(&self) -> Option<&str> {
        self.configuration.mode_title()
    }

    pub fn mode_menu(&self) -> PickerMenu {
        self.configuration
            .modes
            .as_ref()
            .filter(|m| !m.available_modes.is_empty())
            .map_or_else(
                || PickerMenu::settings(PickerKind::Modes, self.options()),
                PickerMenu::modes,
            )
    }

    pub fn set_mode(&mut self, value: &str) -> bool {
        let Some(modes) = &mut self.configuration.modes else {
            return false;
        };
        if !modes.available_modes.iter().any(|m| m.id == value) {
            return false;
        }
        modes.current_mode_id = value.to_owned();
        true
    }
}

fn event(pick: Pick) -> PickerEvent {
    match pick {
        Pick::Mode(id) => PickerEvent::Mode(id),
        Pick::Config { id, value } => PickerEvent::Setting { id, value },
    }
}

#[derive(Default)]
pub struct Suggestions {
    commands: Rc<Commands>,
    token: Option<Token>,
    matches: Vec<Item>,
    cursor: Cursor,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Selection {
    Insert,
    Configure(PickerEvent),
    Goal,
}

impl Suggestions {
    pub fn merge(&mut self, catalog: &Catalog, harness: Option<&str>, extra: &ComposerSkills) {
        let native = harness
            .and_then(|harness| catalog.capability(harness))
            .and_then(|cap| cap.skills.as_ref());
        self.commands = Rc::new(Commands::merge(native, &extra.skills));
    }

    pub fn share_catalog(&mut self, other: &Self) {
        self.commands.clone_from(&other.commands);
    }

    pub fn track(&mut self, editor: &TextareaState) -> bool {
        let token = parse(editor);
        if self.token == token {
            return false;
        }
        self.token = token;
        self.matches.clear();
        self.cursor.reset();
        true
    }

    pub fn active(&self) -> bool {
        self.token.is_some()
    }

    pub fn refresh(
        &mut self,
        config: Option<&ComposerConfig>,
        previous: Option<&str>,
        allow_configuration: bool,
    ) {
        let Some(token) = &self.token else { return };
        let empty = Configuration::default();
        let config = config.map_or(&empty, |config| &config.configuration);
        self.matches = self
            .commands
            .matches(token, config, previous, Availability::default());
        if !allow_configuration {
            self.matches.retain(|item| match item.command {
                Command::Configure(_) => false,
                Command::Goal => !matches!(config.plan(), Some((true, _))),
                _ => true,
            });
        }
        self.cursor
            .reconcile(Navigation::Inline, self.matches.len(), false);
    }

    pub fn len(&self) -> usize {
        self.matches.len()
    }

    pub fn is_empty(&self) -> bool {
        self.matches.is_empty()
    }

    pub fn row(&self, index: usize) -> Option<(&str, &str, &str)> {
        let item = self.matches.get(index)?;
        Some((&item.title, &item.description, item.source))
    }

    pub fn selected(&self) -> Option<usize> {
        self.cursor.index
    }

    pub fn navigate(&mut self, up: bool) {
        self.cursor.navigate(
            Navigation::Inline,
            self.matches.len(),
            if up { Move::Up } else { Move::Down },
        );
    }

    pub fn choose(
        &self,
        index: usize,
        editor: &mut TextareaState,
        window: &mut Window,
        cx: &mut Context<TextareaState>,
    ) -> Option<Selection> {
        let token = parse(editor)?;
        if self.token.as_ref() != Some(&token) {
            return None;
        }
        let item = self.matches.get(index)?;
        let (replacement, selection) = match &item.command {
            Command::Insert => (format!("{} ", item.title), Selection::Insert),
            Command::Goal => (String::new(), Selection::Goal),
            Command::Configure(pick) => (String::new(), Selection::Configure(event(pick.clone()))),
            Command::Compact | Command::Fork => return None,
        };
        editor.set_selected_range(token.range, cx);
        editor.replace(replacement, window, cx);
        Some(selection)
    }
}

fn parse(editor: &TextareaState) -> Option<Token> {
    if editor.is_composing() {
        return None;
    }
    Token::parse(editor.text(), editor.selected_range(), editor.tokens())
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui_component::input::Rope;
    use serde_json::json;

    mod compatibility;

    fn fixture() -> (Catalog, Model) {
        let catalog: Catalog = serde_json::from_value(json!({"harnesses":[
            {"harness":{"id":"unavailable","enabled":false}},
            {
                "harness":{"id":"studio","enabled":true},
                "supportsGoals":true,
                "modes":{"currentModeId":"build","availableModes":[
                    {"id":"think","name":"Plan","canonicalId":"plan"},
                    {"id":"build","name":"Build","canonicalId":"fullAccess"}
                ]},
                "configOptions":[
                    {"id":"provider.model","category":"model","name":"Model","currentValue":"small",
                    "options":[{"name":"Small","value":"small"}]},
                    {"id":"reason","name":"Reason","category":"thought_level","currentValue":"high",
                    "options":[{"name":"Low","value":"low"},{"name":"High","value":"high"},{"name":"Persistent","value":"persistent"}]}
                ],
                "skills":{"invocationPrefix":"$","commands":["fork","compact"],"skills":[
                    {"name":"review","source":"project","invocation":"$review","description":"Inspect changes"}
                ]}
            }
        ]})).unwrap();
        let model = catalog.find(&("studio".into(), "small".into())).unwrap();
        (catalog, model)
    }

    fn query(menu: &mut Suggestions, text: &str, config: &ComposerConfig) -> Vec<String> {
        menu.token = Token::parse(&Rope::from(text), text.len()..text.len(), &[]);
        menu.refresh(Some(config), Some("high"), true);
        (0..menu.len())
            .map(|i| menu.row(i).unwrap().0.to_owned())
            .collect()
    }

    #[test]
    fn first_send_combines_native_skills_and_project_extras_without_live_chat_commands() {
        let (catalog, model) = fixture();
        let config = ComposerConfig::resolve(&catalog, &model, &mut BTreeMap::new()).unwrap();
        let extra = serde_json::from_value(json!({"skills":[
            {"name":"Review","description":"Duplicate"},
            {"name":"ship","description":"Publish changes"}
        ]}))
        .unwrap();
        let mut menu = Suggestions::default();
        menu.merge(&catalog, Some(&model.harness), &extra);
        assert_eq!(
            query(&mut menu, "fix /", &config),
            ["/plan", "/goal", "/persistent", "$review", "$ship"]
        );
        assert_eq!(menu.row(3), Some(("$review", "Inspect changes", "Project")));
        assert_eq!(menu.row(4), Some(("$ship", "Publish changes", "Codevisor")));
        assert_eq!(query(&mut menu, "é\n$", &config), ["$review", "$ship"]);
        assert_eq!(query(&mut menu, "/SHIP", &config), ["$ship"]);
        menu.merge(&catalog, None, &ComposerSkills::default());
        menu.refresh(None, None, true);
        assert!(menu.is_empty());
        assert_eq!(menu.selected(), None);
    }

    #[test]
    fn follow_up_and_opening_share_skill_discovery_but_keep_independent_tokens_and_selection() {
        let (catalog, model) = fixture();
        let config = ComposerConfig::resolve(&catalog, &model, &mut BTreeMap::new()).unwrap();
        let extra = serde_json::from_value(json!({"skills":[{"name":"ship"}]})).unwrap();
        let mut opening = Suggestions::default();
        opening.merge(&catalog, Some(&model.harness), &extra);
        assert_eq!(query(&mut opening, "/plan", &config), ["/plan"]);
        let mut next = Suggestions::default();
        next.share_catalog(&opening);
        for input in ["/", "$"] {
            next.token = Token::parse(&Rope::from(input), 1..1, &[]);
            next.refresh(None, None, false);
            assert_eq!(next.len(), 2);
            assert_eq!(next.row(0).unwrap().0, "$review");
            assert_eq!(next.row(1).unwrap().0, "$ship");
            next.navigate(false);
            assert_eq!(next.selected(), Some(1));
            assert_eq!(opening.selected(), Some(0));
            assert_eq!(opening.row(0).unwrap().0, "/plan");
            next.navigate(true);
        }
    }

    #[test]
    fn initial_slash_menu_includes_mode_and_goal_but_not_model_specific_effort() {
        let (catalog, _) = fixture();
        let harness = ComposerConfig::first_harness(&catalog).unwrap();
        let prepared = ComposerConfig::before_model(&catalog, harness, &BTreeMap::new()).unwrap();
        let mut menu = Suggestions::default();
        menu.merge(&catalog, Some(harness), &ComposerSkills::default());
        assert_eq!(
            query(&mut menu, "/", &prepared),
            ["/plan", "/goal", "$review"]
        );
        assert_eq!(query(&mut menu, "$", &prepared), ["$review"]);
    }

    #[test]
    fn a_failed_send_allows_rearming_goals_without_switching_the_created_sessions_settings() {
        let (catalog, model) = fixture();
        let mut config = ComposerConfig::resolve(&catalog, &model, &mut BTreeMap::new()).unwrap();
        let mut menu = Suggestions::default();
        query(&mut menu, "/", &config);
        menu.refresh(Some(&config), None, false);
        assert_eq!(menu.len(), 1);
        assert_eq!(menu.row(0).unwrap().0, "/goal");
        assert!(config.set_mode("think"));
        menu.refresh(Some(&config), None, false);
        assert!(menu.is_empty());
    }

    #[test]
    fn explicit_modes_and_persistent_effort_follow_the_selected_capabilities() {
        let (catalog, model) = fixture();
        assert_eq!(ComposerConfig::first_harness(&catalog), Some("studio"));
        let mut parameters = BTreeMap::from([("reason".into(), "persistent".into())]);
        let mut config = ComposerConfig::resolve(&catalog, &model, &mut parameters).unwrap();
        assert!(config.supports_goals());
        assert_eq!(
            config.plan(),
            Some((false, PickerEvent::Mode("think".into())))
        );
        assert!(config.set_mode("think"));
        assert!(!config.set_mode("retired"));
        assert_eq!(config.mode_title(), Some("Plan"));
        assert_eq!(
            config.plan(),
            Some((true, PickerEvent::Mode("build".into())))
        );
        let mut menu = Suggestions::default();
        assert_eq!(query(&mut menu, "/per", &config), ["/persistent"]);
        assert_eq!(
            menu.matches[0].command,
            Command::Configure(Pick::Config {
                id: "reason".into(),
                value: "high".into()
            })
        );
    }

    #[test]
    fn a_config_only_plan_is_toggleable_without_enabling_unsupported_commands() {
        let catalog: Catalog = serde_json::from_value(json!({"harnesses":[{
            "harness":{"id":"other","enabled":true},
            "configOptions":[{"id":"behavior","category":"mode","name":"Mode","currentValue":"build",
            "options":[{"value":"outline","name":"Plan"},{"value":"build","name":"Build"}]}]
        }]})).unwrap();
        let model = catalog.find(&("other".into(), String::new())).unwrap();
        let config = ComposerConfig::resolve(&catalog, &model, &mut BTreeMap::new()).unwrap();
        assert_eq!(
            config.plan(),
            Some((
                false,
                PickerEvent::Setting {
                    id: "behavior".into(),
                    value: "outline".into()
                }
            ))
        );
        assert_eq!(query(&mut Suggestions::default(), "/", &config), ["/plan"]);
        assert!(!config.supports_goals());
    }
}
