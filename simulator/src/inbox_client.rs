use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::time::{Duration, Instant};

use rauna_app::inbox::{
    Inbox,
    api::{self, PageUpdate, SendRequest, SendResult, SendTask},
};
use rauna_app::talk::voice::{self, Call, Response, Transport};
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
        let page = self.get(&format!("/v1/sync?after={after}&limit=12&include_sent=1"))?;
        let contacts = self.get("/v1/contacts")?;
        api::decode(after, &page, &contacts).map_err(|_| ())
    }

    fn send(&self, request: SendRequest) -> bool {
        self.agent
            .post(format!("{}/v1/messages", self.url))
            .header("Authorization", &self.authorization)
            .header("Content-Type", "application/json")
            .send(request.json().as_slice())
            .is_ok_and(|response| response.status() == 204)
    }
}

impl Client {
    fn talk(&self, call: &Call) -> Result<Response, ureq::Error> {
        let url = format!("{}{}", self.url, call.path());
        let response = if let Some(audio) = &call.audio {
            let mut recording = audio.recording.lock().unwrap();
            let request = self
                .agent
                .post(url)
                .config()
                .http_status_as_error(false)
                .timeout_global(Some(Duration::from_secs(40)))
                .build()
                .header("Authorization", &self.authorization)
                .header("Content-Type", "audio/wav")
                .header("X-Request-Id", &call.request)
                .header("X-Conversation-Id", &audio.conversation);
            let request = if audio.nickname {
                request.header("X-Milna-Asked", "nickname")
            } else {
                request
            };
            request.send(recording.wav())?
        } else {
            self.agent
                .get(url)
                .config()
                .http_status_as_error(false)
                .build()
                .header("Authorization", &self.authorization)
                .call()?
        };
        let status = response.status().as_u16();
        let body = response
            .into_body()
            .into_with_config()
            .limit(voice::MAX_BODY as u64)
            .read_to_vec()?;
        Ok(Response { status, body })
    }
}

impl Transport for Client {
    fn call(&self, call: Call) -> Option<Response> {
        self.talk(&call)
            .inspect_err(|error| eprintln!("Voice request failed: {error}"))
            .ok()
    }

    fn random(&self) -> Option<[u8; 16]> {
        random()
    }

    // Mac の通信ライブラリは、実機より多く使う。
    fn stack_size(&self) -> usize {
        1024 * 1024
    }
}

pub struct Sync {
    client: Client,
    pending: Option<Receiver<Result<PageUpdate, ()>>>,
    sending: Option<SendTask>,
    next: Instant,
    retry: Duration,
}

impl Sync {
    pub fn new(client: Client) -> Self {
        Self {
            client,
            pending: None,
            sending: None,
            next: Instant::now(),
            retry: Duration::from_secs(5),
        }
    }

    pub fn can_send(&self) -> bool {
        self.pending.is_none() && self.sending.is_none()
    }

    pub fn is_sending(&self) -> bool {
        self.sending.is_some()
    }

    pub fn start_send(&mut self, request: SendRequest) -> Result<(), SendResult> {
        let client = self.client.clone();
        self.sending = Some(SendTask::start(request, move |request| {
            client.send(request)
        })?);
        Ok(())
    }

    pub fn poll_send(&mut self) -> Option<SendResult> {
        let result = self.sending.as_mut()?.poll()?;
        self.sending = None;
        self.next = Instant::now();
        Some(result)
    }

    pub fn tick(
        &mut self,
        inbox: &mut Inbox,
        enabled: bool,
        refresh: bool,
        open: bool,
    ) -> Option<bool> {
        if self.sending.is_some() {
            return None;
        }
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
                            api::poll_interval(open)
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

fn random() -> Option<[u8; 16]> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).ok()?;
    Some(bytes)
}

pub fn send_key() -> Option<String> {
    random().map(api::send_key)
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
    #[ignore = "requires the local LINE and Milna Workers"]
    fn a_recording_is_answered_by_the_local_workers() {
        use rauna_app::audio::Recording;
        use rauna_app::talk::{Update, voice::Voice};
        use std::time::SystemTime;

        let client = Client::from_env().unwrap().unwrap();
        let mut voice = Voice::new(std::sync::Arc::new(client));
        let mut recording = Recording::new().unwrap();
        // 変化のない音は、無音として扱われる。
        recording.push(&std::array::from_fn::<_, 16_000, _>(|at| (at % 100) as i16));
        assert!(voice.send(recording, SystemTime::now(), Instant::now()));
        let request = voice.pending().unwrap().to_owned();
        let wait = |voice: &mut Voice| {
            let deadline = Instant::now() + Duration::from_secs(60);
            loop {
                if let Some(update) = voice.poll(true, Instant::now()) {
                    break update;
                }
                assert!(Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        assert!(matches!(wait(&mut voice), Update::Heard(heard) if !heard.is_empty()));
        let reply = wait(&mut voice);
        assert!(matches!(&reply, Update::Reply(reply) if !reply.is_empty()));
        assert!(voice.resume(request, SystemTime::now(), Instant::now()));
        assert_eq!(wait(&mut voice), reply);

        let mut silence = Recording::new().unwrap();
        silence.push(&[0; 16_000]);
        assert!(voice.send(silence, SystemTime::now(), Instant::now()));
        assert_eq!(
            wait(&mut voice),
            Update::Failed(rauna_app::talk::Failure::NoSpeech)
        );
    }

    #[test]
    #[ignore = "requires the local LINE demo Worker"]
    fn receives_and_replies_through_the_demo_worker() {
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

        let retry_key = send_key().unwrap();
        for _ in 0..2 {
            assert!(client.send(SendRequest {
                retry_key: retry_key.clone(),
                conversation_id: "demo-mama".into(),
                text: "ただいま！".into(),
            }));
        }
        let reply = client.sync(inbox.cursor).unwrap();
        assert_eq!(reply.changes.len(), 1);
        inbox.apply(reply.contacts, reply.changes, reply.cursor);
        let sent = inbox
            .messages("demo-mama")
            .into_iter()
            .find(|message| message.sent)
            .unwrap();
        assert_eq!(sent.text, "ただいま！");
        assert!(!inbox.is_unread(&sent.id));
        let mut saved = Vec::new();
        inbox.write_snapshot(&mut saved).unwrap();
        let saved = Inbox::read_snapshot(saved.as_slice()).unwrap();
        assert!(
            saved
                .messages("demo-mama")
                .iter()
                .any(|message| message.sent)
        );
    }
}
