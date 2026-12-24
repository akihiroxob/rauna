use rauna_app::levels::Levels;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub fn path() -> Option<PathBuf> {
    if let Some(directory) = std::env::var_os("RAUNA_DATA_DIR").filter(|path| !path.is_empty()) {
        return Some(PathBuf::from(directory).join("levels"));
    }
    Some(PathBuf::from(std::env::var_os("HOME")?).join("Library/Application Support/Rauna/levels"))
}

pub fn load(path: &Path) -> io::Result<(Levels, bool)> {
    match std::fs::read(path) {
        Ok(bytes) => match *bytes.as_slice() {
            [brightness, unused] => Ok((Levels::from_bytes([brightness, unused]), true)),
            [brightness, unused, wifi @ 0..=1] => {
                Ok((Levels::from_bytes([brightness, unused]), wifi != 0))
            }
            _ => Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Invalid Rauna settings file",
            )),
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok((Levels::default(), true)),
        Err(error) => Err(error),
    }
}

pub fn save(path: &Path, levels: Levels, wifi: bool) -> io::Result<()> {
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    std::fs::create_dir_all(parent)?;
    let temporary = parent.join(format!("levels.tmp-{}", std::process::id()));
    let result = (|| {
        let mut file = std::fs::File::create(&temporary)?;
        let [brightness, unused] = levels.to_bytes();
        file.write_all(&[brightness, unused, u8::from(wifi)])?;
        file.sync_all()?;
        std::fs::rename(&temporary, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}

/// 初めて会ったときに聞いた呼び名を、まだ答えていないか。印のファイルで覚える。
pub fn awaits_nickname(levels: &Path) -> bool {
    levels.with_file_name("nickname").exists()
}

/// 会い終えたことと、呼び名の答えを待っているかを保存する。
pub fn save_nickname_pending(levels: &Path, pending: bool) -> io::Result<()> {
    save_met(levels, true)?;
    let path = levels.with_file_name("nickname");
    if pending {
        std::fs::write(path, b"")
    } else {
        match std::fs::remove_file(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

/// ミルナと初めて会い終えたか。印のファイルがあるかで覚える。
pub fn has_met(levels: &Path) -> bool {
    levels.with_file_name("met").exists()
}

pub fn save_met(levels: &Path, met: bool) -> io::Result<()> {
    let path = levels.with_file_name("met");
    if !met {
        let _ = std::fs::remove_file(levels.with_file_name("nickname"));
        return match std::fs::remove_file(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        };
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, [])
}

/// 将棋の記録。まだなければ空を返す。
pub fn load_game(levels: &Path) -> Vec<u8> {
    std::fs::read(levels.with_file_name("game")).unwrap_or_default()
}

pub fn save_game(levels: &Path, bytes: &[u8]) -> io::Result<()> {
    let path = levels.with_file_name("game");
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_levels_between_instances() {
        let directory =
            std::env::temp_dir().join(format!("rauna-settings-test-{}", std::process::id()));
        let file = directory.join("levels");
        assert_eq!(load(&file).unwrap(), (Levels::default(), true));
        let saved = Levels::from_bytes([35, 0]);
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::write(&file, saved.to_bytes()).unwrap();
        assert_eq!(load(&file).unwrap(), (saved, true));
        save(&file, saved, false).unwrap();
        assert_eq!(load(&file).unwrap(), (saved, false));
        assert!(!has_met(&file));
        save_met(&file, true).unwrap();
        assert!(has_met(&file));
        save_met(&file, false).unwrap();
        save_met(&file, false).unwrap();
        assert!(!has_met(&file));
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }
}
