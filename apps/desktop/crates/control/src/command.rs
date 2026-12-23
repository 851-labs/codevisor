use serde::{Deserialize, Deserializer, de::Error};
use uuid::Uuid;

/// The entire set of actions a Codevisor server can request from a window.
#[derive(Clone, Debug, PartialEq)]
pub enum Command {
    Context,
    Navigate(NavigationRequest),
    Page(PageRequest),
    Layout(LayoutRequest),
    Window(WindowRequest),
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NavigationRequest {
    #[serde(deserialize_with = "native_id")]
    pub workspace_id: String,
    #[serde(default, deserialize_with = "object")]
    pub destination: Option<Destination>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Destination {
    pub kind: DestinationKind,
    #[serde(deserialize_with = "native_id")]
    pub id: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DestinationKind {
    Tab,
    Pane,
    Chat,
    Leaf,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(
    tag = "page",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum PageRequest {
    #[serde(deserialize_with = "no_parameters")]
    Home,
    NewChat {
        project_id: Option<String>,
    },
    Settings {
        section: Option<String>,
    },
    #[serde(deserialize_with = "no_parameters")]
    Dismiss,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LayoutRequest {
    pub workspace_id: String,
    pub action: LayoutAction,
    /// Preserve selection unless explicitly requested. This never foregrounds the window.
    #[serde(default)]
    pub focus: bool,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum LayoutAction {
    #[serde(deserialize_with = "no_parameters")]
    NewTab,
    Split {
        leaf_id: String,
        edge: Edge,
    },
    Move {
        leaf_id: String,
        target_leaf_id: String,
        edge: Edge,
    },
    Detach {
        leaf_id: String,
    },
    Resize {
        tab_id: String,
        branch_path: Vec<usize>,
        fractions: Vec<f64>,
        /// Compare against the live split before changing its fractions.
        expected_children: Vec<Vec<String>>,
    },
    ReorderTabs {
        tab_ids: Vec<String>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Leading,
    Trailing,
    Top,
    Bottom,
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum WindowRequest {
    #[serde(deserialize_with = "no_parameters")]
    Focus,
    #[serde(deserialize_with = "no_parameters")]
    Minimize,
    #[serde(deserialize_with = "no_parameters")]
    Restore,
    Fullscreen {
        enabled: bool,
    },
    Frame {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    },
    Sidebar {
        visible: bool,
    },
}

// Navigation uses the API's GUID schema. Page and layout IDs are opaque strings.
fn native_id<'de, D: Deserializer<'de>>(decoder: D) -> Result<String, D::Error> {
    let mut id = String::deserialize(decoder)?;
    if id.len() != 36 || Uuid::try_parse(&id).is_err() {
        return Err(D::Error::custom("Expected a hyphenated UUID"));
    }
    id.make_ascii_lowercase();
    Ok(id)
}

// Internally tagged unit variants would otherwise ignore arbitrary fields.
fn no_parameters<'de, D: Deserializer<'de>>(decoder: D) -> Result<(), D::Error> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Empty {}
    Empty::deserialize(decoder).map(|_| ())
}

// Serde also accepts positional arrays for structs. Codevisor uses named
// objects throughout, so require a map when a payload is present.
pub(crate) fn object<'de, D, T>(decoder: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    use serde::de::{MapAccess, Visitor, value::MapAccessDeserializer};
    use std::{fmt, marker::PhantomData};

    struct Object<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Object<T> {
        type Value = T;

        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("a Codevisor UI object")
        }

        fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<T, M::Error> {
            T::deserialize(MapAccessDeserializer::new(map))
        }
    }

    decoder.deserialize_map(Object(PhantomData)).map(Some)
}
