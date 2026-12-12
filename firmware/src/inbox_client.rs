use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::{Duration, Instant};

use esp_idf_svc::http::{
    Method,
    client::{Configuration, EspHttpConnection, FollowRedirectsPolicy},
};
use esp_idf_svc::nvs::EspDefaultNvs;
use esp_idf_svc::sys::{EspError, esp_crt_bundle_attach};
use rauna_app::inbox::{
    Inbox,
    api::{self, PageUpdate},
};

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

    fn get(&self, path: &str) -> Result<Vec<u8>, ()> {
        let mut connection = EspHttpConnection::new(&Configuration {
            timeout: Some(Duration::from_secs(5)),
            follow_redirects_policy: FollowRedirectsPolicy::FollowNone,
            crt_bundle_attach: Some(esp_crt_bundle_attach),
            buffer_size: Some(2048),
            ..Default::default()
        })
        .map_err(|_| ())?;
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
        let page = self.get(&format!("/v1/sync?after={after}&limit=1"))?;
        let contacts = self.get("/v1/contacts")?;
        api::decode(after, &page, &contacts).map_err(|_| ())
    }
}

pub struct Sync {
    credentials: Credentials,
    pending: Option<Receiver<Result<PageUpdate, ()>>>,
    next: Instant,
    retry: Duration,
    connected: bool,
}

impl Sync {
    pub fn new(credentials: Credentials) -> Self {
        Self {
            credentials,
            pending: None,
            next: Instant::now(),
            retry: Duration::from_secs(5),
            connected: false,
        }
    }

    pub fn tick(
        &mut self,
        inbox: &mut Inbox,
        ready: bool,
        opened: bool,
        viewing: bool,
    ) -> Option<bool> {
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
                    self.next = now
                        + if page.has_more {
                            Duration::ZERO
                        } else {
                            Duration::from_secs(if viewing { 5 } else { 20 })
                        };
                    self.retry = Duration::from_secs(5);
                    inbox.apply(page.contacts, page.changes, page.cursor);
                    inbox.retain_recent(HISTORY_LIMIT);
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
                    let _ = sender.send(config.sync(after));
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
