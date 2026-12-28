use desktop_core::ConnectionId;
use gpui::KeybindingKeystroke;
use gpui_kit_assets::IconName;

pub(super) const INPUT_INSET: f32 = 5.;
pub(super) const INPUT_HEIGHT: f32 = 28.;
pub(super) const LIST_INSET: f32 = 4.;
pub(super) const ITEM_HEIGHT: f32 = 24.;
pub(super) const HEADING_LINE: f32 = 15.;
pub(super) const HEADING_TOP: f32 = 8.;
pub(super) const HEADING_BOTTOM: f32 = 4.;
pub(super) const DIVIDER: f32 = 11.;
const MAX_HEIGHT: f32 = 460.;
const EMPTY_HEIGHT: f32 = 64.;

#[derive(PartialEq)]
pub(crate) enum Glyph {
    Symbol(IconName),
    Harness(String),
    Bot(desktop_bots::BotIdentity),
    Working,
    Waiting,
    Error,
    Unread,
}

impl From<IconName> for Glyph {
    fn from(icon: IconName) -> Self {
        Self::Symbol(icon)
    }
}

pub(crate) struct Choice {
    pub(super) title: String,
    pub(super) subtitle: String,
    pub(super) glyph: Glyph,
    workspace: Option<(ConnectionId, String)>,
    pub(super) shortcut: Option<KeybindingKeystroke>,
    pub(super) status: Option<&'static str>,
    terms: Vec<String>,
}

impl Choice {
    pub(crate) fn new(title: impl Into<String>, glyph: impl Into<Glyph>) -> Self {
        let title = title.into();
        Self {
            terms: vec![fold(&title)],
            title,
            glyph: glyph.into(),
            workspace: None,
            subtitle: String::new(),
            shortcut: None,
            status: None,
        }
    }

    pub(crate) fn alias(mut self, term: &str) -> Self {
        self.terms.push(fold(term));
        self
    }

    pub(crate) fn status(mut self, status: &'static str) -> Self {
        self.status = Some(status);
        self.alias(status)
    }

    pub(super) fn description(&self) -> Option<String> {
        match (self.subtitle.is_empty(), self.status) {
            (true, None) => None,
            (true, Some(status)) => Some(status.into()),
            (false, None) => Some(self.subtitle.clone()),
            (false, Some(status)) => Some(format!("{} · {status}", self.subtitle)),
        }
    }

    pub(crate) fn workspace(mut self, owner: ConnectionId, id: &str) -> Self {
        self.workspace = Some((owner, id.to_owned()));
        self
    }

    pub(super) fn refresh_workspace(
        &mut self,
        lookup: &impl Fn(ConnectionId, &str) -> Glyph,
    ) -> bool {
        let Some((owner, id)) = &self.workspace else {
            return false;
        };
        let glyph = lookup(*owner, id);
        if self.glyph == glyph {
            return false;
        }
        self.glyph = glyph;
        true
    }

    pub(crate) fn details<'a>(mut self, details: impl IntoIterator<Item = &'a str>) -> Self {
        for detail in details {
            if detail.is_empty() || detail == self.title.as_str() {
                continue;
            }
            if !self.subtitle.is_empty() {
                self.subtitle.push_str(" · ");
            }
            self.subtitle.push_str(detail);
            self.terms.push(fold(detail));
        }
        self
    }

    pub(crate) fn shortcut(mut self, key: Option<KeybindingKeystroke>) -> Self {
        self.shortcut = key;
        self
    }
}

pub(crate) struct Section {
    pub(crate) title: String,
    pub(crate) choices: Vec<Choice>,
}

pub(super) enum Row {
    Heading(usize),
    Item(usize),
}

pub(super) struct Match {
    section: usize,
    item: usize,
    row: usize,
    pub index: usize,
}

impl Match {
    pub fn choice<'a>(&self, sections: &'a [Section]) -> &'a Choice {
        &sections[self.section].choices[self.item]
    }
}

pub(super) struct Results {
    pub rows: Vec<Row>,
    pub items: Vec<Match>,
    offsets: Vec<f32>,
    height: f32,
}

impl Results {
    pub fn filter(sections: &[Section], query: &str) -> Self {
        let query = fold(query.trim());
        let mut results = Self {
            rows: Vec::new(),
            items: Vec::new(),
            offsets: Vec::new(),
            height: LIST_INSET,
        };
        let mut base = 0;
        for (section, group) in sections.iter().enumerate() {
            let all = query.is_empty() || fold(&group.title).contains(&query);
            let mut first = true;
            for (item, choice) in group.choices.iter().enumerate() {
                if !all && !choice.terms.iter().any(|term| term.contains(&query)) {
                    continue;
                }
                if first {
                    results.heading(section);
                    first = false;
                }
                let cursor = results.items.len();
                results.items.push(Match {
                    section,
                    item,
                    row: results.rows.len(),
                    index: base + item,
                });
                results.offsets.push(results.height);
                results.rows.push(Row::Item(cursor));
                results.height += ITEM_HEIGHT;
            }
            base += group.choices.len();
        }
        results.height += LIST_INSET;
        results
    }

    fn heading(&mut self, section: usize) {
        self.offsets.push(if self.rows.is_empty() {
            0.
        } else {
            self.height
        });
        if !self.rows.is_empty() {
            self.height += DIVIDER;
        }
        self.rows.push(Row::Heading(section));
        self.height += HEADING_TOP + HEADING_LINE + HEADING_BOTTOM;
    }

    pub fn height(&self) -> f32 {
        let list = if self.items.is_empty() {
            EMPTY_HEIGHT
        } else {
            self.height
        };
        (INPUT_INSET + INPUT_HEIGHT + list).min(MAX_HEIGHT)
    }

    pub fn announcement(&self, sections: &[Section], cursor: Option<usize>) -> String {
        let total = self.items.len();
        let Some((index, hit)) = cursor.and_then(|i| self.items.get(i).map(|hit| (i, hit))) else {
            return desktop_ui::choices::result_count(total);
        };
        let choice = hit.choice(sections);
        let mut name = choice.title.clone();
        if let Some(details) = choice.description() {
            name.push_str(", ");
            name.push_str(&details);
        }
        format!("{name}, {} of {total}", index + 1)
    }

    pub fn selected(&self, cursor: usize) -> Option<usize> {
        self.items.get(cursor).map(|item| item.index)
    }

    pub fn shortcuts<'a>(
        &'a self,
        sections: &'a [Section],
    ) -> impl Iterator<Item = (usize, &'a KeybindingKeystroke)> {
        self.items.iter().filter_map(|item| {
            let shortcut = item.choice(sections).shortcut.as_ref()?;
            Some((item.index, shortcut))
        })
    }

    pub fn centered(&self, cursor: usize, viewport: f32) -> Option<gpui::ListOffset> {
        let row = self.items.get(cursor)?.row;
        let top = (self.offsets[row] + (ITEM_HEIGHT - viewport) / 2.)
            .clamp(0., (self.height - viewport).max(0.));
        let item_ix = self
            .offsets
            .partition_point(|offset| *offset <= top)
            .saturating_sub(1);
        Some(gpui::ListOffset {
            item_ix,
            offset_in_item: gpui::px(top - self.offsets[item_ix]),
        })
    }
}

fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    let mut result = String::with_capacity(text.len());
    for ch in text.chars().flat_map(char::to_lowercase) {
        match ch {
            '\u{0300}'..='\u{036f}' => continue,
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' | 'ǎ' => result.push('a'),
            'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => result.push('c'),
            'ď' => result.push('d'),
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => result.push('e'),
            'ĝ' | 'ğ' | 'ġ' | 'ģ' => result.push('g'),
            'ĥ' => result.push('h'),
            'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ǐ' => result.push('i'),
            'ĵ' => result.push('j'),
            'ķ' => result.push('k'),
            'ĺ' | 'ļ' | 'ľ' => result.push('l'),
            'ñ' | 'ń' | 'ņ' | 'ň' => result.push('n'),
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ō' | 'ŏ' | 'ő' | 'ǒ' => result.push('o'),
            'ŕ' | 'ŗ' | 'ř' => result.push('r'),
            'ś' | 'ŝ' | 'ş' | 'š' | 'ș' => result.push('s'),
            'ß' => result.push_str("ss"),
            'ţ' | 'ť' | 'ț' => result.push('t'),
            'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' | 'ǔ' => {
                result.push('u')
            }
            'ŵ' => result.push('w'),
            'ý' | 'ÿ' | 'ŷ' => result.push('y'),
            'ź' | 'ż' | 'ž' => result.push('z'),
            _ => result.push(ch),
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn section(title: &str, choices: Vec<Choice>) -> Section {
        Section {
            title: title.into(),
            choices,
        }
    }

    fn item(title: &str) -> Choice {
        Choice::new(title, IconName::Search)
    }

    #[test]
    fn announcements_count_visible_actions_without_group_headers() {
        let sections = [
            section("General", vec![item("New Chat"), item("Settings")]),
            section(
                "Workspace",
                vec![item("New UI").details(["Project"]).status("Offline")],
            ),
        ];
        let results = Results::filter(&sections, "new");
        assert_eq!(results.announcement(&sections, None), "2 results");
        assert_eq!(results.announcement(&sections, Some(0)), "New Chat, 1 of 2");
        assert_eq!(
            results.announcement(&sections, Some(1)),
            "New UI, Project · Offline, 2 of 2"
        );
        let empty = Results::filter(&sections, "absent");
        assert_eq!(empty.announcement(&sections, Some(0)), "0 results");
    }

    #[test]
    fn workspace_connection_status_is_separate_searchable_and_announced() {
        let choice = item("A very long title")
            .details(["Machine", "Project"])
            .status("Reconnect");
        assert_eq!(
            choice.description().as_deref(),
            Some("Machine · Project · Reconnect")
        );
        assert_eq!(choice.subtitle, "Machine · Project");
        let sections = [section("Disconnected Workspaces", vec![choice])];
        for term in ["Machine", "Project", "RECONNECT", "long title"] {
            assert_eq!(Results::filter(&sections, term).selected(0), Some(0));
        }
        assert_eq!(Results::filter(&sections, "Offline").selected(0), None);
    }

    #[test]
    fn activity_updates_only_the_original_workspace_and_preserves_search_selection() {
        let connection = || {
            desktop_core::Client::new("http://127.0.0.1", None)
                .unwrap()
                .connection_id()
        };
        let owner = connection();
        let replacement = connection();
        let mut sections = [section(
            "Results",
            vec![
                item("Settings"),
                item("Build").workspace(owner, "docs"),
                item("Build").workspace(replacement, "docs"),
                item("Build").workspace(owner, "tests"),
            ],
        )];
        let results = Results::filter(&sections, "build");
        let lookup = |route, id: &str| {
            if route == owner && id == "docs" {
                Glyph::Working
            } else {
                IconName::Search.into()
            }
        };
        for (i, choice) in sections[0].choices.iter_mut().enumerate() {
            assert_eq!(choice.refresh_workspace(&lookup), i == 1);
            assert!(!choice.refresh_workspace(&lookup));
            assert_eq!(matches!(choice.glyph, Glyph::Working), i == 1);
        }
        assert_eq!(results.selected(0), Some(1));
        assert!(matches!(
            results.items[0].choice(&sections).glyph,
            Glyph::Working
        ));
        assert!(sections[0].choices[1].refresh_workspace(&|_, _| IconName::Grid2x2.into()));
        assert_eq!(results.selected(1), Some(2));
    }

    #[test]
    fn filtering_fits_only_visible_headings_rows_and_separators() {
        let sections = [
            section(
                "Prawn",
                vec![item("Pin Workspace"), item("Archive Workspace")],
            ),
            section("General", vec![item("New Chat")]),
            section("Go to Workspace", vec![item("Research")]),
        ];
        for (query, height, indices) in [
            ("pin", 92., vec![0]),
            ("workspace", 178., vec![0, 1, 3]),
            ("", 240., vec![0, 1, 2, 3]),
            ("missing", 97., vec![]),
        ] {
            let results = Results::filter(&sections, query);
            assert_eq!(results.height(), height, "{query}");
            let targets: Vec<_> = (0..results.rows.len())
                .filter_map(|cursor| results.selected(cursor))
                .collect();
            assert_eq!(targets, indices, "{query}");
            assert_eq!(results.selected(indices.len()), None);
        }
    }

    #[test]
    fn search_preserves_catalog_order_and_matches_phrases_within_one_term() {
        let sections = [
            section("General", vec![item("Settings…").alias("Preferences")]),
            section(
                "Go to Workspace",
                vec![
                    item("Finish Café").details(["Atlas", "Remote"]),
                    item("Cafe\u{301}").details(["Cafe\u{301}", "Roadmap"]),
                ],
            ),
        ];
        assert_eq!(sections[1].choices[0].subtitle, "Atlas · Remote");
        assert_eq!(sections[1].choices[1].subtitle, "Roadmap");
        let search = |query: &str| {
            let results = Results::filter(&sections, query);
            (0..results.items.len())
                .filter_map(|cursor| results.selected(cursor))
                .collect::<Vec<_>>()
        };
        assert_eq!(search("  café "), [1, 2]);
        assert_eq!(search("PREFER"), [0]);
        assert_eq!(search("to work"), [1, 2]);
        assert_eq!(search("Atlas"), [1]);
        assert_eq!(search("MOTE"), [1]);
        assert_eq!(search("  "), [0, 1, 2]);
        assert!(search("Atlas Remote").is_empty());
        assert!(search("Finish Atlas").is_empty());
    }

    #[test]
    fn filtering_rebinds_shortcuts_to_original_actions_without_leaking_hidden_ones() {
        use crate::picker::shortcuts::Key;
        use gpui::Keystroke;
        let key = Keystroke::parse("cmd-b").unwrap();
        let shortcut = KeybindingKeystroke::from_keystroke(key.clone());
        let sections = [
            section("General", vec![item("New Chat")]),
            section(
                "View",
                vec![
                    item("Hide Sidebar")
                        .shortcut(Some(shortcut))
                        .alias("Toggle Sidebar"),
                ],
            ),
        ];
        let resolve = |query| {
            let results = Results::filter(&sections, query);
            Key::resolve(&key, results.shortcuts(&sections), true)
        };
        assert_eq!(resolve("toggle"), Some(Key::Select(1)));
        assert_eq!(resolve("new"), None);
        assert_eq!(resolve("absent"), None);
    }

    #[test]
    fn long_lists_center_keyboard_selection_and_clamp_at_both_edges() {
        let sections = [section("Results", (0..30).map(|_| item("Entry")).collect())];
        let results = Results::filter(&sections, "");
        assert_eq!(results.height(), 460.);
        for (cursor, row, offset) in [(0, 0, 0.), (15, 7, 14.5), (29, 13, 9.)] {
            let anchor = results.centered(cursor, 427.).unwrap();
            assert_eq!(anchor.item_ix, row);
            assert_eq!(anchor.offset_in_item, gpui::px(offset));
        }
        assert!(results.centered(30, 427.).is_none());
    }
}
