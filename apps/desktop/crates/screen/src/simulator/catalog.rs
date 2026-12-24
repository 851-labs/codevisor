use gpui_kit_assets::IconName;
use serde::Deserialize;
use serde_json::{Value, json};

const FAMILIES: [&str; 5] = ["iPhone", "iPad", "Apple Watch", "Apple TV", "Apple Vision"];
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Kind {
    pub identifier: String,
    pub name: String,
    pub product_family: String,
}
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub identifier: String,
    pub name: String,
    #[serde(default)]
    pub device_type_identifiers: Vec<String>,
}
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub udid: String,
    pub name: String,
    pub state: String,
    pub runtime: Runtime,
    pub device_type: Kind,
}
impl Device {
    pub fn running(&self) -> bool {
        self.state == "Booted"
    }
    pub fn matches(&self, q: &str) -> bool {
        let words = format!(
            "{} {} {}",
            self.name, self.runtime.name, self.device_type.name
        )
        .to_lowercase();
        q.to_lowercase()
            .split_whitespace()
            .all(|word| words.contains(word))
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct List {
    pub devices: Vec<Device>,
    pub device_types: Vec<Kind>,
    pub runtimes: Vec<Runtime>,
}

impl Kind {
    fn rank(&self) -> usize {
        FAMILIES
            .iter()
            .position(|&family| family == self.product_family)
            .unwrap_or(FAMILIES.len())
    }

    pub fn icon(&self) -> IconName {
        match self.product_family.as_str() {
            "iPad" => IconName::Tablet,
            "Apple Watch" => IconName::Watch,
            "Apple TV" => IconName::Tv,
            "Apple Vision" => IconName::Glasses,
            _ => IconName::Smartphone,
        }
    }

    pub fn software_keyboard(&self) -> bool {
        matches!(self.product_family.as_str(), "iPhone" | "iPad")
    }

    pub fn rotates(&self, capability: Option<bool>) -> bool {
        self.product_family != "Apple TV"
            && capability.unwrap_or(self.product_family != "Apple Vision")
    }
}

impl Device {
    pub fn description(&self, status: Option<&str>) -> String {
        match status {
            Some(status) => format!("{} · {status}", self.runtime.name),
            None if self.running() => format!("{} · Running", self.runtime.name),
            None => self.runtime.name.clone(),
        }
    }
}

impl List {
    pub fn sort(&mut self) {
        self.devices.sort_by_key(|device| device.device_type.rank());
        self.device_types.sort_by_key(Kind::rank);
    }

    pub fn get(&self, udid: &str) -> Option<&Device> {
        self.devices.iter().find(|device| device.udid == udid)
    }

    pub fn compatible<'a>(&'a self, kind: &'a str) -> impl DoubleEndedIterator<Item = &'a Runtime> {
        self.runtimes
            .iter()
            .filter(move |rt| rt.device_type_identifiers.iter().any(|k| k == kind))
    }
}

#[derive(Default, Clone)]
pub(super) struct Creation {
    pub kind: String,
    pub runtime: String,
}

impl Creation {
    pub fn new(list: &List, current: Option<&Device>) -> Self {
        let mut draft = Self::default();
        if let Some(kind) = current
            .map(|d| &d.device_type)
            .or_else(|| list.device_types.first())
        {
            draft.set_kind(list, kind.identifier.clone());
        }
        draft
    }

    pub fn set_kind(&mut self, list: &List, kind: String) {
        if !list.compatible(&kind).any(|r| r.identifier == self.runtime) {
            self.runtime = list
                .compatible(&kind)
                .next_back()
                .map(|r| r.identifier.clone())
                .unwrap_or_default();
        }
        self.kind = kind;
    }

    pub fn kind_name<'a>(&self, list: &'a List) -> Option<&'a str> {
        list.device_types
            .iter()
            .find(|k| k.identifier == self.kind)
            .map(|k| k.name.as_str())
    }

    pub fn body(&self, list: &List, name: &str) -> Option<Value> {
        if !list
            .compatible(&self.kind)
            .any(|r| r.identifier == self.runtime)
        {
            return None;
        }
        let default = self.kind_name(list)?;
        let trimmed = name.trim();
        Some(json!({
            "name":if trimmed.is_empty(){default}else{trimmed},
            "deviceTypeIdentifier":self.kind,
            "runtimeIdentifier":self.runtime
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list() -> List {
        let mut list: List = serde_json::from_value(json!({
            "deviceTypes":[
                {"identifier":"tv","name":"TV","productFamily":"Apple TV"},
                {"identifier":"pad","name":"Tablet","productFamily":"iPad"},
                {"identifier":"phone","name":"Phone","productFamily":"iPhone"},
                {"identifier":"vision","name":"Vision","productFamily":"Apple Vision"}
            ],
            "runtimes":[
                {"identifier":"old","name":"OS 1","deviceTypeIdentifiers":["phone","pad"]},
                {"identifier":"new","name":"OS 2","deviceTypeIdentifiers":["phone","pad"]},
                {"identifier":"tv-os","name":"TV 1","deviceTypeIdentifiers":["tv"]}
            ],
            "devices":[]
        }))
        .unwrap();
        for (kind, id) in [("tv", "A"), ("phone", "Z"), ("phone", "B")] {
            let device_type = list
                .device_types
                .iter()
                .find(|k| k.identifier == kind)
                .unwrap()
                .clone();
            list.devices.push(Device {
                udid: id.into(),
                name: id.into(),
                device_type,
                state: "Shutdown".into(),
                runtime: list.runtimes[0].clone(),
            });
        }
        list.sort();
        list
    }

    #[test]
    fn family_sort_is_stable_and_search_combines_device_and_runtime() {
        let list = list();
        let ids: Vec<_> = list.devices.iter().map(|d| d.udid.as_str()).collect();
        assert_eq!(ids, ["Z", "B", "A"]);
        assert!(list.devices[0].matches("os  Z PhONe"));
        assert!(!list.devices[0].matches("TV"));
        assert!(!list.get("A").unwrap().device_type.rotates(Some(true)));
        assert!(!list.device_types.last().unwrap().rotates(None));
        assert!(list.device_types.last().unwrap().rotates(Some(true)));
        assert!(list.devices[0].device_type.software_keyboard());
    }

    #[test]
    fn creation_preserves_compatible_runtime_and_uses_the_type_name_for_blank_names() {
        let list = list();
        let mut draft = Creation::new(&list, None);
        assert_eq!(
            draft.body(&list, "  "),
            Some(json!({
                "name":"Phone","deviceTypeIdentifier":"phone","runtimeIdentifier":"new"
            }))
        );
        draft.runtime = "old".into();
        draft.set_kind(&list, "pad".into());
        assert_eq!(draft.runtime, "old");
        draft.set_kind(&list, "tv".into());
        assert_eq!(draft.runtime, "tv-os");
        assert_eq!(draft.body(&list, "  Media  ").unwrap()["name"], "Media");
        draft.set_kind(&list, "vision".into());
        assert_eq!(draft.body(&list, "Test"), None);
        assert_eq!(Creation::new(&list, list.get("A")).kind, "tv");
    }
}
