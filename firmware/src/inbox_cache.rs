use std::sync::Mutex;
use std::time::{Duration, Instant};

use esp_idf_svc::handle::RawHandle;
use esp_idf_svc::nvs::EspDefaultNvs;
use esp_idf_svc::sys::{EspError, nvs_commit, nvs_set_blob};
use rauna_app::inbox::{
    Inbox,
    cache::{self, Scope},
};

const KEY: &std::ffi::CStr = c"inbox-cache";

pub struct Cache {
    scope: Scope,
    revision: u64,
    retry_at: Instant,
}

impl Cache {
    pub fn new(scope: Scope) -> Self {
        Self {
            scope,
            revision: 0,
            retry_at: Instant::now(),
        }
    }

    pub fn load(&self, store: &EspDefaultNvs) -> Result<Inbox, String> {
        let key = KEY.to_str().unwrap();
        let Some(length) = store.blob_len(key).map_err(|error| error.to_string())? else {
            return Ok(Inbox::default());
        };
        if length > cache::MAX_BYTES {
            return Err("Inbox cache exceeds its size limit".into());
        }
        let mut data = vec![0; length];
        let Some(blob) = store
            .get_blob(key, &mut data)
            .map_err(|error| error.to_string())?
        else {
            return Ok(Inbox::default());
        };
        cache::decode(self.scope, blob).map_err(str::to_owned)
    }

    pub fn checkpoint(
        &mut self,
        store: &Mutex<EspDefaultNvs>,
        inbox: &mut Inbox,
    ) -> Result<(), String> {
        let now = Instant::now();
        if self.revision != inbox.revision() && now >= self.retry_at {
            let mut next = inbox.clone();
            if let Err(error) = self.save(store, &mut next) {
                self.retry_at = now + Duration::from_secs(5);
                return Err(error);
            }
            *inbox = next;
        }
        Ok(())
    }

    pub fn save(&mut self, store: &Mutex<EspDefaultNvs>, inbox: &mut Inbox) -> Result<(), String> {
        if self.revision == inbox.revision() {
            return Ok(());
        }
        let blob = cache::encode(self.scope, inbox).map_err(str::to_owned)?;
        let store = store.lock().unwrap();
        // set_blob() は書き込みの前に古いキーを消すため、NVS に直接上書きを頼む。
        // NVS には生きているハンドルと、有効な C 文字列・バッファを渡す。
        EspError::convert(unsafe {
            nvs_set_blob(
                store.handle(),
                KEY.as_ptr(),
                blob.as_ptr().cast(),
                blob.len(),
            )
        })
        .and_then(|()| EspError::convert(unsafe { nvs_commit(store.handle()) }))
        .map_err(|error| error.to_string())?;
        self.revision = inbox.revision();
        Ok(())
    }
}
