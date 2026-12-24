use super::Choice;
use desktop_machines::{ChatAvailability, ChatMachine, ChatMachines, SandboxProfile};
use gpui_kit_assets::IconName;

pub(super) struct Item {
    pub choice: Choice,
    pub name: String,
    pub icon: IconName,
    pub status: Status,
    pub rank: Option<usize>,
    pub search: String,
}

pub(super) enum Status {
    Ready,
    Checking,
    Connect,
    Offline,
    Unavailable(String),
    Full(String),
}

impl Choice {
    pub(super) fn favorite_id(&self) -> String {
        match self {
            Self::Machine(id) => id.clone(),
            Self::Sandbox(id) => format!("sandbox:{id}"),
        }
    }

    pub(super) fn chip<'a>(&self, catalog: &'a ChatMachines) -> (&'a str, IconName) {
        match self {
            Self::Machine(id) => catalog
                .machine(id)
                .map_or(("Machine", IconName::Monitor), |m| {
                    (m.name.as_str(), machine_icon(m))
                }),
            Self::Sandbox(id) => catalog.profile(id).map_or(("Sandbox", IconName::Box), |p| {
                (p.name.as_str(), sandbox_icon(&p.provider))
            }),
        }
    }
}

impl Item {
    pub(super) fn catalog(catalog: ChatMachines) -> Vec<Self> {
        catalog
            .machines
            .into_iter()
            .map(Self::machine)
            .chain(catalog.profiles.into_iter().map(Self::sandbox))
            .collect()
    }

    fn machine(machine: ChatMachine) -> Self {
        let icon = machine_icon(&machine);
        let can_connect = !machine.is_current
            && machine.connection_id.is_none()
            && machine
                .device_id
                .as_ref()
                .is_some_and(|id| !id.trim().is_empty());
        let status = match machine.availability {
            _ if !machine.online => Status::Offline,
            ChatAvailability::Unavailable(_) if can_connect => Status::Connect,
            other => other.into(),
        };
        Self {
            choice: Choice::Machine(machine.id),
            search: format!("machines {}", fold(&machine.name)),
            name: machine.name,
            icon,
            status,
            rank: None,
        }
    }

    fn sandbox(profile: SandboxProfile) -> Self {
        Self {
            icon: sandbox_icon(&profile.provider),
            choice: Choice::Sandbox(profile.id),
            search: format!(
                "sandboxes {} {}",
                fold(&profile.name),
                fold(&profile.provider)
            ),
            name: profile.name,
            status: profile.availability.into(),
            rank: None,
        }
    }

    pub(super) fn enabled(&self) -> bool {
        matches!(self.choice, Choice::Sandbox(_))
            || matches!(self.status, Status::Ready | Status::Connect)
    }

    pub(super) fn help(&self) -> String {
        match &self.status {
            Status::Ready if matches!(self.choice, Choice::Sandbox(_)) => {
                "Start a new sandbox from this profile".into()
            }
            Status::Ready => format!("Run this chat on {}", self.name),
            Status::Connect => format!("Connect to {}", self.name),
            Status::Offline => format!("{} is offline", self.name),
            Status::Checking if matches!(self.choice, Choice::Sandbox(_)) => {
                format!("Checking whether {} can start", self.name)
            }
            Status::Checking => format!("Checking {}", self.name),
            Status::Unavailable(reason) => reason.clone(),
            Status::Full(reason) => {
                format!("{} is full. {}.", self.name, reason.trim_end_matches('.'))
            }
        }
    }
}

impl From<ChatAvailability> for Status {
    fn from(availability: ChatAvailability) -> Self {
        match availability {
            ChatAvailability::Available => Self::Ready,
            ChatAvailability::Checking => Self::Checking,
            ChatAvailability::Unavailable(reason) => Self::Unavailable(reason),
            ChatAvailability::Full(reason) => Self::Full(reason),
        }
    }
}

fn machine_icon(machine: &ChatMachine) -> IconName {
    match machine.icon.as_deref() {
        Some("laptopcomputer") => IconName::Laptop,
        Some("pc" | "macpro.gen3") => IconName::Computer,
        Some("macmini" | "macstudio") => IconName::HardDrive,
        Some("server.rack") => IconName::Server,
        Some("externaldrive.connected.to.line.below") => IconName::Network,
        Some("cpu") => IconName::Cpu,
        Some("cloud" | "cloud.fill") => IconName::Cloud,
        Some("globe") => IconName::Globe,
        Some("terminal") => IconName::SquareTerminal,
        Some("house") => IconName::House,
        Some("building.2") => IconName::Building2,
        Some("flask") => IconName::FlaskConical,
        _ => IconName::Monitor,
    }
}

pub(crate) fn sandbox_icon(provider: &str) -> IconName {
    match provider {
        "tart" => IconName::Laptop,
        "apple-container" => IconName::Container,
        "tart-orchard" => IconName::Server,
        "runpod" => IconName::Cpu,
        "daytona" => IconName::Box,
        "modal" => IconName::Boxes,
        "instabox" => IconName::Package,
        "vercel" => IconName::Triangle,
        _ => IconName::Cloud,
    }
}

pub(super) fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    let mut folded = String::with_capacity(text.len());
    for letter in text.chars().flat_map(char::to_lowercase) {
        let base = match letter {
            '\u{0300}'..='\u{036f}' => continue,
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' | 'ǎ' => 'a',
            'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
            'ď' => 'd',
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
            'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
            'ĥ' => 'h',
            'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ǐ' => 'i',
            'ĵ' => 'j',
            'ķ' => 'k',
            'ĺ' | 'ļ' | 'ľ' => 'l',
            'ñ' | 'ń' | 'ņ' | 'ň' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ō' | 'ŏ' | 'ő' | 'ǒ' => 'o',
            'ŕ' | 'ŗ' | 'ř' => 'r',
            'ś' | 'ŝ' | 'ş' | 'š' | 'ș' => 's',
            'ß' => {
                folded.push_str("ss");
                continue;
            }
            'ţ' | 'ť' | 'ț' => 't',
            'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' | 'ǔ' => 'u',
            'ŵ' => 'w',
            'ý' | 'ÿ' | 'ŷ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            other => other,
        };
        folded.push(base);
    }
    folded
}
