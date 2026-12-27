mod catalog;
mod chip;
mod choices;
mod harness;
mod keys;
mod live;
mod parameters;
mod picker;
mod preferences;
mod results;
mod shared;
mod strip;
#[cfg(test)]
mod tests;
mod view;

pub use crate::config::Catalog;
pub use catalog::Model;
pub(crate) use catalog::capability_path;
pub use chip::PickerChip;
pub(crate) use choices::ActiveHarness;
pub use choices::{PickerEvent, PickerKind, PickerMenu};
pub use desktop_ui::choices::PickerTrigger;
pub(crate) use harness::Harness;
pub use parameters::{apply_selections, parameter_summary};
pub use picker::ModelPicker;
pub use preferences::ModelPreferences;
pub use strip::{ChipLayout, picker_strip};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ManageHarnesses {
    pub harness_id: Option<String>,
}
