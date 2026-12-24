//! 録音を会話 API へ送り、文字起こしと返事を受け取るまでの手順。
//!
//! 通信そのものは `Transport` に任せる。同じ発言は同じ ID で送り直すので、
//! 途中で切れても二重に話したことにはならない。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;

use super::{Failure, Update};
use crate::{audio::Recording, inbox::api};

/// 返事を確かめる間隔。待つほど延ばす。
const FIRST_DELAY: Duration = Duration::from_secs(1);
const LAST_DELAY: Duration = Duration::from_secs(4);
/// 続けて失敗したら、あきらめて本人に知らせる回数。
const ATTEMPTS: u8 = 3;
/// 送信が終わるのを、眠らずに待つ上限。
const UPLOAD_LIMIT: Duration = Duration::from_secs(60);
/// これより前の発言の返事は、起きたあとに出さない。
const RESUME_LIMIT: Duration = Duration::from_secs(60 * 60);
pub const MAX_BODY: usize = 16 * 1024;

/// 1回の通信。`audio` があれば音声を送り、なければ結果を尋ねる。
pub struct Call {
    pub request: String,
    pub audio: Option<Audio>,
}

#[derive(Clone)]
pub struct Audio {
    pub conversation: String,
    pub recording: Arc<Mutex<Recording>>,
    /// 音声を送り終えたら `true` にする。
    pub uploaded: Arc<AtomicBool>,
    /// 初めて会ったときに聞いた呼び名への答え。Worker はミルナの質問を履歴に足してから答える。
    pub nickname: bool,
}

impl Call {
    pub fn path(&self) -> String {
        match self.audio {
            Some(_) => "/v1/rauna/voice".into(),
            None => format!("/v1/rauna/voice/{}", self.request),
        }
    }
}

pub struct Response {
    pub status: u16,
    pub body: Vec<u8>,
}

pub trait Transport: Send + Sync {
    /// 応答が届かなければ `None` を返す。失敗を表す状態コードの応答も、そのまま返す。
    fn call(&self, call: Call) -> Option<Response>;
    fn random(&self) -> Option<[u8; 16]>;
    /// 通信するスレッドのスタック。
    fn stack_size(&self) -> usize {
        16384
    }
}

#[derive(Default, Deserialize)]
struct Body {
    #[serde(default)]
    status: Status,
    #[serde(default)]
    retryable: bool,
    transcript: Option<String>,
    reply: Option<Reply>,
    #[serde(rename = "errorCode")]
    error: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Completed,
    Failed,
    /// `transcribing`・`pending`・`processing` と、今後増える途中の状態。
    #[default]
    #[serde(other)]
    Working,
}

#[derive(Deserialize)]
struct Reply {
    text: String,
}

struct Exchange {
    request: String,
    /// 文字起こしが確定するまで持ち、送り直しに使う。
    audio: Option<Audio>,
    upload: bool,
    started: Instant,
    next: Instant,
    delay: Duration,
    failures: u8,
    received: bool,
    heard: bool,
    nickname: bool,
}

impl Exchange {
    fn new(request: String, audio: Option<Audio>, now: Instant) -> Self {
        Self {
            nickname: audio.as_ref().is_some_and(|audio| audio.nickname),
            request,
            upload: audio.is_some(),
            audio,
            started: now,
            next: now,
            delay: FIRST_DELAY,
            failures: 0,
            received: false,
            heard: false,
        }
    }

    fn call(&self) -> Call {
        Call {
            request: self.request.clone(),
            audio: self.audio.clone().filter(|_| self.upload),
        }
    }

    fn wait(&mut self, now: Instant) {
        self.next = now + self.delay;
        self.delay = (self.delay * 5 / 4).min(LAST_DELAY);
    }

    /// 続けて失敗していなければ、間をあけてもう一度試す。
    fn retry(&mut self, upload: bool, now: Instant) -> Option<Update> {
        self.failures += 1;
        if self.failures < ATTEMPTS {
            self.upload = upload;
            self.wait(now);
            return None;
        }
        // 文字起こしが済んでいれば、返事だけをあとで確かめられる。
        Some(Update::Failed(if self.heard {
            Failure::Timeout
        } else {
            Failure::Network
        }))
    }

    fn receive(&mut self, response: Option<Response>, now: Instant) -> Option<Update> {
        // 応答だけが届かなかったかもしれないので、送り直す前に結果を尋ねる。
        let Some(response) = response else {
            return self.retry(false, now);
        };
        let body: Option<Body> = serde_json::from_slice(&response.body).ok();
        let failed = |failure| Some(Update::Failed(failure));
        let body = match (response.status, body) {
            (401 | 403, _) => return failed(Failure::Unavailable),
            // まだ届いていない。音声がなければ、届く見込みもない。
            (404, _) if self.audio.is_some() => return self.retry(true, now),
            (404 | 409, _) => return failed(Failure::Network),
            (200 | 202 | 400 | 503, Some(body)) => body,
            (400 | 413, None) => return failed(Failure::Unavailable),
            _ => return self.retry(self.upload, now),
        };
        if body.error.as_deref() == Some("NO_SPEECH") {
            return failed(Failure::NoSpeech);
        }
        match body.status {
            Status::Completed => match body.reply {
                Some(reply) => return Some(Update::Reply(reply.text)),
                None => return failed(Failure::Network),
            },
            Status::Failed if body.retryable && self.audio.is_some() => {
                return self.retry(true, now);
            }
            Status::Failed => return failed(Failure::Network),
            // 受け付けられなかった要求には、状態が付かない。
            Status::Working if response.status == 400 => return failed(Failure::Unavailable),
            Status::Working if response.status == 503 => return self.retry(self.upload, now),
            Status::Working => {}
        }
        self.failures = 0;
        self.upload = false;
        self.wait(now);
        let heard = body.transcript.filter(|_| !self.heard)?;
        self.audio = None;
        self.heard = true;
        self.delay = FIRST_DELAY;
        self.next = now + self.delay;
        Some(Update::Heard(heard))
    }
}

struct Running {
    /// 会話を離れたあとに終わった通信の結果は使わない。
    request: String,
    worker: JoinHandle<Option<Response>>,
}

/// 会話 API との通信。1件ずつ進め、画面を離れても通信中のスレッドは終わるまで持つ。
pub struct Voice {
    transport: Arc<dyn Transport>,
    conversation: Option<String>,
    exchange: Option<Exchange>,
    running: Option<Running>,
    /// 呼び名を聞いたあと、まだ答えの返事を受け取っていない。
    nickname: bool,
    /// 呼び名への答えの返事を受け取った。保存したら `false` に戻す。
    named: bool,
}

impl Voice {
    pub fn new(transport: Arc<dyn Transport>) -> Self {
        Self {
            transport,
            conversation: None,
            exchange: None,
            running: None,
            nickname: false,
            named: false,
        }
    }

    /// ミルナが呼び名を聞いた。次に送る録音を、その答えとして送る。
    pub fn ask_nickname(&mut self) {
        self.nickname = true;
    }

    /// 呼び名への答えの返事を受け取ったら、一度だけ `true` を返す。
    pub fn take_named(&mut self) -> bool {
        std::mem::take(&mut self.named)
    }

    /// 録音を送り始める。ID を作れないときは `false`。
    pub fn send(&mut self, recording: Recording, time: SystemTime, now: Instant) -> bool {
        let request = || Some(request_id(time, self.transport.random()?));
        let Some(request) = request() else {
            return false;
        };
        if self.conversation.is_none() {
            self.conversation = self.transport.random().map(api::send_key);
        }
        let Some(conversation) = self.conversation.clone() else {
            return false;
        };
        let audio = Audio {
            conversation,
            recording: Arc::new(Mutex::new(recording)),
            uploaded: Arc::default(),
            nickname: self.nickname,
        };
        self.exchange = Some(Exchange::new(request, Some(audio), now));
        true
    }

    /// 眠る前に送った発言の返事を尋ねる。古い発言なら `false`。
    pub fn resume(&mut self, request: String, time: SystemTime, now: Instant) -> bool {
        let recent = sent_at(&request)
            .is_some_and(|sent| time.duration_since(sent).unwrap_or_default() < RESUME_LIMIT);
        if recent {
            self.exchange = Some(Exchange::new(request, None, now));
        }
        recent
    }

    /// 待つのをやめたあとで、もう一度確かめる。
    pub fn check(&mut self, now: Instant) -> bool {
        let Some(exchange) = &mut self.exchange else {
            return false;
        };
        exchange.failures = 0;
        exchange.delay = FIRST_DELAY;
        exchange.next = now;
        // 画面は文字起こしの待ちに戻るので、聞き取った言葉をもう一度伝える。
        exchange.heard = false;
        true
    }

    pub fn cancel(&mut self) {
        self.exchange = None;
    }

    /// 返事を受け取っていない発言の ID。眠っても続けられるように保存する。
    pub fn pending(&self) -> Option<&str> {
        self.exchange
            .as_ref()
            .map(|exchange| exchange.request.as_str())
    }

    /// 通信中か。TLS 接続を同時に増やさないために使う。
    pub fn is_busy(&self) -> bool {
        self.running.is_some()
    }

    /// 文字起こしが確定するまでは、送り直す合間でも、眠ると音声が失われる。
    pub fn is_uploading(&self, now: Instant) -> bool {
        self.exchange.as_ref().is_some_and(|exchange| {
            exchange.audio.is_some() && now.duration_since(exchange.started) < UPLOAD_LIMIT
        })
    }

    /// 通信を進める。`free` が偽の間は、新しい通信を始めない。
    pub fn poll(&mut self, free: bool, now: Instant) -> Option<Update> {
        if let Some(running) = &self.running {
            if !running.worker.is_finished() {
                return self.uploaded();
            }
            let running = self.running.take()?;
            let response = running.worker.join().unwrap_or(None);
            let exchange = self
                .exchange
                .as_mut()
                .filter(|exchange| exchange.request == running.request)?;
            let update = exchange.receive(response, now);
            if exchange.nickname && matches!(update, Some(Update::Reply(_))) {
                self.nickname = false;
                self.named = true;
            }
            // 返事の待ちすぎは、同じ ID であとから確かめられるように残す。
            if matches!(&update, Some(Update::Reply(_) | Update::Failed(_)))
                && update != Some(Update::Failed(Failure::Timeout))
            {
                self.exchange = None;
            }
            return update;
        }
        let exchange = self.exchange.as_mut()?;
        if !free || now < exchange.next {
            return None;
        }
        let call = exchange.call();
        let request = exchange.request.clone();
        let uploading = call.audio.is_some();
        let transport = Arc::clone(&self.transport);
        // LINE と同じ理由で mpsc を使わず、結果はスレッドの戻り値で受け取る。
        let worker = thread::Builder::new()
            .name("rauna-voice".into())
            .stack_size(transport.stack_size())
            .spawn(move || transport.call(call));
        match worker {
            Ok(worker) => {
                self.running = Some(Running { request, worker });
                None
            }
            Err(_) => exchange.retry(uploading, now).inspect(|_| {
                self.exchange = None;
            }),
        }
    }

    /// 音声を送り終えたことを、一度だけ伝える。
    fn uploaded(&mut self) -> Option<Update> {
        let exchange = self.exchange.as_mut()?;
        let uploaded = exchange.audio.as_ref()?.uploaded.load(Ordering::Acquire);
        (uploaded && !std::mem::replace(&mut exchange.received, uploaded))
            .then_some(Update::Received)
    }
}

/// UUIDv7。先頭に送った時刻が入る。
fn request_id(time: SystemTime, mut bytes: [u8; 16]) -> String {
    let millis = time
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    bytes[..6].copy_from_slice(&millis.to_be_bytes()[2..]);
    api::uuid(bytes, 7)
}

fn sent_at(request: &str) -> Option<SystemTime> {
    let digits = [request.get(..8)?, request.get(9..13)?].concat();
    let millis = u64::from_str_radix(&digits, 16).ok()?;
    Some(UNIX_EPOCH + Duration::from_millis(millis))
}

#[cfg(test)]
mod tests;
