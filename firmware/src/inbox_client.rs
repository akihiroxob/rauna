use std::sync::Mutex;
use std::sync::atomic::Ordering;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use esp_idf_svc::hal::{cpu::Core, task::thread::ThreadSpawnConfiguration};
use esp_idf_svc::http::{
    Method,
    client::{Configuration, EspHttpConnection, FollowRedirectsPolicy},
};
use esp_idf_svc::nvs::EspDefaultNvs;
use esp_idf_svc::sys::{EspError, esp_crt_bundle_attach, esp_fill_random, vTaskPrioritySet};
use rauna_app::inbox::{
    Inbox,
    api::{self, ConvertTask, PageUpdate, SendRequest, SendResult, SendTask},
    cache,
    compose::ConversionRequest,
};
use rauna_app::talk::voice::{self, Call, Response, Transport};

use crate::inbox_cache::Cache;

const MAX_BODY: usize = 48 * 1024;
const HISTORY_LIMIT: usize = 12;
const TIMEOUT: Duration = Duration::from_secs(5);
const CONVERSION_TIMEOUT: Duration = Duration::from_secs(12);
const TRANSCRIPTION_TIMEOUT: Duration = Duration::from_secs(30);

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

    fn connection(timeout: Duration) -> Result<EspHttpConnection, EspError> {
        EspHttpConnection::new(&Configuration {
            timeout: Some(timeout),
            follow_redirects_policy: FollowRedirectsPolicy::FollowNone,
            crt_bundle_attach: Some(esp_crt_bundle_attach),
            buffer_size: Some(2048),
            ..Default::default()
        })
    }

    fn send(&self, request: SendRequest) -> Result<bool, EspError> {
        let mut connection = Self::connection(TIMEOUT)?;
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

    fn convert(&self, reading: &str) -> Result<Option<Vec<u8>>, EspError> {
        let mut connection = Self::connection(CONVERSION_TIMEOUT)?;
        let url = format!("{}/v1/rauna/convert", self.origin);
        let body = api::conversion_json(reading);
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
        if connection.status() != 200 {
            println!("Conversion was not available: {}", connection.status());
            return Ok(None);
        }
        Ok(read_body(&mut connection, 4096))
    }

    fn get(&self, connection: &mut EspHttpConnection, path: &str) -> Result<Vec<u8>, ()> {
        let url = format!("{}{path}", self.origin);
        connection
            .initiate_request(Method::Get, &url, &[("Authorization", &self.authorization)])
            .map_err(|_| ())?;
        connection.initiate_response().map_err(|_| ())?;
        if connection.status() != 200 {
            return Err(());
        }
        read_body(connection, MAX_BODY).ok_or(())
    }

    fn talk(&self, call: &Call) -> Result<Option<Response>, EspError> {
        // 会話中は、部屋の滑らかさよりも返事の早さを優先する。
        unsafe { vTaskPrioritySet(std::ptr::null_mut(), 5) };
        let url = format!("{}{}", self.origin, call.path());
        let mut connection;
        if let Some(audio) = &call.audio {
            let mut recording = audio.recording.lock().unwrap();
            let wav = recording.wav();
            let length = wav.len().to_string();
            // 文字起こしが済むまで応答が返らない。
            connection = Self::connection(TRANSCRIPTION_TIMEOUT)?;
            let mut headers = vec![
                ("Authorization", self.authorization.as_str()),
                ("Content-Type", "audio/wav"),
                ("Content-Length", length.as_str()),
                ("X-Request-Id", call.request.as_str()),
                ("X-Conversation-Id", audio.conversation.as_str()),
            ];
            if audio.nickname {
                headers.push(("X-Milna-Asked", "nickname"));
            }
            connection.initiate_request(Method::Post, &url, &headers)?;
            connection.write_all(wav)?;
            audio.uploaded.store(true, Ordering::Release);
        } else {
            connection = Self::connection(TIMEOUT)?;
            let headers = [("Authorization", self.authorization.as_str())];
            connection.initiate_request(Method::Get, &url, &headers)?;
        }
        connection.initiate_response()?;
        let status = connection.status();
        Ok(read_body(&mut connection, voice::MAX_BODY).map(|body| Response { status, body }))
    }

    fn sync(&self, after: u64) -> Result<PageUpdate, ()> {
        let started = Instant::now();
        // つなぐたびに暗号の計算で数秒かかるので、1つの接続で続けて尋ねる。
        let mut connection = Self::connection(TIMEOUT).map_err(|_| ())?;
        let page = self.get(
            &mut connection,
            &format!("/v1/sync?after={after}&limit=1&include_sent=1"),
        )?;
        let contacts = self.get(&mut connection, "/v1/contacts")?;
        println!("Inbox sync: {} ms", started.elapsed().as_millis());
        api::decode(after, &page, &contacts).map_err(|_| ())
    }
}

impl Transport for Credentials {
    fn call(&self, call: Call) -> Option<Response> {
        self.talk(&call).unwrap_or_else(|error| {
            println!("Voice request failed: {error}");
            None
        })
    }

    fn random(&self) -> Option<[u8; 16]> {
        Some(random())
    }
}

/// 通信の準備は暗号の計算で数秒かかる。Rust のスレッドは描画とタッチより優先されるので、
/// このあと呼び出し元から作るスレッドは、UI と別のコアの空き時間で動かす。
pub fn yield_to_screen() -> Result<(), EspError> {
    ThreadSpawnConfiguration {
        priority: 1,
        pin_to_core: Some(Core::Core1),
        ..Default::default()
    }
    .set()
}

fn read_body(connection: &mut EspHttpConnection, limit: usize) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    let mut chunk = [0; 1024];
    loop {
        let length = connection.read(&mut chunk).ok()?;
        if length == 0 {
            return Some(body);
        }
        if body.len() + length > limit {
            return None;
        }
        body.extend_from_slice(&chunk[..length]);
    }
}

pub struct Sync {
    credentials: Credentials,
    cache: Cache,
    pending: Option<JoinHandle<Result<PageUpdate, ()>>>,
    sending: Option<SendTask>,
    converting: Option<ConvertTask>,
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
            converting: None,
            next: Instant::now(),
            retry: Duration::from_secs(5),
            connected: false,
        };
        (sync, inbox)
    }

    pub fn can_send(&self) -> bool {
        self.pending.is_none() && self.sending.is_none() && self.converting.is_none()
    }

    pub fn is_sending(&self) -> bool {
        self.sending.is_some()
    }

    pub fn start_send(&mut self, request: SendRequest) -> Result<(), SendResult> {
        let credentials = self.credentials.clone();
        self.sending = Some(SendTask::start(request, move |request| {
            credentials.send(request).unwrap_or(false)
        })?);
        Ok(())
    }

    pub fn start_conversion(&mut self, request: ConversionRequest) {
        let credentials = self.credentials.clone();
        self.converting = Some(ConvertTask::start(request, move |reading| {
            credentials.convert(reading).unwrap_or_else(|error| {
                println!("Conversion failed: {error}");
                None
            })
        }));
    }

    pub fn poll_conversion(&mut self) -> Option<(u32, Vec<String>)> {
        let result = self.converting.as_mut()?.poll()?;
        self.converting = None;
        Some(result)
    }

    pub fn poll_send(&mut self) -> Option<SendResult> {
        let result = self.sending.as_mut()?.poll()?;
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
        if self.sending.is_some() || self.converting.is_some() {
            return None;
        }
        let reconnected = !std::mem::replace(&mut self.connected, ready) && ready;
        let now = Instant::now();
        if let Some(pending) = &self.pending {
            // 通信中は描画を続け、完了後に一度だけ結果を取り出す。
            if !pending.is_finished() {
                return None;
            }
            let result = self.pending.take().unwrap().join().unwrap_or(Err(()));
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
            // Xtensa では mpsc の生成時にスタックの再整列が入り、
            // 割り込み時にレジスタの退避先がずれる。結果はスレッドから直接返す。
            let config = self.credentials.clone();
            let after = inbox.cursor;
            let Ok(worker) = std::thread::Builder::new()
                .name("rauna-inbox".into())
                .stack_size(16384)
                .spawn(move || config.sync(after))
            else {
                return self.failed(now);
            };
            self.pending = Some(worker);
        }
        None
    }

    fn failed(&mut self, now: Instant) -> Option<bool> {
        self.next = now + self.retry;
        self.retry = (self.retry * 2).min(Duration::from_secs(60));
        Some(false)
    }
}

fn random() -> [u8; 16] {
    let mut bytes = [0; 16];
    // Wi-Fi 接続中は ESP32-S3 のハードウェア RNG を使える。
    unsafe { esp_fill_random(bytes.as_mut_ptr().cast(), bytes.len()) };
    bytes
}

pub fn send_key() -> Option<String> {
    Some(api::send_key(random()))
}
