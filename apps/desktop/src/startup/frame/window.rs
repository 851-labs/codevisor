use super::{FRAME_STEP, Frame, HeadlessAppContext, Root};
use anyhow::{Result, ensure};
use gpui::{App, Window, WindowHandle, point, px};
use serde::{
    Deserialize, Deserializer,
    de::{MapAccess, Visitor, value::MapAccessDeserializer},
};
use std::fmt;

const SETTLE_PAINTS: usize = 3;

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Hover {
    x: u16,
    y: u16,
}

pub(super) fn hover<'de, D: Deserializer<'de>>(input: D) -> Result<Option<Hover>, D::Error> {
    struct PointObject;

    impl<'de> Visitor<'de> for PointObject {
        type Value = Hover;

        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("a hover object with unsigned integer x and y coordinates")
        }

        fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Hover, M::Error> {
            Hover::deserialize(MapAccessDeserializer::new(map))
        }
    }

    input.deserialize_map(PointObject).map(Some)
}

impl Frame {
    pub(super) fn validate_hover(&self, width: u16, height: u16) -> Result<()> {
        if let Some(point) = self.hover {
            ensure!(
                point.x < width && point.y < height,
                "Choose --hover X,Y inside every logical viewport. For {width}x{height}, use X < {width} and Y < {height}."
            );
        }
        Ok(())
    }

    pub(super) fn prepare_window(
        &self,
        app: &mut HeadlessAppContext,
        handle: WindowHandle<Root>,
    ) -> Result<()> {
        app.simulate_window_scale_factor_change(handle.into(), f32::from(self.scale));
        if self.hover.is_some()
            || self.wants_picker()
            || self.opens_desk_overlay()
            || self.changes_layout()
        {
            app.update_window(handle.into(), |_, window, _| window.activate_window())?;
            app.run_until_parked();
        }
        app.update_window(handle.into(), |_, window, cx| park_pointer(window, cx))
    }

    pub(super) fn apply_hover(
        &self,
        app: &mut HeadlessAppContext,
        handle: WindowHandle<Root>,
    ) -> Result<()> {
        let Some(hover) = self.hover else {
            return Ok(());
        };
        let position = point(px(f32::from(hover.x)), px(f32::from(hover.y)));
        app.update_window(handle.into(), |_, window, cx| {
            ensure!(
                window.is_window_active(),
                "Cannot apply --hover to an inactive frame."
            );
            window.simulate_mouse_move(position, cx);
            Ok::<_, anyhow::Error>(())
        })??;
        settle_paints(app, handle)
    }
}

pub(super) fn park_pointer(window: &mut Window, cx: &mut App) {
    window.simulate_mouse_move(point(px(-1.), px(-1.)), cx);
}

pub(super) fn settle_paints(
    app: &mut HeadlessAppContext,
    handle: WindowHandle<Root>,
) -> Result<()> {
    for _ in 0..SETTLE_PAINTS {
        app.run_until_parked();
        app.update_window(handle.into(), |_, window, cx| {
            window.simulate_next_frame(cx);
            window.refresh();
            window.draw(cx).clear(cx);
        })?;
        app.advance_clock(FRAME_STEP);
    }
    Ok(())
}
