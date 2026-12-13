use std::fs::{self, File, OpenOptions};
use std::io::{self, BufReader, BufWriter, Read, Write};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use rauna_app::inbox::Inbox;
use sha2::{Digest, Sha256};

const MAX_CACHE_BYTES: u64 = 32 * 1024 * 1024;

pub type Scope = [u8; 32];

pub fn scope(url: &str, authorization: &str) -> Scope {
    let mut digest = Sha256::new();
    digest.update(url.as_bytes());
    digest.update([0]);
    digest.update(authorization.as_bytes());
    digest.finalize().into()
}

pub struct Cache {
    path: PathBuf,
    scope: Scope,
    _lock: File,
    revision: u64,
    retry_at: Instant,
}

impl Cache {
    pub fn open(path: PathBuf, scope: Scope) -> io::Result<Self> {
        fs::create_dir_all(directory(&path)?)?;
        let mut options = OpenOptions::new();
        options.create(true).truncate(false).read(true).write(true);
        #[cfg(unix)]
        options.mode(0o600);
        let lock = options.open(path.with_extension("lock"))?;
        lock.try_lock().map_err(io::Error::from)?;
        Ok(Self {
            path,
            scope,
            _lock: lock,
            revision: 0,
            retry_at: Instant::now(),
        })
    }

    pub fn load(&self) -> io::Result<Inbox> {
        let file = match File::open(&self.path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Inbox::default()),
            Err(error) => return Err(error),
        };
        if file.metadata()?.len() > MAX_CACHE_BYTES {
            return Err(io::Error::other("Inbox cache exceeds its size limit"));
        }
        let mut reader = BufReader::new(file);
        let mut scope: Scope = [0; 32];
        reader.read_exact(&mut scope)?;
        if scope != self.scope {
            return Ok(Inbox::default());
        }
        Inbox::read_snapshot(reader)
            .map_err(|message| io::Error::new(io::ErrorKind::InvalidData, message))
    }

    pub fn checkpoint(&mut self, inbox: &Inbox, now: Instant) -> io::Result<()> {
        if inbox.revision() != self.revision && now >= self.retry_at {
            if let Err(error) = self.save(inbox) {
                self.retry_at = now + Duration::from_secs(5);
                return Err(error);
            }
            self.revision = inbox.revision();
        }
        Ok(())
    }

    fn save(&self, inbox: &Inbox) -> io::Result<()> {
        let directory = directory(&self.path)?;
        let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
        {
            let mut output = BufWriter::new(temporary.as_file_mut());
            output.write_all(&self.scope)?;
            inbox
                .write_snapshot(&mut output)
                .map_err(io::Error::other)?;
            output.flush()?;
        }
        if temporary.as_file().metadata()?.len() > MAX_CACHE_BYTES {
            return Err(io::Error::other("Inbox cache exceeds its size limit"));
        }
        temporary.as_file().sync_all()?;
        temporary.persist(&self.path).map_err(|error| error.error)?;
        #[cfg(unix)]
        File::open(directory)?.sync_all()?;
        Ok(())
    }
}

fn directory(path: &Path) -> io::Result<&Path> {
    path.parent().ok_or(io::ErrorKind::InvalidInput.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rauna_app::inbox::{Change, demo_inbox};
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn restores_read_state_and_cursor_and_persists_an_unsend() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("inbox-cache");
        let scope = scope("https://demo.invalid", "test-token");
        let mut received = demo_inbox();
        received.mark_read("2");
        {
            let mut cache = Cache::open(path.clone(), scope).unwrap();
            assert!(Cache::open(path.clone(), scope).is_err());
            cache.checkpoint(&received, Instant::now()).unwrap();
            #[cfg(unix)]
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        {
            let mut cache = Cache::open(path.clone(), scope).unwrap();
            let mut restored = cache.load().unwrap();
            assert_eq!(restored.cursor, 3);
            assert_eq!(
                restored.messages("demo-mama")[0].text,
                received.messages("demo-mama")[0].text
            );
            assert!(!restored.is_unread("2"));
            assert!(restored.is_unread("1"));
            restored.apply(
                restored.contacts.clone(),
                vec![Change::Deleted("2".into())],
                4,
            );
            cache.checkpoint(&restored, Instant::now()).unwrap();
        }
        let restored = Cache::open(path, scope).unwrap().load().unwrap();
        assert_eq!(restored.cursor, 4);
        assert_eq!(restored.messages("demo-mama").len(), 1);
        assert_eq!(restored.messages("demo-mama")[0].id, "1");
    }

    #[test]
    fn separates_connections_and_tolerates_a_corrupt_snapshot_on_next_sync() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("inbox-cache");
        let a = scope("https://demo.invalid", "token-a");
        let b = scope("https://demo.invalid", "token-b");
        let received = demo_inbox();
        Cache::open(path.clone(), a)
            .unwrap()
            .checkpoint(&received, Instant::now())
            .unwrap();
        assert!(
            Cache::open(path.clone(), b)
                .unwrap()
                .load()
                .unwrap()
                .contacts
                .is_empty()
        );

        let mut cache = Cache::open(path.clone(), a).unwrap();
        fs::write(&path, a).unwrap();
        assert!(cache.load().is_err());
        cache.checkpoint(&received, Instant::now()).unwrap();
        assert_eq!(cache.load().unwrap().cursor, received.cursor);
    }
}
