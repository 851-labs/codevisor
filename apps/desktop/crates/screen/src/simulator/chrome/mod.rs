mod artwork;
mod layout;
#[cfg(test)]
mod tests;

use super::DeviceState;
use crate::session::{render_image, turned_image};
use artwork::{Artwork, Assets};
use desktop_core::{Client, segment};
use gpui::{RenderImage, Size, size};
use image::imageops;
use layout::{Definition, Layout, Rect, rotate, rotated_size};
use serde::Deserialize;
use std::{
    collections::{BTreeSet, HashMap},
    sync::Arc,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeviceType {
    identifier: String,
    chrome_identifier: Option<String>,
    displays: Vec<Screen>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Screen {
    name: String,
    width: f32,
    height: f32,
    scale: f32,
    corner_radii: Vec<f32>,
    chrome_identifier: Option<String>,
    mask: Option<String>,
    has_digitizer: bool,
}

#[derive(Deserialize)]
struct Response {
    identifier: String,
    definition: Definition,
    images: HashMap<String, String>,
}

struct Chrome {
    definition: Definition,
    art: Assets,
}

pub(super) struct Profile {
    faces: Vec<Arc<Face>>,
}

pub(crate) struct Face {
    pub name: String,
    digitizer: bool,
    pub canvas: Size<f32>,
    pub bezel: Rect,
    pub outline: Rect,
    pub screen: Rect,
    pub outer_radius: f32,
    pub radius: f32,
    pub frame: Option<Arc<RenderImage>>,
    pub cutout: Option<Arc<RenderImage>>,
    pub buttons: Vec<HardwareButton>,
}

pub(crate) struct HardwareButton {
    pub name: String,
    pub label: String,
    pub normal: Rect,
    pub rollover: Rect,
    pub on_top: bool,
    pub image: Arc<RenderImage>,
    pub pressed: Option<Arc<RenderImage>>,
}

impl Profile {
    pub async fn load(client: Client, id: String) -> anyhow::Result<Self> {
        let path = format!("/v1/simulators/device-type?identifier={}", segment(&id));
        let mut detail: DeviceType = client.get(&path).await?;
        anyhow::ensure!(detail.identifier == id, "Unexpected simulator device type.");
        detail.displays.retain(|d| d.points().is_some());
        let ids: BTreeSet<_> = detail
            .displays
            .iter()
            .filter_map(|d| {
                d.chrome_identifier
                    .as_ref()
                    .or(detail.chrome_identifier.as_ref())
            })
            .collect();
        let mut chromes = HashMap::new();
        for id in ids {
            let path = format!("/v1/simulators/chrome?identifier={}", segment(id));
            if let Ok(response) = client.get::<Response>(&path).await
                && response.identifier == *id
            {
                chromes.insert(id.clone(), response);
            }
        }
        Ok(tokio::task::spawn_blocking(move || Self::build(detail, chromes)).await?)
    }

    fn build(detail: DeviceType, responses: HashMap<String, Response>) -> Self {
        let assets: HashMap<_, _> = responses
            .into_iter()
            .map(|(id, response)| {
                (
                    id,
                    Chrome {
                        art: Assets::decode(&response.definition, response.images),
                        definition: response.definition,
                    },
                )
            })
            .collect();
        let faces = detail
            .displays
            .into_iter()
            .filter_map(|screen| {
                let chrome = screen
                    .chrome_identifier
                    .as_ref()
                    .or(detail.chrome_identifier.as_ref())
                    .and_then(|id| assets.get(id));
                Some(Arc::new(screen.face(chrome)?))
            })
            .collect();
        Self { faces }
    }

    pub fn current(&self, state: &DeviceState) -> Option<&Arc<Face>> {
        self.faces
            .iter()
            .find(|face| Some(&face.name) == state.display.as_ref())
            .or_else(|| self.faces.first())
    }

    pub fn fold_size(&self, state: &DeviceState) -> Option<Size<f32>> {
        if state.postures.is_empty() {
            return None;
        }
        let mut touchscreens = self.faces.iter().filter(|d| d.digitizer);
        let cover = touchscreens.clone().find(|d| d.name == "primary")?;
        let inner = touchscreens.find(|d| d.name != "primary")?;
        let mounted = |d: &Face| rotated_size(d.canvas, state.mount(&d.name));
        Some(rotated_size(
            mounted(cover).max(&mounted(inner)),
            state.held() as u8,
        ))
    }
}

impl Screen {
    fn points(&self) -> Option<Size<f32>> {
        let points = size(self.width / self.scale, self.height / self.scale);
        let range = 1.0..=8192.0;
        (self.scale > 0. && range.contains(&points.width) && range.contains(&points.height))
            .then_some(points)
    }

    fn face(&self, chrome: Option<&Chrome>) -> Option<Face> {
        let points = self.points()?;
        let radius = self
            .corner_radii
            .iter()
            .copied()
            .fold(0., f32::max)
            .min(points.width.min(points.height) / 2.);
        let mut face = match chrome {
            Some(chrome) => chrome.face(points, radius),
            None => Face::bare(points, radius),
        };
        face.digitizer = self.has_digitizer;
        face.name.clone_from(&self.name);
        face.cutout = self
            .mask
            .as_deref()
            .and_then(|data| Artwork::decode(data, Some(points), &mut 8_000_000))
            .and_then(|mask| mask.cutout(&face))
            .map(render_image);
        Some(face)
    }
}

impl Chrome {
    fn face(&self, points: Size<f32>, radius: f32) -> Face {
        let margins = self
            .art
            .image(&self.definition.images.composite)
            .map(Artwork::margins)
            .unwrap_or_default();
        let layout = self
            .definition
            .layout(points, margins, |name| self.art.dimensions(name));
        let frame = self.art.bezel(&self.definition, layout.bezel.size);
        let outline = frame
            .as_ref()
            .and_then(|image| artwork::opaque_bounds(image, layout.bezel))
            .unwrap_or(layout.bezel);
        let buttons = layout
            .buttons
            .iter()
            .filter_map(|button| {
                let input = &self.definition.inputs()[button.index];
                let image = |id| {
                    let pixels = &self.art.image(id)?.pixels;
                    Some(render_image(if button.turned {
                        imageops::rotate270(pixels)
                    } else {
                        pixels.clone()
                    }))
                };
                let name = match (input.usage_page, input.usage) {
                    (Some(page), Some(code)) if !known_button(&input.name) => {
                        format!("hid:{page}:{code}")
                    }
                    _ => input.name.clone(),
                };
                Some(HardwareButton {
                    name,
                    label: input
                        .accessibility_title
                        .clone()
                        .unwrap_or_else(|| input.name.replace('-', " ")),
                    normal: button.normal,
                    rollover: button.rollover,
                    on_top: input.on_top.unwrap_or(false),
                    image: image(&input.image)?,
                    pressed: image(&input.image_down),
                })
            })
            .collect();
        Face {
            frame: frame.map(render_image),
            outline,
            buttons,
            ..Face::from_layout(layout, radius)
        }
    }
}

fn known_button(name: &str) -> bool {
    matches!(
        name,
        "home"
            | "power"
            | "lock"
            | "siri"
            | "volume-up"
            | "volume-down"
            | "action"
            | "mute"
            | "play-pause"
            | "digital-crown"
            | "side-button"
            | "left-side-button"
            | "menu"
    ) || name.starts_with("hid:")
}

impl Face {
    pub fn bare(points: Size<f32>, radius: f32) -> Self {
        Self::from_layout(Layout::bare(points, radius), radius)
    }

    fn from_layout(layout: Layout, radius: f32) -> Self {
        Self {
            name: String::new(),
            digitizer: false,
            canvas: layout.canvas,
            screen: layout.screen,
            bezel: layout.bezel,
            outline: layout.bezel,
            outer_radius: layout.radius,
            radius,
            frame: None,
            cutout: None,
            buttons: Vec::new(),
        }
    }

    pub fn turned(self: &Arc<Self>, turns: u8) -> Arc<Self> {
        if turns == 0 {
            return self.clone();
        }
        let turn = |rect| rotate(rect, self.canvas, turns);
        let bitmap = |image: &Arc<RenderImage>| turned_image(image, turns);
        let buttons = self
            .buttons
            .iter()
            .map(|button| HardwareButton {
                name: button.name.clone(),
                label: button.label.clone(),
                normal: turn(button.normal),
                rollover: turn(button.rollover),
                on_top: button.on_top,
                image: bitmap(&button.image),
                pressed: button.pressed.as_ref().map(bitmap),
            })
            .collect();
        Arc::new(Self {
            name: self.name.clone(),
            digitizer: self.digitizer,
            canvas: rotated_size(self.canvas, turns),
            bezel: turn(self.bezel),
            outline: turn(self.outline),
            screen: turn(self.screen),
            outer_radius: self.outer_radius,
            radius: self.radius,
            buttons,
            frame: self.frame.as_ref().map(bitmap),
            cutout: self.cutout.as_ref().map(bitmap),
        })
    }
}
