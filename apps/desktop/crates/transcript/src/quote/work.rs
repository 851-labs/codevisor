use super::{Highlight, Placement, Quote, ROW_LIMIT};
use crate::{
    TranscriptPane,
    markdown::Documents,
    model::{Content, Key, Turn},
    rows::{Kind, Line, Row, WorkLocation},
};
use gpui::Context;
use std::{collections::HashSet, sync::Arc};

fn could_render(source: &str, quote: &str) -> bool {
    if source.contains('&') && source.contains(';') {
        return true;
    }
    let mut source = source.chars();
    quote
        .chars()
        .filter(|ch| ch.is_alphabetic())
        .all(|letter| source.any(|ch| ch == letter))
}

impl Quote {
    fn candidates<'a>(
        &'a self,
        turn: &'a Arc<Turn>,
        lines: &'a [Line],
    ) -> impl Iterator<Item = &'a Key> {
        let visible: HashSet<_> = lines
            .iter()
            .filter_map(Line::message)
            .filter_map(|row| {
                if let Kind::Block(key) = &row.kind
                    && Arc::ptr_eq(&row.turn, turn)
                {
                    return Some(key);
                }
                None
            })
            .collect();
        let response = turn.response().map(|(key, _)| key);
        turn.blocks
            .iter()
            .rev()
            .filter_map(move |(key, block)| {
                let Content::Text(message) = &block.content else {
                    return None;
                };
                (Some(key) != response
                    && !visible.contains(key)
                    && could_render(&message.text, &self.text))
                .then_some(key)
            })
            .take(ROW_LIMIT)
    }

    pub(super) fn hidden_work(
        &self,
        turn: &Arc<Turn>,
        lines: &[Line],
        documents: &mut Documents,
        cx: &mut Context<TranscriptPane>,
    ) -> Option<Placement> {
        for key in self.candidates(turn, lines) {
            let Some(location) = WorkLocation::block(turn, key) else {
                continue;
            };
            let row = Row {
                id: location.row_id.clone(),
                timeline: None,
                earlier_history: None,
                turn: turn.clone(),
                kind: Kind::Block(key.clone()),
                gap: 0.,
                depth: 0,
            };
            let Some(rendered) = documents.rendered(&row, cx) else {
                return Some(Placement::Parsing(row.id));
            };
            if let Some(hit) = Highlight::find(&row.id, rendered.as_str(), &self.text)
                .or_else(|| self.source_range(&row, &rendered))
            {
                return Some(Placement::Expand(location, hit));
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        api::Item,
        markdown::quote,
        model::History,
        rows::{Disclosure, timeline},
        tests::patch,
    };

    #[test]
    fn a_quote_from_earlier_work_reopens_only_its_own_section() {
        let mut turn = Turn::new(Item {
            id: "turn".into(),
            role: "assistant".into(),
            text_position: Some(10),
            text: "Final answer".into(),
            ..Item::default()
        });
        for (index, text) in ["An ear**lier** step", "next", "more", "done"]
            .into_iter()
            .enumerate()
        {
            let position = index as u64 + 1;
            let payload = patch(
                &position.to_string(),
                position,
                text,
                0,
                text.encode_utf16().count() as u64,
            );
            turn.live(position, &payload).unwrap();
        }
        let history = History {
            turns: vec![Arc::new(turn)],
            ..History::default()
        };
        let mut disclosure = Disclosure::default();
        let lines = timeline(&history, &disclosure);
        let turn = &history.turns[0];
        let request = Quote::parse(&quote("assistant", "turn", "earlier step")).unwrap();
        let key = request.candidates(turn, &lines).next().unwrap();
        assert_eq!(key.0, 1);
        let row = WorkLocation::block(turn, key)
            .unwrap()
            .expand(&mut disclosure);
        assert_eq!(disclosure.sections.len(), 1);
        assert!(disclosure.tools.contains("turn:planning:history"));
        let expanded = timeline(&history, &disclosure);
        assert!(expanded.iter().any(|line| line.id() == row));
        assert!(request.candidates(turn, &expanded).next().is_none());
        let rendered = crate::find_index::plain_text("An ear**lier** step");
        let hit = Highlight::find(&row, &rendered, &request.text).unwrap();
        assert_eq!(hit.range, 3..15);
    }

    #[test]
    fn hidden_work_prefilter_defers_entities_and_punctuation_to_the_rendered_text() {
        assert!(could_render("caf&eacute;", "café"));
        assert!(could_render("1. title", "1. title"));
        assert!(could_render("a [li](url)nk", "link"));
        assert!(!could_render("an unrelated update", "earlier step"));
    }
}
