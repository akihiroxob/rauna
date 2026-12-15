use std::sync::Mutex;
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::{Duration, Instant};

use esp_idf_svc::http::{
    Method,
    client::{Configuration, EspHttpConnection, FollowRedirectsPolicy},
};
use esp_idf_svc::nvs::EspDefaultNvs;
use esp_idf_svc::sys::{EspError, esp_crt_bundle_attach, esp_fill_random};
use rauna_app::inbox::{
    Inbox,
    api::{self, PageUpdate, SendRequest, SendResult, SendTask},
    cache,
};

use crate::inbox_cache::Cache;

const MAX_BODY: usize = 48 * 1024;
const HISTORY_LIMIT: usize = 12;

#[derive(Clone)]
pub struct Credentials {
    origin: String,
    authorization: String,
}

impl Credentials {
    pub fn load(nvs: &EspDefaultNvs) -> Result<Option<Self>, EspError> {
        let mut bytes = [0; 300];
        let Some(config) = nvs.get_str("inbox-config", &mut bytes)? else {
            return Ok(None);
        };
        Ok(Self::parse(config))
    }

    pub fn parse(config: &str) -> Option<Self> {
        let (origin, token) = config.split_once('\n')?;
        let authority = origin.strip_prefix("https://")?.trim_end_matches('/');
        let host = if let Some((host, port)) = authority.split_once(':') {
            port.parse::<u16>().ok().filter(|port| *port != 0)?;
            host
        } else {
            authority
        };
        if host.is_empty()
            || !host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
            || !api::valid_token(token)
        {
            return None;
        }
        Some(Self {
            origin: origin.trim_end_matches('/').into(),
            authorization: format!("Bearer {token}"),
        })
    }

    fn connection() -> Result<EspHttpConnection, EspError> {
        EspHttpConnection::new(&Configuration {
            timeout: Some(Duration::from_secs(5)),
            follow_redirects_policy: FollowRedirectsPolicy::FollowNone,
            crt_bundle_attach: Some(esp_crt_bundle_attach),
            buffer_size: Some(2048),
            ..Default::default()
        })
    }

    fn send(&self, request: SendRequest) -> Result<bool, EspError> {
        let mut connection = Self::connection()?;
        let url = format!("{}/v1/messages", self.origin);
        let body = request.json();
        let length = body.len().to_string();
        connection.initiate_request(
            Method::Post,
            &url,
            &[
                ("Authorization", &self.authorization),
                ("Content-Type", "application/json"),
                ("Content-Length", &length),
            ],
        )?;
        connection.write_all(&body)?;
        connection.initiate_response()?;
        Ok(connection.status() == 204)
    }

    fn get(&self, path: &str) -> Result<Vec<u8>, ()> {
        let mut connection = Self::connection().map_err(|_| ())?;
        let url = format!("{}{path}", self.origin);
        connection
            .initiate_request(Method::Get, &url, &[("Authorization", &self.authorization)])
            .map_err(|_| ())?;
        connection.initiate_response().map_err(|_| ())?;
        if connection.status() != 200 {
            return Err(());
        }
        let mut body = Vec::new();
        let mut chunk = [0; 1024];
        loop {
            let length = connection.read(&mut chunk).map_err(|_| ())?;
            if length == 0 {
                return Ok(body);
            }
            if body.len() + length > MAX_BODY {
                return Err(());
            }
            body.extend_from_slice(&chunk[..length]);
        }
    }

    fn sync(&self, after: u64) -> Result<PageUpdate, ()> {
        crate::trace_stack("sync start");
        let page = self.get(&format!("/v1/sync?after={after}&limit=1&include_sent=1"))?;
        crate::trace_stack("sync page read");
        let contacts = self.get("/v1/contacts")?;
        crate::trace_stack("sync contacts read");
        api::decode(after, &page, &contacts).map_err(|_| ())
    }
}

pub struct Sync {
    credentials: Credentials,
    cache: Cache,
    pending: Option<Receiver<Result<PageUpdate, ()>>>,
    sending: Option<SendTask>,
    next: Instant,
    retry: Duration,
    connected: bool,
}

impl Sync {
    pub fn new(credentials: Credentials, store: &EspDefaultNvs) -> (Self, Inbox) {
        let cache = Cache::new(cache::scope(
            &credentials.origin,
            &credentials.authorization,
        ));
        let inbox = cache.load(store).unwrap_or_else(|error| {
            println!("Inbox cache could not be read: {error}");
            Inbox::default()
        });
        let sync = Self {
            credentials,
            cache,
            pending: None,
            sending: None,
            next: Instant::now(),
            retry: Duration::from_secs(5),
            connected: false,
        };
        (sync, inbox)
    }

    pub fn can_send(&self) -> bool {
        self.pending.is_none() && self.sending.is_none()
    }

    pub fn start_send(&mut self, request: SendRequest) -> Result<(), SendResult> {
        let credentials = self.credentials.clone();
        self.sending = Some(SendTask::start(request, move |request| {
            credentials.send(request).unwrap_or(false)
        })?);
        Ok(())
    }

    pub fn poll_send(&mut self) -> Option<SendResult> {
        let result = self.sending.as_ref()?.poll()?;
        self.sending = None;
        self.next = Instant::now();
        Some(result)
    }

    pub fn checkpoint(&mut self, store: &Mutex<EspDefaultNvs>, inbox: &mut Inbox) {
        if let Err(error) = self.cache.checkpoint(store, inbox) {
            println!("Inbox read state could not be saved: {error}");
        }
    }

    pub fn tick(
        &mut self,
        store: &Mutex<EspDefaultNvs>,
        inbox: &mut Inbox,
        ready: bool,
        opened: bool,
        viewing: bool,
    ) -> Option<bool> {
        // 同期と送信で TLS 接続や通信スレッドを同時に増やさない。
        if self.sending.is_some() {
            return None;
        }
        let reconnected = !std::mem::replace(&mut self.connected, ready) && ready;
        let now = Instant::now();
        if let Some(pending) = &self.pending {
            let result = match pending.try_recv() {
                Ok(result) => result,
                Err(TryRecvError::Empty) => return None,
                Err(TryRecvError::Disconnected) => Err(()),
            };
            self.pending = None;
            match result {
                Ok(page) => {
                    let mut next = inbox.clone();
                    next.apply(page.contacts, page.changes, page.cursor);
                    next.retain_recent(HISTORY_LIMIT);
                    // 保存が成功してから本文とカーソルを一緒に進める。
                    if let Err(error) = self.cache.save(store, &mut next) {
                        println!("Inbox page could not be saved: {error}");
                        return self.failed(now);
                    }
                    *inbox = next;
                    self.next = now
                        + if page.has_more {
                            Duration::ZERO
                        } else {
                            api::poll_interval(viewing)
                        };
                    self.retry = Duration::from_secs(5);
                    return Some(true);
                }
                Err(()) => return self.failed(now),
            }
        }
        if ready && (opened || reconnected || now >= self.next) {
            let (sender, receiver) = mpsc::channel();
            let config = self.credentials.clone();
            let after = inbox.cursor;
            if std::thread::Builder::new()
                .name("rauna-inbox".into())
                .stack_size(16384)
                .spawn(move || {
                    let result = config.sync(after);
                    crate::trace_stack("sync result ready");
                    let _ = sender.send(result);
                })
                .is_err()
            {
                return self.failed(now);
            }
            self.pending = Some(receiver);
        }
        None
    }

    fn failed(&mut self, now: Instant) -> Option<bool> {
        self.next = now + self.retry;
        self.retry = (self.retry * 2).min(Duration::from_secs(60));
        Some(false)
    }
}

pub fn send_key() -> Option<String> {
    let mut bytes = [0; 16];
    // Wi-Fi 接続中は ESP32-S3 のハードウェア RNG を使える。
    unsafe { esp_fill_random(bytes.as_mut_ptr().cast(), bytes.len()) };
    Some(api::send_key(bytes))
}
