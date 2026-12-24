use super::{Action, Registration, conflict};
use crate::Callbacks;
use std::{env, io, ptr::null};
use windows_sys::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};
use winreg::{
    HKCU, HKLM, RegKey, enums::REG_CREATED_NEW_KEY, transaction::Transaction, types::ToRegValue,
};

const DESCRIPTION: &str = "URL:Codevisor Rust Alpha";
const CLASSES: &str = r"Software\Classes";
const CHOICES: &str = r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations";

pub(super) fn apply(target: &Callbacks, action: Action) -> io::Result<Registration> {
    let command = target.windows_command(&env::current_exe()?)?;
    let path = format!(r"{CLASSES}\{}", target.scheme);
    let open = [("", command.as_str())];
    let keys = [
        Key::new(&path, "", &[("", DESCRIPTION), ("URL Protocol", "")]),
        Key::new(&path, r"\shell", &[]),
        Key::new(&path, r"\shell\open", &[]),
        Key::new(&path, r"\shell\open\command", &open),
    ];
    let tx = Transaction::new()?;
    let state = if action != Action::Unregister && reserved(&path, &target.scheme)? {
        Registration::Conflict
    } else {
        inspect(&keys, &tx)?
    };
    if !state.needs_change(action)? {
        return Ok(state);
    }

    let result = if action == Action::Register {
        for key in &keys {
            key.create(&tx)?;
        }
        Registration::Registered
    } else {
        for key in keys.iter().rev() {
            HKCU.delete_subkey_transacted(&key.path, &tx)?;
        }
        Registration::Available
    };
    tx.commit()?;
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, null(), null()) };
    Ok(result)
}

fn inspect(keys: &[Key<'_>], tx: &Transaction) -> io::Result<Registration> {
    for (index, expected) in keys.iter().enumerate() {
        let key = match HKCU.open_subkey_transacted(&expected.path, tx) {
            Ok(key) => key,
            Err(e) if e.kind() == io::ErrorKind::NotFound && index == 0 => {
                return Ok(Registration::Available);
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Registration::Conflict),
            Err(e) => return Err(e),
        };
        let children = u32::from(index + 1 < keys.len());
        if !expected.matches(&key, children)? {
            return Ok(Registration::Conflict);
        }
    }
    Ok(Registration::Registered)
}

struct Key<'a> {
    path: String,
    values: &'a [(&'a str, &'a str)],
}

impl<'a> Key<'a> {
    fn new(root: &str, suffix: &str, values: &'a [(&'a str, &'a str)]) -> Self {
        Self {
            path: format!("{root}{suffix}"),
            values,
        }
    }

    fn create(&self, tx: &Transaction) -> io::Result<()> {
        let (key, disposition) = HKCU.create_subkey_transacted(&self.path, tx)?;
        if disposition != REG_CREATED_NEW_KEY {
            return Err(conflict());
        }
        for (name, value) in self.values {
            key.set_value(name, value)?;
        }
        Ok(())
    }

    fn matches(&self, key: &RegKey, children: u32) -> io::Result<bool> {
        let info = key.query_info()?;
        if info.sub_keys != children || info.values as usize != self.values.len() {
            return Ok(false);
        }
        for (name, value) in self.values {
            match key.get_raw_value(name) {
                Ok(raw) if raw == value.to_reg_value() => {}
                Ok(_) => return Ok(false),
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
                Err(e) => return Err(e),
            }
        }
        Ok(true)
    }
}

fn reserved(path: &str, scheme: &str) -> io::Result<bool> {
    match HKLM.open_subkey(path) {
        Ok(_) => return Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    match HKCU.open_subkey(format!(r"{CHOICES}\{scheme}\UserChoice")) {
        Ok(choice) => Ok(choice.get_raw_value("ProgId")? != scheme.to_reg_value()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}
