use std::{fs, io, path::Path};
use uuid::Uuid;

pub fn clear_screen_preferences(root: &Path) -> io::Result<()> {
    match root.symlink_metadata() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
        Ok(info) if !info.is_dir() => {
            return Err(io::Error::other("Unexpected screen preferences folder"));
        }
        Ok(_) => {}
    }
    for file in fs::read_dir(root)? {
        let file = file?;
        let name = file.file_name();
        let Some(stem) = name.to_str().and_then(|name| name.strip_suffix(".json")) else {
            continue;
        };
        if Uuid::parse_str(stem).is_ok_and(|id| id.to_string() == stem)
            && file.file_type()?.is_file()
        {
            fs::remove_file(file.path())?;
        }
    }
    if fs::read_dir(root)?.next().is_none() {
        fs::remove_dir(root)?;
    }
    Ok(())
}
