use crate::menu::{Actions, MENU};
use std::collections::HashMap;
use zbus::{Variant, fdo};

type Properties = HashMap<&'static str, Variant<'static>>;
type Layout = (i32, Properties, Vec<Variant<'static>>);
type Event<'a> = (i32, String, Variant<'a>, u32);

const ROOT: i32 = 0;
const REVISION: u32 = 1;

pub(crate) struct Menu(pub(crate) Actions);

#[zbus::interface(name = "com.canonical.dbusmenu")]
impl Menu {
    #[zbus(property)]
    fn version(&self) -> u32 {
        3
    }

    #[zbus(property)]
    fn text_direction(&self) -> &'static str {
        "ltr"
    }

    #[zbus(property)]
    fn status(&self) -> &'static str {
        "normal"
    }

    #[zbus(property)]
    fn icon_theme_path(&self) -> Vec<String> {
        Vec::new()
    }

    #[zbus(out_args("revision", "layout"))]
    fn get_layout(
        &self,
        parent: i32,
        depth: i32,
        names: Vec<String>,
    ) -> fdo::Result<(u32, Layout)> {
        let properties = properties(parent, &names)?;
        let mut children = Vec::new();
        if parent == ROOT && depth != 0 {
            for (id, _) in MENU {
                let child: Layout = (id, properties_for_item(id, &names)?, Vec::new());
                children.push(child.into());
            }
        }
        Ok((REVISION, (parent, properties, children)))
    }

    fn get_group_properties(&self, ids: Vec<i32>, names: Vec<String>) -> Vec<(i32, Properties)> {
        std::iter::once(ROOT)
            .chain(MENU.map(|(id, _)| id))
            .filter(|id| ids.is_empty() || ids.contains(id))
            .filter_map(|id| properties(id, &names).ok().map(|props| (id, props)))
            .collect()
    }

    fn get_property(&self, id: i32, name: &str) -> fdo::Result<Variant<'static>> {
        properties(id, &[])?
            .remove(name)
            .ok_or_else(|| fdo::Error::UnknownProperty(name.to_owned()))
    }

    fn event(&self, id: i32, event: &str, _data: Variant<'_>, _timestamp: u32) -> fdo::Result<()> {
        if !known(id) {
            return Err(unknown(id));
        }
        if event == "clicked" {
            self.0.select(id);
        }
        Ok(())
    }

    fn event_group(&self, events: Vec<Event<'_>>) -> Vec<i32> {
        events
            .into_iter()
            .filter_map(|(id, event, data, timestamp)| {
                self.event(id, &event, data, timestamp).err().map(|_| id)
            })
            .collect()
    }

    fn about_to_show(&self, id: i32) -> fdo::Result<bool> {
        if !known(id) {
            return Err(unknown(id));
        }
        Ok(false)
    }

    #[zbus(out_args("updatesNeeded", "idErrors"))]
    fn about_to_show_group(&self, ids: Vec<i32>) -> (Vec<i32>, Vec<i32>) {
        (
            Vec::new(),
            ids.into_iter().filter(|&id| !known(id)).collect(),
        )
    }
}

fn properties(id: i32, names: &[String]) -> fdo::Result<Properties> {
    if id != ROOT {
        return properties_for_item(id, names);
    }
    Ok(filter(
        HashMap::from([("children-display", "submenu".into())]),
        names,
    ))
}

fn properties_for_item(id: i32, names: &[String]) -> fdo::Result<Properties> {
    let (_, action) = MENU
        .into_iter()
        .find(|(key, _)| *key == id)
        .ok_or_else(|| unknown(id))?;
    let mut props = Properties::from([("visible", true.into()), ("enabled", true.into())]);
    if let Some(action) = action {
        props.insert("label", action.title().into());
    } else {
        props.insert("type", "separator".into());
    }
    Ok(filter(props, names))
}

fn filter(mut props: Properties, names: &[String]) -> Properties {
    if !names.is_empty() {
        props.retain(|key, _| names.iter().any(|name| name == key));
    }
    props
}

fn known(id: i32) -> bool {
    id == ROOT || MENU.iter().any(|&(key, _)| key == id)
}

fn unknown(id: i32) -> fdo::Error {
    fdo::Error::InvalidArgs(format!("Unknown Codevisor menu item {id}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{MenuBarAction, notifier::Menu};
    use zbus::OwnedVariant;

    type DecodedItem = (i32, HashMap<String, OwnedVariant>, Vec<OwnedVariant>);

    #[test]
    fn exported_layout_routes_each_click_to_the_matching_action() -> anyhow::Result<()> {
        let (actions, receiver) = Actions::channel();
        let menu = Menu(actions);
        let layout = menu.get_layout(0, -1, vec![])?;
        let message = zbus::Message::method_call("/Menu", "GetLayout").build(&layout)?;
        assert_eq!(message.body().signature(), "u(ia{sv}av)");
        let (_, (root, _, children)) = message.body().deserialize::<(u32, DecodedItem)>()?;
        assert_eq!(root, 0);
        let mut titles = Vec::new();
        for child in children {
            let (id, props, nested) = DecodedItem::try_from(child)?;
            assert!(nested.is_empty());
            let title = props.get("label").unwrap_or_else(|| &props["type"]);
            titles.push(String::try_from(title.try_clone()?)?);
            menu.event(id, "clicked", 0i32.into(), 0)?;
        }
        assert_eq!(
            titles,
            ["Open Codevisor", "Settings…", "separator", "Quit Codevisor"]
        );
        assert_eq!(receiver.try_recv(), Ok(MenuBarAction::Open));
        assert_eq!(receiver.try_recv(), Ok(MenuBarAction::Settings));
        assert_eq!(receiver.try_recv(), Ok(MenuBarAction::Quit));
        assert!(receiver.is_empty());
        Ok(())
    }

    #[test]
    fn lazy_menu_queries_filter_properties_and_reject_unknown_items() -> anyhow::Result<()> {
        let (actions, _receiver) = Actions::channel();
        let menu = Menu(actions);
        let (_, (_, root, children)) = menu.get_layout(0, 0, vec![])?;
        assert_eq!(root["children-display"], "submenu".into());
        assert!(children.is_empty());
        let group = menu.get_group_properties(vec![2, 100], vec!["label".into()]);
        assert_eq!(
            group,
            vec![(2, HashMap::from([("label", "Settings…".into())]))]
        );
        assert!(menu.get_layout(100, 1, vec![]).is_err());
        assert!(menu.get_property(1, "unknown").is_err());
        Ok(())
    }

    #[test]
    fn grouped_events_report_invalid_ids_and_ignore_non_clicks() {
        let (actions, receiver) = Actions::channel();
        let menu = Menu(actions);
        let failed = menu.event_group(vec![
            (4, "hovered".into(), 0i32.into(), 0),
            (0, "opened".into(), 0i32.into(), 0),
            (-1, "clicked".into(), 0i32.into(), 0),
            (2, "clicked".into(), 0i32.into(), 0),
        ]);
        assert_eq!(failed, [-1]);
        assert_eq!(receiver.try_recv(), Ok(MenuBarAction::Settings));
        assert!(receiver.is_empty());
    }
}
