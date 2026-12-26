use gpui::App;

#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Dimensions {
    pub launch_width: f32,
    pub launch_heading: f32,
    pub launch_heading_gap: f32,
    pub composer_radius: f32,
    pub composer_padding: f32,
    pub composer_gap: f32,
    pub dock_top: f32,
    pub panel_button: f32,
    pub panel_symbol: u8,
    pub mode_width: f32,
}

impl gpui::Global for Dimensions {}

pub fn dimensions(cx: &App) -> Dimensions {
    *cx.global::<Dimensions>()
}

impl Dimensions {
    pub fn valid(&self) -> bool {
        (320.0..=1280.0).contains(&self.launch_width)
            && (12.0..=40.0).contains(&self.launch_heading)
            && (0.0..=64.0).contains(&self.launch_heading_gap)
            && (0.0..=48.0).contains(&self.composer_radius)
            && (4.0..=32.0).contains(&self.composer_padding)
            && (0.0..=32.0).contains(&self.composer_gap)
            && (0.0..=80.0).contains(&self.dock_top)
            && (28.0..=44.0).contains(&self.panel_button)
            && (10..=22).contains(&self.panel_symbol)
            && (90.0..=140.0).contains(&self.mode_width)
    }
}
