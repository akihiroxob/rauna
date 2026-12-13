use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::{Duration, Instant};

use rauna_app::inbox::{
    Inbox,
    api::{self, PageUpdate},
};
use ureq::http::Uri;

#[derive(Clone)]
pub struct Client {
    agent: ureq::Agent,
    url: String,
    authorization: String,
}

impl Client {
    pub fn from_env() -> Result<Option<Self>, &'static str> {
        match (
            std::env::var("RAUNA_INBOX_URL").ok(),
            std::env::var("RAUNA_INBOX_TOKEN").ok(),
        ) {
            (None, None) => Ok(None),
            (Some(url), Some(token)) => Self::new(&url, &token).map(Some),
            _ => Err("Set both RAUNA_INBOX_URL and RAUNA_INBOX_TOKEN"),
        }
    }

    fn new(url: &str, token: &str) -> Result<Self, &'static str> {
        let invalid_url = "The inbox URL must be an HTTPS origin or a loopback HTTP origin";
        let uri: Uri = url.parse().map_err(|_| invalid_url)?;
        let allowed = match uri.scheme_str() {
            Some("https") => uri.host().is_some(),
            Some("http") => matches!(uri.host(), Some("127.0.0.1" | "[::1]")),
            _ => false,
        };
        if !allowed || uri.path() != "/" || uri.query().is_some() || url.contains('@') {
            return Err(invalid_url);
        }
        if !api::valid_token(token) {
            return Err("The inbox token must be a 43-character Base64URL string");
        }
        let agent = ureq::Agent::config_builder()
            .max_redirects(0)
            .proxy(None)
            .timeout_global(Some(Duration::from_secs(4)))
            .build()
            .into();
        Ok(Self {
            agent,
            url: url.trim_end_matches('/').into(),
            authorization: format!("Bearer {token}"),
        })
    }

    fn get(&self, path: &str) -> Result<Vec<u8>, ()> {
        let response = self
            .agent
            .get(format!("{}{path}", self.url))
            .header("Authorization", &self.authorization)
            .call()
            .map_err(|_| ())?;
        if response.status() != 200 {
            return Err(());
        }
        response
            .into_body()
            .into_with_config()
            .limit(256 * 1024)
            .read_to_vec()
            .map_err(|_| ())
    }

    pub fn cache_scope(&self) -> crate::inbox_cache::Scope {
        crate::inbox_cache::scope(&self.url, &self.authorization)
    }

    fn sync(&self, after: u64) -> Result<PageUpdate, ()> {
        let page = self.get(&format!("/v1/sync?after={after}&limit=12"))?;
        let contacts = self.get("/v1/contacts")?;
        api::decode(after, &page, &contacts).map_err(|_| ())
    }
}

pub struct Sync {
    client: Client,
    pending: Option<Receiver<Result<PageUpdate, ()>>>,
    next: Instant,
    retry: Duration,
}

impl Sync {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            pending: None,
            next: Instant::now(),
            retry: Duration::from_secs(5),
        }
    }

    pub fn tick(
        &mut self,
        inbox: &mut Inbox,
        enabled: bool,
        refresh: bool,
        open: bool,
    ) -> Option<bool> {
        let now = Instant::now();
        if let Some(pending) = &self.pending {
            let result = match pending.try_recv() {
                Ok(result) => result,
                Err(TryRecvError::Empty) => return None,
                Err(TryRecvError::Disconnected) => Err(()),
            };
            self.pending = None;
            return Some(match result {
                Ok(update) => {
                    self.next = now
                        + if update.has_more {
                            Duration::ZERO
                        } else {
                            Duration::from_secs(if open { 5 } else { 15 })
                        };
                    self.retry = Duration::from_secs(5);
                    inbox.apply(update.contacts, update.changes, update.cursor);
                    inbox.retain_recent(100);
                    true
                }
                Err(()) => {
                    self.next = now + self.retry;
                    self.retry = (self.retry * 2).min(Duration::from_secs(60));
                    false
                }
            });
        }
        if enabled && (refresh || now >= self.next) {
            let client = self.client.clone();
            let after = inbox.cursor;
            let (sender, receiver) = mpsc::channel();
            self.pending = Some(receiver);
            std::thread::spawn(move || {
                let _ = sender.send(client.sync(after));
            });
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permits_only_tls_or_loopback_with_a_device_token() {
        let token = "A".repeat(43);
        assert!(Client::new("http://127.0.0.1:8787", &token).is_ok());
        assert!(Client::new("http://[::1]:8787", &token).is_ok());
        assert!(Client::new("https://example.test", &token).is_ok());
        assert!(Client::new("http://example.test", &token).is_err());
        assert!(Client::new("https://example.test/path", &token).is_err());
        assert!(Client::new("https://example.test", "secret").is_err());
    }

    #[test]
    #[ignore = "requires the local LINE demo Worker"]
    fn syncs_the_demo_worker_message() {
        let client = Client::from_env().unwrap().unwrap();
        let mut inbox = Inbox::default();
        let first = client.sync(inbox.cursor).unwrap();
        inbox.apply(first.contacts, first.changes, first.cursor);
        assert_eq!(inbox.contacts[0].name, "ママ");
        assert_eq!(
            inbox.messages("demo-mama")[0].text,
            "おかえり！\nおやつは台所にあるよ。"
        );
        assert!(inbox.has_unread());
        let next = client.sync(inbox.cursor).unwrap();
        assert_eq!(next.cursor, inbox.cursor);
        assert!(next.changes.is_empty());
    }
}
