pub(super) const WIDTH: f32 = 680.;
pub(super) const INSET: f32 = 20.;
pub(super) const SEPARATOR: f32 = 1.;
pub(super) const TILE_GAP: f32 = 12.;
pub(super) const DISC: f32 = 24.;
pub(super) const RING: f32 = 32.;
pub(super) const CELL: f32 = DISC * 1.4;
pub(super) const GAP: f32 = 6.;

const ICON_RAIL: f32 = 56.;
const MIN_LABELED_SIDEBAR: f32 = 128.;
const MIN_TILE: f32 = 76.;

pub(super) fn height(viewport_height: f32) -> f32 {
    (viewport_height - 88.).clamp(260., 560.)
}

pub(super) struct Layout {
    pub(super) height: f32,
    pub(super) sidebar: f32,
    pub(super) content: f32,
    pub(super) preview: f32,
}

impl Layout {
    pub(super) fn for_viewport(viewport_width: f32, viewport_height: f32) -> Self {
        let height = height(viewport_height);
        let width = (viewport_width - 44.).clamp(220., WIDTH);
        let sidebar = (width * 0.34).min(190.);
        let sidebar = if sidebar < MIN_LABELED_SIDEBAR {
            ICON_RAIL
        } else {
            sidebar
        };
        let content = width - sidebar - SEPARATOR - 2. * INSET;
        Self {
            height,
            sidebar,
            content,
            preview: 180_f32.min(height * 0.34).min(content),
        }
    }

    pub(super) fn show_labels(&self) -> bool {
        self.sidebar != ICON_RAIL
    }
}

pub(super) fn tile_side(width: f32) -> f32 {
    let columns = ((width + TILE_GAP) / (MIN_TILE + TILE_GAP)).floor().max(1.);
    ((width + TILE_GAP) / columns).floor() - TILE_GAP
}

pub(super) fn balanced(count: usize, width: f32) -> usize {
    let fitting = (((width + GAP) / (CELL + GAP)) as usize).max(1);
    count.div_ceil(count.div_ceil(fitting).max(1)).max(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn height_reserves_window_space_between_the_minimum_and_full_size() {
        assert_eq!(height(300.), 260.);
        assert_eq!(height(349.), 261.);
        assert_eq!(height(647.), 559.);
        assert_eq!(height(800.), 560.);
    }

    #[test]
    fn full_size_places_five_accessories_below_the_portrait() {
        let layout = Layout::for_viewport(1024., 768.);
        assert!(layout.show_labels());
        assert_eq!(layout.sidebar, 190.);
        assert_eq!(layout.preview, 180.);
        assert_eq!(layout.content, 449.);
        let side = tile_side(layout.content);
        assert_eq!(side, 80.);
        assert_eq!(5. * side + 4. * TILE_GAP, 448.);
    }

    #[test]
    fn narrow_picker_keeps_the_portrait_and_actions_in_the_body() {
        let layout = Layout::for_viewport(264., 768.);
        assert!(!layout.show_labels());
        assert!(220. - layout.sidebar - SEPARATOR >= 70. + 8. + 60. + 16.);
        assert_eq!(layout.preview, 123.);
        assert_eq!(tile_side(layout.content), 123.);
        assert_eq!(balanced(18, layout.content), 3);
    }

    #[test]
    fn swatches_balance_across_rows_even_when_one_more_would_fit() {
        assert_eq!(balanced(18, 449.), 9);
        assert_eq!(balanced(12, 449.), 6);
        assert_eq!(balanced(11, 449.), 11);
        assert_eq!(balanced(9, 100.), 2);
    }
}
