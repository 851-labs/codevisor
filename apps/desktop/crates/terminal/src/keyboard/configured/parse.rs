use std::sync::Arc;

use gpui::Modifiers;

use super::{Action, Binding, Bindings, KeySet, MAX_BINDING_BYTES, MAX_BINDINGS, MAX_STEPS, Table};

const MAX_TABLES: usize = 128;
type Step = (Modifiers, String);

#[derive(Clone)]
pub(super) struct ChainTarget {
    table: Option<Arc<str>>,
    path: Vec<Step>,
}

impl Bindings {
    pub(crate) fn apply(&mut self, source: &str) {
        if source.is_empty() || source == "clear" {
            *self = Self {
                cleared: source == "clear",
                ..Self::default()
            };
            return;
        }
        let last = self.last.take();
        if source.len() > MAX_BINDING_BYTES || source.chars().any(char::is_control) {
            return;
        }
        if let Some(value) = source.strip_prefix("chain=") {
            if let (Some(last), Some(action)) = (last, Action::parse(value.trim_start()))
                && self.chain(&last, action)
            {
                self.last = Some(last);
            }
            return;
        }
        let (table, source) = split_table(source);
        if let Some(name) = table
            && !self.tables.contains_key(name)
            && self.tables.len() >= MAX_TABLES
        {
            return;
        }
        if let Some(name) = table
            && source.is_empty()
        {
            self.tables.insert(name.into(), KeySet::default());
            return;
        }
        let Some((path, binding)) = parse_binding(source) else {
            return;
        };
        let full = self.len() == MAX_BINDINGS;
        let unbind = matches!(binding.action, Action::Unbind);
        let remove = path.len() > 1 && unbind;
        let table = table.map(Arc::<str>::from);
        let set = if let Some(name) = &table {
            if (full || remove) && !self.tables.contains_key(name) {
                return;
            }
            self.tables.entry(name.clone()).or_default()
        } else {
            &mut self.root
        };
        if set.install(&path, binding, remove, full) && !unbind {
            self.last = Some(ChainTarget { table, path });
        }
    }

    fn chain(&mut self, target: &ChainTarget, action: Action) -> bool {
        let mut set = match &target.table {
            Some(name) => match self.tables.get_mut(name) {
                Some(table) => table,
                None => return false,
            },
            None => &mut self.root,
        };
        for (modifiers, key) in &target.path {
            let Some(entry) = set
                .shortcuts
                .get_mut(modifiers)
                .and_then(|map| map.get_mut(key))
            else {
                return false;
            };
            match &mut entry.action {
                Action::Sequence(next) => set = Arc::make_mut(next),
                leaf => return leaf.append(action),
            }
        }
        false
    }
}

fn split_table(source: &str) -> (Option<&str>, &str) {
    if let Some((name, binding)) = source.split_once('/')
        && Table::valid_name(name)
    {
        (Some(name), binding)
    } else {
        (None, source)
    }
}

fn parse_binding(source: &str) -> Option<(Vec<Step>, Binding)> {
    let (trigger, action) = source.split_once('=')?;
    let mut trigger = trigger.trim();
    let mut performable = false;
    let mut forward = false;
    while let Some((flag, tail)) = trigger.split_once(':') {
        match flag {
            "performable" if !performable => performable = true,
            "unconsumed" if !forward => forward = true,
            _ => return None,
        }
        trigger = tail;
    }
    let mut path = Vec::new();
    for key in trigger.split('>') {
        if path.len() == MAX_STEPS
            || path
                .last()
                .is_some_and(|(_, name): &Step| name == "catch_all")
        {
            return None;
        }
        path.push(parse_key(key)?);
    }
    let mut action = Action::parse(action.trim_start())?;
    if path.len() == 1 && matches!(action, Action::EndSequence) {
        return None;
    }
    if forward && !matches!(action, Action::Unbind) {
        action = action.unconsumed();
    }
    Some((
        path,
        Binding {
            action,
            performable,
        },
    ))
}

impl KeySet {
    fn install(
        &mut self,
        steps: &[(Modifiers, String)],
        binding: Binding,
        remove: bool,
        full: bool,
    ) -> bool {
        let Some(((modifiers, key), tail)) = steps.split_first() else {
            return false;
        };
        let old = self
            .shortcuts
            .get(modifiers)
            .and_then(|entries| entries.get(key));
        if (remove || full) && old.is_none() {
            return false;
        }
        let before = old.map_or(0, Binding::len);
        let items = self.shortcuts.entry(*modifiers).or_default();
        if tail.is_empty() {
            if remove {
                items.remove(key);
            } else {
                items.insert(key.clone(), binding);
            }
        } else {
            let entry = items.entry(key.clone()).or_insert_with(Binding::prefix);
            if !matches!(entry.action, Action::Sequence(_)) && !remove {
                *entry = Binding::prefix();
            }
            let Action::Sequence(children) = &mut entry.action else {
                return false;
            };
            let child_full = full && children.len() != 0;
            if !Arc::make_mut(children).install(tail, binding, remove, child_full) {
                return false;
            }
            if children.len() == 0 {
                items.remove(key);
            }
        }
        self.count = self.count - before + items.get(key).map_or(0, Binding::len);
        if items.is_empty() {
            self.shortcuts.remove(modifiers);
        }
        true
    }
}

fn parse_key(trigger: &str) -> Option<(Modifiers, String)> {
    if trigger.len() > 96 {
        return None;
    }
    let mut modifiers = Modifiers::none();
    let lowercase = trigger.to_ascii_lowercase();
    let mut parts = lowercase.split('+');
    let key = parts.next_back()?;
    for part in parts {
        let flag = match part {
            "ctrl" | "control" => &mut modifiers.control,
            "alt" | "option" | "opt" => &mut modifiers.alt,
            "cmd" | "command" | "super" => &mut modifiers.platform,
            "shift" => &mut modifiers.shift,
            _ => return None,
        };
        if *flag {
            return None;
        }
        *flag = true;
    }
    let name = match key {
        "arrowup" | "arrow_up" => "up",
        "arrowdown" | "arrow_down" => "down",
        "arrowleft" | "arrow_left" => "left",
        "arrowright" | "arrow_right" => "right",
        "page_up" => "pageup",
        "page_down" => "pagedown",
        "return" => "enter",
        "esc" => "escape",
        "minus" => "-",
        "equal" => "=",
        "comma" => ",",
        "period" => ".",
        "slash" => "/",
        "backslash" => "\\",
        "backquote" => "\x60",
        "semicolon" => ";",
        "quote" => "'",
        "bracket_left" | "bracketleft" => "[",
        "bracket_right" | "bracketright" => "]",
        "catch_all" | "space" | "tab" | "enter" | "escape" | "backspace" | "insert" | "delete"
        | "home" | "end" | "pageup" | "pagedown" | "up" | "left" | "right" | "down" => key,
        k if k
            .strip_prefix('f')
            .and_then(|n| n.parse::<u8>().ok())
            .is_some_and(|n| (1..=35).contains(&n)) =>
        {
            k
        }
        k if k.chars().count() == 1 && !k.contains(['>', ':', ' ']) => k,
        _ => return None,
    };
    if modifiers == Modifiers::command() && matches!(name, "k" | "[" | "]") {
        return None;
    }
    Some((modifiers, name.into()))
}
