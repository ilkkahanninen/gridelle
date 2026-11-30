//! The Block library: `.gridelle-block` files in one directory, `Documents/Gridelle/Blocks`,
//! each a Block as the editor saved it (the module, with what it holds), for any patch to
//! put a copy of on its grid. Names follow the presets' rules (`presets::is_preset_name`),
//! a save goes through a hidden file as a preset's does, and only a Block file directly in
//! the directory is ever deleted.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::presets::{is_preset_name, EXISTS};

/// The file name ending of a saved Block. The same as `BLOCK_EXTENSION` in the editor.
pub const EXTENSION: &str = "gridelle-block";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LibraryBlock {
    /// The file's name without its ending: what the module browser shows.
    pub name: String,
    pub path: String,
    /// The file as it is: the editor reads the Block from it.
    pub contents: String,
}

/// The Blocks in `dir`, by name without regard to case. A directory that is not there yet has none.
pub fn list(dir: &Path) -> Result<Vec<LibraryBlock>, String> {
    let mut blocks = Vec::new();
    match fs::read_dir(dir) {
        Ok(entries) => {
            for entry in entries.flatten() {
                let path = entry.path();
                let name = path.file_stem().map(|stem| stem.to_string_lossy().into_owned()).unwrap_or_default();
                if !path.extension().is_some_and(|e| e == EXTENSION) || !path.is_file() || name.is_empty() || name.starts_with('.') {
                    continue;
                }
                // One that cannot be read is left out, as a file of something else would be.
                if let Ok(contents) = fs::read_to_string(&path) {
                    blocks.push(LibraryBlock { name, path: path.to_string_lossy().into_owned(), contents });
                }
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("The Blocks in {} could not be listed ({e}).", dir.display())),
    }
    blocks.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.name.cmp(&b.name)));
    Ok(blocks)
}

/// Save `contents` as the Block `name` in `dir`, which is made if it is not there, and answer
/// the file's path. Fails with [`EXISTS`] when there is one of that name, unless `overwrite`.
pub fn save(dir: &Path, name: &str, contents: &str, overwrite: bool) -> Result<String, String> {
    if !is_preset_name(name) {
        return Err(format!("{name:?} cannot be a Block's name in the library."));
    }
    let path = dir.join(format!("{name}.{EXTENSION}"));
    if path.exists() && !overwrite {
        return Err(EXISTS.into());
    }
    fs::create_dir_all(dir).map_err(|e| format!("The folder {} could not be made ({e}).", dir.display()))?;
    let partial = dir.join(format!(".{name}.{EXTENSION}.saving"));
    let written = fs::write(&partial, contents).and_then(|()| fs::rename(&partial, &path));
    if let Err(e) = written {
        let _ = fs::remove_file(&partial);
        return Err(format!("{name} could not be saved in the library ({e})."));
    }
    Ok(path.to_string_lossy().into_owned())
}

/// Delete the Block at `path`, which has to be a Block file directly inside `dir`.
pub fn delete(dir: &Path, path: &str) -> Result<(), String> {
    let path = PathBuf::from(path);
    let inside = path.parent() == Some(dir);
    let named = path.file_stem().and_then(|stem| stem.to_str()).is_some_and(is_preset_name);
    if !inside || !named || !path.extension().is_some_and(|e| e == EXTENSION) {
        return Err("Only a Block in the library can be deleted there.".into());
    }
    fs::remove_file(&path).map_err(|e| format!("{} could not be deleted ({e}).", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("gridelle-blocks-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            Folder(dir)
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn saves_lists_and_deletes_blocks() {
        let folder = Folder::new("round");
        assert_eq!(list(&folder.0).unwrap(), vec![]);
        let path = save(&folder.0, "Fat Filter", "{\"a\":1}", false).unwrap();
        save(&folder.0, "space", "{}", false).unwrap();
        // A preset in the same folder is not a Block.
        fs::write(folder.0.join("Patch.gridelle"), "{}").unwrap();
        let names: Vec<_> = list(&folder.0).unwrap().into_iter().map(|b| (b.name, b.contents)).collect();
        assert_eq!(names, vec![("Fat Filter".to_string(), "{\"a\":1}".to_string()), ("space".to_string(), "{}".to_string())]);
        assert_eq!(save(&folder.0, "Fat Filter", "{}", false), Err(EXISTS.to_string()));
        save(&folder.0, "Fat Filter", "{\"b\":2}", true).unwrap();
        assert_eq!(list(&folder.0).unwrap()[0].contents, "{\"b\":2}");
        delete(&folder.0, &path).unwrap();
        assert_eq!(list(&folder.0).unwrap().len(), 1);
    }

    #[test]
    fn refuses_names_and_paths_it_should_not_touch() {
        let folder = Folder::new("refuse");
        assert!(save(&folder.0, "../out", "{}", false).is_err());
        assert!(save(&folder.0, "", "{}", false).is_err());
        fs::create_dir_all(&folder.0).unwrap();
        let other = folder.0.join("Patch.gridelle");
        fs::write(&other, "{}").unwrap();
        assert!(delete(&folder.0, &other.to_string_lossy()).is_err());
        assert!(delete(&folder.0, "/etc/hosts").is_err());
        assert!(other.exists());
    }
}
