use crate::ScreenPane;
use desktop_core::segment;
use desktop_ui::{Toggle, column, icon, muted, row, run};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Selectable, Sizable,
    button::{Button, ButtonVariants},
    menu::{DropdownMenu, PopupMenuItem},
    slider::{Slider, SliderEvent, SliderState},
    spinner::Spinner,
};
use gpui_kit_assets::IconName as Icon;
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};

const SIZES: [&str; 12] = [
    "extra-small",
    "small",
    "medium",
    "large",
    "extra-large",
    "extra-extra-large",
    "extra-extra-extra-large",
    "accessibility-medium",
    "accessibility-large",
    "accessibility-extra-large",
    "accessibility-extra-extra-large",
    "accessibility-extra-extra-extra-large",
];
const FILTERS: [(&str, &str); 5] = [
    ("none", "None"),
    ("protanopia", "Red/Green (Protanopia)"),
    ("deuteranopia", "Green/Red (Deuteranopia)"),
    ("tritanopia", "Blue/Yellow (Tritanopia)"),
    ("grayscale", "Grayscale"),
];
const LOCATIONS: [(&str, &str); 5] = [
    ("none", "None"),
    ("apple", "Apple Park"),
    ("city-run", "City Run"),
    ("city-bicycle-ride", "City Bicycle Ride"),
    ("freeway-drive", "Freeway Drive"),
];

type Edit = (&'static str, Value);

#[derive(Default)]
struct Changes {
    confirmed: Value,
    sending: Option<Edit>,
    pending: VecDeque<Edit>,
}

impl Changes {
    fn current(&self, key: &str) -> &Value {
        self.pending
            .iter()
            .chain(self.sending.iter())
            .find(|(k, _)| *k == key)
            .map(|(_, v)| v)
            .unwrap_or(&self.confirmed[key])
    }

    fn queue(&mut self, key: &'static str, value: Value) {
        if self.confirmed[key].is_null() || *self.current(key) == value {
            return;
        }
        self.pending.retain(|(k, _)| *k != key);
        self.pending.push_back((key, value));
    }

    fn request(&mut self, udid: &str) -> Option<Value> {
        if self.sending.is_some() {
            return None;
        }
        while let Some((key, value)) = self.pending.pop_front() {
            if self.confirmed[key] != value {
                let body = json!({"udid":udid,(key):value});
                self.sending = Some((key, value));
                return Some(body);
            }
        }
        None
    }
}

#[derive(Default)]
pub(crate) struct Settings {
    edits: Changes,
    sliders: HashMap<&'static str, Entity<SliderState>>,
    task: Option<Task<()>>,
}

impl ScreenPane {
    pub(super) fn settings(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.preferred.clone() else {
            return;
        };
        self.suspend_input();
        self.menu = Some("Settings");
        if self.sim.settings.as_ref().is_some_and(|s| s.task.is_some()) {
            cx.notify();
            return;
        }
        let client = self.client.clone();
        let path = format!("/v1/simulators/settings?udid={}", segment(&id));
        let task = run(
            cx,
            async move { client.get::<Value>(&path).await },
            |p, result, cx| match result {
                Ok(value) => {
                    let Some(settings) = &mut p.sim.settings else {
                        return;
                    };
                    settings.task = None;
                    settings.edits.confirmed = value;
                    for key in ["contentSize", "liquidGlass", "volume"] {
                        settings.slider_state(key, cx);
                    }
                }
                Err(e) => {
                    if p.menu == Some("Settings") {
                        p.menu = None;
                    }
                    p.sim.settings = None;
                    p.alert = Some(super::message(&e));
                }
            },
        );
        self.sim.settings = Some(Settings {
            task: Some(task),
            ..Default::default()
        });
        cx.notify();
    }

    fn change(&mut self, key: &'static str, value: Value, cx: &mut Context<Self>) {
        let Some(settings) = &mut self.sim.settings else {
            return;
        };
        settings.edits.queue(key, value);
        self.apply_settings(cx);
        cx.notify();
    }

    fn apply_settings(&mut self, cx: &mut Context<Self>) {
        let (Some(settings), Some(id)) = (&mut self.sim.settings, &self.preferred) else {
            return;
        };
        let Some(body) = settings.edits.request(id) else {
            return;
        };
        let client = self.client.clone();
        settings.task = Some(run(
            cx,
            async move { client.post::<Value>("/v1/simulators/settings", &body).await },
            |p, result, cx| {
                let Some(settings) = &mut p.sim.settings else {
                    return;
                };
                settings.task = None;
                let Some((key, _)) = settings.edits.sending.take() else {
                    return;
                };
                match result {
                    Ok(value) => settings.edits.confirmed = value,
                    Err(error) => p.alert = Some(super::message(&error)),
                }
                if settings.sliders.contains_key(key) {
                    settings.slider_state(key, cx);
                }
                p.apply_settings(cx);
            },
        ));
    }

    pub(super) fn settings_menu(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(settings) = self
            .sim
            .settings
            .as_ref()
            .filter(|s| s.edits.confirmed.is_object())
        else {
            return vec![
                row()
                    .p_4()
                    .justify_center()
                    .child(Spinner::new())
                    .into_any_element(),
            ];
        };
        let mut groups = Vec::new();
        if let Some(appearance) = settings.edits.current("appearance").as_str() {
            let mut modes = row().p(px(2.)).rounded_md().bg(cx.theme().muted);
            for (value, label) in [("light", "Light"), ("dark", "Dark")] {
                modes =
                    modes.child(
                        Button::new(value)
                            .ghost()
                            .small()
                            .label(label)
                            .selected(appearance == value)
                            .on_click(cx.listener(move |p, _, _, cx| {
                                p.change("appearance", json!(value), cx)
                            })),
                    );
            }
            groups.push(setting_row("Appearance").child(modes).into_any_element());
        }
        settings.slider(
            "liquidGlass",
            "Liquid Glass",
            Icon::CircleDashed,
            Icon::Circle,
            cx,
            &mut groups,
        );
        settings.picker("colorFilter", "Color Filter", &FILTERS, cx, &mut groups);
        settings.slider(
            "contentSize",
            "Text Size",
            Icon::ALargeSmall,
            Icon::Type,
            cx,
            &mut groups,
        );
        let mut sections = Vec::new();
        section("", &mut sections, &mut groups, cx);
        for (key, label) in [
            ("reduceMotion", "Reduce Motion"),
            ("increaseContrast", "Increase Contrast"),
            ("showBorders", "Show Borders"),
            ("reduceTransparency", "Reduce Transparency"),
            ("voiceOver", "VoiceOver"),
        ] {
            if let Some(active) = settings.edits.current(key).as_bool() {
                groups.push(
                    setting_row(label)
                        .child(Toggle::new(
                            key,
                            label,
                            active,
                            cx.listener(move |p, next: &bool, _, cx| {
                                p.change(key, json!(next), cx)
                            }),
                        ))
                        .into_any_element(),
                );
            }
        }
        section("Accessibility", &mut sections, &mut groups, cx);
        settings.picker("location", "Location", &LOCATIONS, cx, &mut groups);
        section("", &mut sections, &mut groups, cx);
        settings.slider(
            "volume",
            "Volume",
            Icon::Volume,
            Icon::Volume2,
            cx,
            &mut groups,
        );
        for (key, title) in [("audioOutput", "Output"), ("audioInput", "Input")] {
            let routes = routes(&settings.edits.confirmed[format!("{key}s")]);
            settings.picker(key, title, &routes, cx, &mut groups);
        }
        section("Sound", &mut sections, &mut groups, cx);
        sections
    }
}

fn routes(devices: &Value) -> Vec<(&str, &str)> {
    let mut options = vec![("system", "System")];
    options.extend(devices.as_array().into_iter().flatten().filter_map(|d| {
        let uid = d["uid"].as_str()?;
        (uid != "system").then_some((uid, d["name"].as_str()?))
    }));
    options
}

fn setting_row(title: &'static str) -> Div {
    row()
        .w_full()
        .min_h(px(34.))
        .justify_between()
        .gap_2()
        .child(title)
}

fn section(
    heading: &'static str,
    sections: &mut Vec<AnyElement>,
    items: &mut Vec<AnyElement>,
    cx: &App,
) {
    if items.is_empty() {
        return;
    }
    sections.push(
        column()
            .flex_shrink_0()
            .p_1()
            .gap_1()
            .when(!heading.is_empty(), |group| {
                group.child(muted(heading, cx).px_1())
            })
            .child(
                column()
                    .px_2()
                    .py_1()
                    .gap_1()
                    .border_1()
                    .border_color(cx.theme().border)
                    .bg(cx.theme().background)
                    .rounded_lg()
                    .children(items.drain(..)),
            )
            .into_any_element(),
    );
}

impl Settings {
    fn slider_state(&mut self, key: &'static str, cx: &mut Context<ScreenPane>) {
        let Some((value, max)) = slider_position(key, self.edits.current(key)) else {
            return;
        };
        if self
            .sliders
            .get(key)
            .is_some_and(|s| s.read(cx).value().end() == value)
        {
            return;
        }
        let slider = cx.new(|_| {
            SliderState::new()
                .min(0.)
                .max(max)
                .step(1.)
                .default_value(value)
        });
        cx.subscribe(&slider, move |p, _, event, cx| {
            if let SliderEvent::Release(position) = event {
                p.change(key, slider_value(key, position.end()), cx);
            }
            cx.notify();
        })
        .detach();
        self.sliders.insert(key, slider);
    }

    fn slider(
        &self,
        key: &'static str,
        title: &'static str,
        low: Icon,
        high: Icon,
        cx: &App,
        items: &mut Vec<AnyElement>,
    ) {
        let Some(slider) = self.sliders.get(key) else {
            return;
        };
        let value = slider.read(cx).value().end().round() as usize;
        let label = if key == "contentSize" {
            SIZES[value.min(SIZES.len() - 1)].replace('-', " ")
        } else {
            format!("{value}%")
        };
        items.push(
            column()
                .gap_1()
                .child(
                    row()
                        .justify_between()
                        .child(title)
                        .child(muted(label, cx).min_w_0().truncate()),
                )
                .child(
                    row()
                        .gap_2()
                        .child(icon(low, 14.))
                        .child(div().flex_1().child(Slider::new(slider)))
                        .child(icon(high, 16.)),
                )
                .into_any_element(),
        );
    }

    fn picker(
        &self,
        key: &'static str,
        title: &'static str,
        choices: &[(&str, &str)],
        cx: &mut Context<ScreenPane>,
        items: &mut Vec<AnyElement>,
    ) {
        let Some(value) = self.edits.current(key).as_str() else {
            return;
        };
        let label = choices
            .iter()
            .find(|(id, _)| *id == value)
            .map_or("Unavailable Device", |(_, name)| *name);
        let options: Vec<_> = choices
            .iter()
            .map(|(id, name)| (id.to_string(), name.to_string(), *id == value))
            .collect();
        let weak = cx.weak_entity();
        let picker = Button::new(key)
            .small()
            .ghost()
            .dropdown_caret(true)
            .max_w(px(204.))
            .truncate()
            .label(label.to_owned())
            .dropdown_menu(move |mut menu, _, _| {
                for (id, label, checked) in &options {
                    let weak = weak.clone();
                    let next = json!(id);
                    menu = menu.item(
                        PopupMenuItem::new(label.clone())
                            .checked(*checked)
                            .on_click(move |_, _, cx| {
                                let _ = weak.update(cx, |p, cx| p.change(key, next.clone(), cx));
                            }),
                    );
                }
                menu.scrollable(true).max_h(px(320.))
            });
        items.push(setting_row(title).child(picker).into_any_element());
    }
}

fn slider_position(key: &str, value: &Value) -> Option<(f32, f32)> {
    match key {
        "contentSize" => Some((
            SIZES.iter().position(|&s| s == value)? as f32,
            (SIZES.len() - 1) as f32,
        )),
        "volume" => Some((value.as_f64()?.clamp(0., 100.).round() as f32, 100.)),
        "liquidGlass" => Some(((value.as_f64()?.clamp(0., 1.) * 100.).round() as f32, 100.)),
        _ => None,
    }
}

fn slider_value(key: &str, value: f32) -> Value {
    let n = value.round().clamp(0., 100.) as usize;
    match key {
        "contentSize" => json!(SIZES[n.min(SIZES.len() - 1)]),
        "liquidGlass" => json!(n as f64 / 100.),
        _ => json!(n),
    }
}

#[cfg(test)]
mod tests {
    use super::{Changes, SIZES, routes, slider_position, slider_value};
    use serde_json::json;

    #[test]
    fn changes_serialize_and_new_edits_survive_an_earlier_response() {
        let mut edits = Changes {
            confirmed: json!({"location":"none","volume":10}),
            ..Default::default()
        };
        edits.queue("volume", json!(70));
        assert_eq!(edits.request("A"), Some(json!({"udid":"A","volume":70})));
        edits.queue("location", json!("apple"));
        edits.queue("volume", json!(60));
        edits.queue("volume", json!(52));
        edits.queue("missing", json!(true));
        assert_eq!(edits.request("A"), None);
        assert_eq!(edits.current("volume"), 52);
        edits.sending = None;
        edits.confirmed = json!({"location":"none","volume":70});
        assert_eq!(
            edits.request("A"),
            Some(json!({"udid":"A","location":"apple"}))
        );
        edits.sending = None;
        assert_eq!(edits.request("A"), Some(json!({"udid":"A","volume":52})));
        assert!(edits.pending.is_empty());
    }

    #[test]
    fn all_slider_values_and_system_routes_round_trip() {
        for (index, size) in SIZES.iter().enumerate() {
            let p = slider_position("contentSize", &json!(size)).unwrap();
            assert_eq!(p, (index as f32, 11.));
            assert_eq!(slider_value("contentSize", p.0), *size);
        }
        assert_eq!(slider_value("liquidGlass", 64.4), json!(0.64));
        assert_eq!(slider_value("volume", 78.6), 79);
        assert_eq!(routes(&json!([])), vec![("system", "System")]);
    }
}
