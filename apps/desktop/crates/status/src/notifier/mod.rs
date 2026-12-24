mod menu;

use crate::{MenuBarAction, icon, menu::Actions};
use anyhow::Result;
pub(crate) use menu::Menu;
use zbus::ObjectPath;

pub(crate) const MENU_PATH: &str = "/Menu";

type Pixmap = (i32, i32, Vec<u8>);
type Tooltip = (&'static str, Vec<Pixmap>, &'static str, &'static str);

pub(crate) struct Item {
    actions: Actions,
    pixmaps: Vec<Pixmap>,
}

impl Item {
    pub(crate) fn new(actions: Actions) -> Result<Self> {
        let mark = icon::Mark::load()?;
        let pixmaps = [16, 22, 24, 32, 48, 64]
            .into_iter()
            .map(|size| pixmap(&mark, size))
            .collect::<Result<_>>()?;
        Ok(Self { actions, pixmaps })
    }
}

#[zbus::interface(name = "org.kde.StatusNotifierItem")]
impl Item {
    #[zbus(property)]
    fn category(&self) -> &'static str {
        "ApplicationStatus"
    }

    #[zbus(property)]
    fn id(&self) -> &'static str {
        "codevisor-desktop"
    }

    #[zbus(property)]
    fn title(&self) -> &'static str {
        "Codevisor"
    }

    #[zbus(property)]
    fn status(&self) -> &'static str {
        "Active"
    }

    #[zbus(property)]
    fn window_id(&self) -> u32 {
        0
    }

    #[zbus(property)]
    fn icon_name(&self) -> &'static str {
        ""
    }

    #[zbus(property)]
    fn icon_pixmap(&self) -> Vec<Pixmap> {
        self.pixmaps.clone()
    }

    #[zbus(property)]
    fn overlay_icon_name(&self) -> &'static str {
        ""
    }

    #[zbus(property)]
    fn overlay_icon_pixmap(&self) -> Vec<Pixmap> {
        Vec::new()
    }

    #[zbus(property)]
    fn attention_icon_name(&self) -> &'static str {
        ""
    }

    #[zbus(property)]
    fn attention_icon_pixmap(&self) -> Vec<Pixmap> {
        Vec::new()
    }

    #[zbus(property)]
    fn attention_movie_name(&self) -> &'static str {
        ""
    }

    #[zbus(property)]
    fn tool_tip(&self) -> Tooltip {
        ("", Vec::new(), self.title(), "")
    }

    #[zbus(property)]
    fn item_is_menu(&self) -> bool {
        false
    }

    #[zbus(property)]
    fn menu(&self) -> ObjectPath<'static> {
        ObjectPath::from_static_str_unchecked(MENU_PATH)
    }

    fn activate(&self, _x: i32, _y: i32) {
        self.actions.send(MenuBarAction::Open);
    }

    fn secondary_activate(&self, _x: i32, _y: i32) {
        self.actions.send(MenuBarAction::Settings);
    }

    fn context_menu(&self, _x: i32, _y: i32) {}

    fn scroll(&self, _delta: i32, _orientation: &str) {}
}

fn pixmap(mark: &icon::Mark, size: u32) -> Result<Pixmap> {
    let image = mark.tile(size)?;
    let argb = image
        .pixels()
        .iter()
        .flat_map(|pixel| {
            let color = pixel.demultiply();
            [color.alpha(), color.red(), color.green(), color.blue()]
        })
        .collect();
    Ok((size as i32, size as i32, argb))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_activations_are_buffered_and_stop_when_the_guard_closes() -> Result<()> {
        let (actions, receiver) = Actions::channel();
        let item = Item::new(actions.clone())?;
        item.activate(10, 20);
        item.secondary_activate(20, 30);
        actions.close();
        item.activate(30, 40);
        assert_eq!(receiver.try_recv(), Ok(MenuBarAction::Open));
        assert_eq!(receiver.try_recv(), Ok(MenuBarAction::Settings));
        assert_eq!(
            receiver.try_recv(),
            Err(async_channel::TryRecvError::Closed)
        );
        Ok(())
    }

    #[test]
    fn status_host_gets_network_order_argb_with_contrast_on_light_panels() -> Result<()> {
        let (actions, _receiver) = Actions::channel();
        let pixmaps = Item::new(actions)?.icon_pixmap();
        let (_, _, pixels) = pixmaps
            .iter()
            .find(|(w, h, _)| *w == 32 && *h == 32)
            .unwrap();
        assert_eq!(pixels.len(), 4096);
        let pixel = |x: usize, y: usize| {
            let offset = (y * 32 + x) * 4;
            &pixels[offset..offset + 4]
        };
        assert_eq!(pixel(0, 0), [0, 0, 0, 0]);
        assert_eq!(pixel(7, 8), [255, 254, 254, 254]);
        assert_eq!(pixel(16, 30), [255, 28, 28, 30]);
        Ok(())
    }
}
