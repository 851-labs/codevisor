mod picker;

pub(crate) use picker::Picker;

use serde::{Deserialize, Serialize};

const AUTO: &str = "auto";
const NONE: &str = "none";

#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Mascot {
    color: String,
    hat: String,
    #[serde(default = "auto")]
    hat_color: String,
    eyewear: String,
    #[serde(default = "auto")]
    eyewear_color: String,
}

fn auto() -> String {
    AUTO.into()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Options {
    colors: Vec<Color>,
    hats: Vec<Item>,
    eyewear: Vec<Item>,
    next_bot_mascot: Mascot,
}

#[derive(Deserialize)]
struct Color {
    id: String,
    title: String,
    gradient: Vec<String>,
    accent: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    title: String,
    #[serde(default)]
    has_auto: bool,
    #[serde(default)]
    swatches: Vec<Swatch>,
}

#[derive(Deserialize)]
struct Swatch {
    id: String,
    title: String,
    hex: String,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Part {
    Hat,
    Eyewear,
}

impl Part {
    fn worn(self, mascot: &Mascot) -> &str {
        match self {
            Self::Hat => &mascot.hat,
            Self::Eyewear => &mascot.eyewear,
        }
    }

    fn tint(self, mascot: &Mascot) -> &str {
        match self {
            Self::Hat => &mascot.hat_color,
            Self::Eyewear => &mascot.eyewear_color,
        }
    }

    fn color(self, mascot: &mut Mascot, value: String) {
        match self {
            Self::Hat => mascot.hat_color = value,
            Self::Eyewear => mascot.eyewear_color = value,
        }
    }

    fn wear(self, mascot: &Mascot, item: Option<&Item>) -> Mascot {
        let mut next = mascot.clone();
        let id = item.map_or(NONE, |item| item.id.as_str());
        match self {
            Self::Hat => next.hat = id.into(),
            Self::Eyewear => next.eyewear = id.into(),
        }
        let color = self.tint(mascot);
        if !item.is_some_and(|item| item.swatches.iter().any(|swatch| swatch.id == color)) {
            self.color(&mut next, auto());
        }
        next
    }
}

impl Options {
    pub fn starting_look(&self, saved: Option<&Mascot>) -> Mascot {
        let Some(saved) = saved else {
            return self.next_bot_mascot.clone();
        };
        let mut look = saved.clone();
        if self.color(&look).is_none() {
            // The default color for a retired option in the bundled Swift catalog.
            look.color = self
                .colors
                .iter()
                .find(|c| c.id == "sunny")
                .map_or_else(|| self.next_bot_mascot.color.clone(), |c| c.id.clone());
        }
        for part in [Part::Hat, Part::Eyewear] {
            look = part.wear(&look, self.selected(&look, part));
        }
        look
    }

    fn items(&self, part: Part) -> &[Item] {
        match part {
            Part::Hat => &self.hats,
            Part::Eyewear => &self.eyewear,
        }
    }

    fn selected(&self, mascot: &Mascot, part: Part) -> Option<&Item> {
        self.items(part)
            .iter()
            .find(|item| item.id == part.worn(mascot))
    }

    fn color(&self, mascot: &Mascot) -> Option<&Color> {
        self.colors.iter().find(|color| color.id == mascot.color)
    }
}

impl Item {
    fn shown_tint<'a>(&'a self, tint: &'a str) -> &'a str {
        if tint == AUTO && !self.has_auto {
            return self.swatches.first().map_or(tint, |choice| &choice.id);
        }
        tint
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_retired_accessory_does_not_erase_a_valid_choice_in_another_category() {
        let catalog: Options = serde_json::from_value(json!({
            "colors":[{"id":"sunny","title":"Sunny","gradient":["#FFE27A","#FFB938"]}],
            "hats":[],
            "eyewear":[{"id":"goggles","title":"Goggles",
                "swatches":[{"id":"red","title":"Red","hex":"#FF0000"}]}],
            "nextBotMascot":{"color":"sunny","hat":"none","eyewear":"none"}
        }))
        .unwrap();
        let saved = serde_json::from_value(json!({
            "color":"gone","hat":"retired","hatColor":"red","eyewear":"goggles","eyewearColor":"red"
        }))
        .unwrap();
        let drawable = catalog.starting_look(Some(&saved));
        assert_eq!(
            serde_json::to_value(drawable).unwrap(),
            json!({
                "color":"sunny","hat":"none","hatColor":"auto","eyewear":"goggles","eyewearColor":"red"
            })
        );
    }

    #[test]
    fn changing_headwear_preserves_compatible_paint_and_falls_back_to_auto_otherwise() {
        let hat: Item = serde_json::from_value(json!({"id":"cap","title":"Cap","swatches":[
            {"id":"navy","title":"Navy","hex":"#000077"},{"id":"red","title":"Red","hex":"#FF0000"}
        ]}))
        .unwrap();
        let mut look: Mascot = serde_json::from_value(json!({
            "color":"mint","hat":"beanie","hatColor":"red","eyewear":"none"
        }))
        .unwrap();
        assert_eq!(Part::Hat.wear(&look, Some(&hat)).hat_color, "red");
        look.hat_color = "green".into();
        let next = Part::Hat.wear(&look, Some(&hat));
        assert_eq!(next.hat_color, "auto");
        assert_eq!(hat.shown_tint(&next.hat_color), "navy");
    }
}
