use gpui::{Bounds, Point, Size, point, size};
use serde::Deserialize;

pub(super) type Rect = Bounds<f32>;

#[derive(Clone, Copy, Default, Deserialize)]
pub(super) struct Insets {
    #[serde(rename = "leftWidth")]
    pub left: f32,
    #[serde(rename = "topHeight")]
    pub top: f32,
    #[serde(rename = "rightWidth")]
    pub right: f32,
    #[serde(rename = "bottomHeight")]
    pub bottom: f32,
}

impl Insets {
    pub fn all(value: f32) -> Self {
        Self {
            left: value,
            top: value,
            right: value,
            bottom: value,
        }
    }

    fn frame(self, screen: Size<f32>) -> Rect {
        Rect::new(
            Point::default(),
            size(
                screen.width + self.left + self.right,
                screen.height + self.top + self.bottom,
            ),
        )
    }

    fn valid(self) -> bool {
        [self.left, self.right, self.top, self.bottom]
            .into_iter()
            .all(|v| (0.0..=512.0).contains(&v))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Definition {
    pub images: Images,
    inputs: Option<Vec<Input>>,
    resize_rects: Option<Vec<ResizeRect>>,
    paths: Option<Paths>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(super) struct Images {
    pub composite: Option<String>,
    pub top_left: Option<String>,
    pub top: Option<String>,
    pub top_right: Option<String>,
    pub right: Option<String>,
    pub bottom_right: Option<String>,
    pub bottom: Option<String>,
    pub bottom_left: Option<String>,
    pub left: Option<String>,
    sizing: Option<Insets>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Paths {
    simple_outside_border: Option<Border>,
}

#[derive(Deserialize)]
struct Border {
    #[serde(rename = "cornerRadiusX")]
    radius: Option<f32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResizeRect {
    #[serde(rename = "type")]
    corner: String,
    center_point: Point<f32>,
    size: Size<f32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Input {
    pub name: String,
    pub accessibility_title: Option<String>,
    pub image: Option<String>,
    pub image_down: Option<String>,
    pub on_top: Option<bool>,
    pub usage_page: Option<u32>,
    pub usage: Option<u32>,
    anchor: String,
    align: Option<String>,
    offsets: Offsets,
}

#[derive(Deserialize)]
struct Offsets {
    normal: Point<f32>,
    rollover: Option<Point<f32>>,
}

pub(super) struct Layout {
    pub canvas: Size<f32>,
    pub bezel: Rect,
    pub screen: Rect,
    pub radius: f32,
    pub buttons: Vec<Button>,
}

pub(super) struct Button {
    pub index: usize,
    pub normal: Rect,
    pub rollover: Rect,
    pub turned: bool,
}

impl Layout {
    pub fn bare(screen: Size<f32>, radius: f32) -> Self {
        let inset = 6.;
        let bezel = Insets::all(inset).frame(screen);
        Self {
            canvas: bezel.size,
            bezel,
            screen: bezel.inset(inset),
            radius: radius + inset,
            buttons: Vec::new(),
        }
    }
}

impl Definition {
    pub fn inputs(&self) -> &[Input] {
        self.inputs.as_deref().unwrap_or_default()
    }

    pub fn image_names(&self) -> impl Iterator<Item = &String> {
        let images = &self.images;
        [
            &images.composite,
            &images.top_left,
            &images.top,
            &images.top_right,
            &images.right,
            &images.bottom_right,
            &images.bottom,
            &images.bottom_left,
            &images.left,
        ]
        .into_iter()
        .flatten()
        .chain(
            self.inputs()
                .iter()
                .filter_map(|input| input.image.as_ref()),
        )
        .chain(
            self.inputs()
                .iter()
                .filter_map(|input| input.image_down.as_ref()),
        )
    }

    pub fn layout(
        &self,
        screen: Size<f32>,
        margins: Insets,
        image_size: impl Fn(&str) -> Option<Size<f32>>,
    ) -> Layout {
        let sizing = self
            .images
            .sizing
            .filter(|s| s.valid())
            .unwrap_or(Insets::all(18.));
        let bezel = sizing.frame(screen);
        let device = Rect::from_corners(
            point(margins.left, margins.top),
            point(
                bezel.right() - margins.right,
                bezel.bottom() - margins.bottom,
            ),
        );
        let mut buttons = Vec::new();
        let mut canvas = bezel;
        for (index, input) in self.inputs().iter().enumerate() {
            let Some(dimensions) = input.image.as_deref().and_then(&image_size) else {
                continue;
            };
            let Some(button) = input.button(index, device, dimensions) else {
                continue;
            };
            canvas = canvas.union(&button.normal).union(&button.rollover);
            buttons.push(button);
        }
        for button in &mut buttons {
            button.normal.origin -= canvas.origin;
            button.rollover.origin -= canvas.origin;
        }
        Layout {
            canvas: canvas.size,
            bezel: bezel - canvas.origin,
            screen: Rect::new(point(sizing.left, sizing.top) - canvas.origin, screen),
            radius: self.radius().unwrap_or(60.),
            buttons,
        }
    }

    fn radius(&self) -> Option<f32> {
        self.paths
            .as_ref()?
            .simple_outside_border
            .as_ref()?
            .radius
            .filter(|r| (0.0..=512.0).contains(r))
    }

    pub fn caps(&self) -> Option<Insets> {
        let rects = self.resize_rects.as_ref()?;
        if rects.is_empty() {
            return None;
        }
        let mut caps = Insets::all(self.radius().unwrap_or_default() * 1.6);
        for rect in rects {
            let (x, y) = match rect.corner.as_str() {
                "upperLeft" => (&mut caps.left, &mut caps.top),
                "upperRight" => (&mut caps.right, &mut caps.top),
                "lowerLeft" => (&mut caps.left, &mut caps.bottom),
                "lowerRight" => (&mut caps.right, &mut caps.bottom),
                _ => continue,
            };
            *x = x.max(rect.center_point.x.abs() + rect.size.width / 2.);
            *y = y.max(rect.center_point.y.abs() + rect.size.height / 2.);
        }
        Some(caps)
    }
}

impl Input {
    fn button(&self, index: usize, device: Rect, dimensions: Size<f32>) -> Option<Button> {
        let horizontal = matches!(self.anchor.as_str(), "top" | "bottom");
        let turned = if horizontal {
            dimensions.height > dimensions.width
        } else {
            dimensions.width > dimensions.height
        };
        let dimensions = rotated_size(dimensions, u8::from(turned));
        let normal = self.place(self.offsets.normal, device, dimensions);
        let rollover = self
            .offsets
            .rollover
            .map_or(normal, |offset| self.place(offset, device, dimensions));
        let bounds = device.dilate(96.);
        if self.name.is_empty()
            || self.name.len() > 128
            || ![normal, rollover]
                .iter()
                .all(|rect| bounds.contains(&rect.origin) && bounds.contains(&rect.bottom_right()))
        {
            return None;
        }
        let reach = 3.;
        let inward = match self.anchor.as_str() {
            "top" => point(0., (device.top() - normal.top() - reach).max(0.)),
            "bottom" => point(0., (device.bottom() - normal.bottom() + reach).min(0.)),
            "right" => point((device.right() - normal.right() + reach).min(0.), 0.),
            _ => point((device.left() - normal.left() - reach).max(0.), 0.),
        };
        Some(Button {
            index,
            normal: normal + inward,
            rollover: rollover + inward,
            turned,
        })
    }

    fn place(&self, offset: Point<f32>, device: Rect, dimensions: Size<f32>) -> Rect {
        let aligned = if self.align.as_deref() == Some("trailing") {
            device.bottom_right() - point(dimensions.width, dimensions.height)
        } else {
            device.origin
        };
        let origin = match self.anchor.as_str() {
            "right" => point(device.right(), aligned.y),
            "top" => point(aligned.x, device.top() - dimensions.height),
            "bottom" => point(aligned.x, device.bottom()),
            _ => point(device.left() - dimensions.width, aligned.y),
        };
        Rect::new(origin + offset, dimensions)
    }
}

pub(super) fn rotated_size(dimensions: Size<f32>, turns: u8) -> Size<f32> {
    if turns % 2 == 1 {
        size(dimensions.height, dimensions.width)
    } else {
        dimensions
    }
}

pub(super) fn rotate(rect: Rect, canvas: Size<f32>, turns: u8) -> Rect {
    let origin = match turns % 4 {
        1 => point(canvas.height - rect.bottom(), rect.left()),
        2 => point(canvas.width - rect.right(), canvas.height - rect.bottom()),
        3 => point(rect.top(), canvas.width - rect.right()),
        _ => rect.origin,
    };
    Rect::new(origin, rotated_size(rect.size, turns))
}
