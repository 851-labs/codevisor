use crate::{ScreenPane, view::named_item};
use desktop_core::segment;
use desktop_ui::{muted, run};
use gpui::{AnyElement, Context, IntoElement, Styled};
use gpui_component::spinner::Spinner;
use serde_json::{Value, json};

impl ScreenPane {
    pub(super) fn settings(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.preferred.clone() else {
            return;
        };
        let path = format!("/v1/simulators/settings?udid={}", segment(&id));
        let client = self.client.clone();
        self.menu = Some("Settings");
        self.sim.settings = None;
        run(
            cx,
            async move { client.get::<Value>(&path).await },
            move |p, result, _| {
                if p.preferred.as_ref() != Some(&id) {
                    return;
                }
                match result {
                    Ok(value) => p.sim.settings = Some(value),
                    Err(e) => {
                        p.menu = None;
                        p.alert = Some(e.to_string());
                    }
                }
            },
        )
        .detach();
        cx.notify();
    }
    pub(super) fn settings_menu(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(settings) = self.sim.settings.as_ref() else {
            return vec![Spinner::new().into_any_element()];
        };
        let mut items = vec![];
        for (key, label) in [
            ("appearance", "Dark Appearance"),
            ("increaseContrast", "Increase Contrast"),
            ("reduceMotion", "Reduce Motion"),
            ("showBorders", "Show Borders"),
            ("reduceTransparency", "Reduce Transparency"),
            ("voiceOver", "VoiceOver"),
        ] {
            let Some(value) = settings.get(key) else {
                continue;
            };
            let active = value == true || value == "dark";
            let next = if key == "appearance" {
                json!(if active { "light" } else { "dark" })
            } else {
                json!(!active)
            };
            items.push(change(cx, key, label.into(), next, active));
        }
        for (key, heading, options) in [
            (
                "location",
                "Location",
                &[
                    "none",
                    "apple",
                    "city-run",
                    "city-bicycle-ride",
                    "freeway-drive",
                ][..],
            ),
            (
                "colorFilter",
                "Color Filter",
                &[
                    "none",
                    "protanopia",
                    "deuteranopia",
                    "tritanopia",
                    "grayscale",
                ][..],
            ),
            (
                "contentSize",
                "Text Size",
                &[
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
                ][..],
            ),
        ] {
            if settings.get(key).is_none() {
                continue;
            }
            items.push(muted(heading, cx).p_2().into_any_element());
            for &option in options {
                let mut label = option.replace('-', " ");
                label[..1].make_ascii_uppercase();
                items.push(setting(cx, key, label, json!(option), settings));
            }
        }
        for (key, heading, maximum) in [
            ("volume", "Volume", 100.),
            ("liquidGlass", "Liquid Glass", 1.),
        ] {
            if settings.get(key).is_none() {
                continue;
            }
            items.push(muted(heading, cx).p_2().into_any_element());
            for percentage in [0, 25, 50, 75, 100] {
                let number = percentage as f64 * maximum / 100.;
                items.push(setting(
                    cx,
                    key,
                    format!("{percentage}%"),
                    json!(number),
                    settings,
                ));
            }
        }
        for (key, heading) in [
            ("audioOutput", "Audio Output"),
            ("audioInput", "Audio Input"),
        ] {
            let Some(devices) = settings[format!("{key}s")].as_array() else {
                continue;
            };
            if devices.is_empty() {
                continue;
            }
            items.push(muted(heading, cx).p_2().into_any_element());
            for d in devices {
                if let (Some(name), Some(uid)) = (d["name"].as_str(), d["uid"].as_str()) {
                    items.push(setting(cx, key, name.to_owned(), json!(uid), settings));
                }
            }
        }
        items
    }
}
fn setting(
    cx: &mut Context<ScreenPane>,
    key: &'static str,
    label: String,
    next: Value,
    settings: &Value,
) -> AnyElement {
    let current = &settings[key];
    let active = current == &next || (next.is_number() && next.as_f64() == current.as_f64());
    change(cx, key, label, next, active)
}

fn change(
    cx: &mut Context<ScreenPane>,
    key: &'static str,
    label: String,
    next: Value,
    active: bool,
) -> AnyElement {
    let label = if active {
        format!("✓ {label}")
    } else {
        label
    };
    named_item(
        cx,
        format!("{key}-{next}").into(),
        label.into(),
        move |p, _, cx| {
            p.perform(
                "/v1/simulators/settings",
                json!({"udid":p.preferred,(key):next}),
                "Applying…",
                cx,
            );
        },
    )
}
