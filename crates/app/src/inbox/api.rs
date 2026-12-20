use super::{Change, Contact, Message, compose::ConversionRequest};
use serde::{Deserialize, Serialize};
use std::thread::JoinHandle;
use std::time::Duration;

pub const fn poll_interval(viewing_messages: bool) -> Duration {
    Duration::from_secs(if viewing_messages { 10 } else { 60 })
}

#[derive(Deserialize)]
struct Contacts {
    contacts: Vec<WireContact>,
}

#[derive(Deserialize)]
struct WireContact {
    id: String,
    display_name: String,
}

#[derive(Deserialize)]
struct Page {
    next_cursor: u64,
    has_more: bool,
    events: Vec<Event>,
}

#[derive(Deserialize)]
struct Event {
    seq: u64,
    #[serde(flatten)]
    change: WireChange,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum WireChange {
    #[serde(rename = "message.created")]
    Created { message: WireMessage },
    #[serde(rename = "message.deleted")]
    Deleted { message_id: String },
}

#[derive(Deserialize)]
struct WireMessage {
    id: String,
    conversation_id: String,
    text: String,
    occurred_at_ms: i64,
    #[serde(default)]
    direction: Direction,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Direction {
    #[default]
    Incoming,
    Outgoing,
}

#[derive(Serialize)]
pub struct SendRequest {
    pub retry_key: String,
    pub conversation_id: String,
    pub text: String,
}

impl SendRequest {
    pub fn json(&self) -> Vec<u8> {
        serde_json::to_vec(self).expect("SendRequest contains only strings")
    }
}

/// Converts bytes from the platform RNG into the UUID format expected by LINE.
pub fn send_key(bytes: [u8; 16]) -> String {
    uuid(bytes, 4)
}

pub(crate) fn uuid(mut bytes: [u8; 16], version: u8) -> String {
    bytes[6] = (bytes[6] & 0x0f) | version << 4;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    use std::fmt::Write;
    let mut key = String::with_capacity(36);
    for (index, byte) in bytes.into_iter().enumerate() {
        if matches!(index, 4 | 6 | 8 | 10) {
            key.push('-');
        }
        write!(&mut key, "{byte:02x}").unwrap();
    }
    key
}

pub struct SendResult {
    pub key: String,
    pub accepted: bool,
}

pub struct SendTask {
    key: String,
    worker: Option<JoinHandle<bool>>,
}

impl SendTask {
    pub fn start(
        request: SendRequest,
        transmit: impl FnOnce(SendRequest) -> bool + Send + 'static,
    ) -> Result<Self, SendResult> {
        // 返信は1回で完了する。ESP32-S3 でスタックの再整列を伴う
        // mpsc チャネルを作らず、Mac でも同じ方法で結果を受け取る。
        let key = request.retry_key.clone();
        let Ok(worker) = std::thread::Builder::new()
            .name("rauna-send".into())
            .stack_size(16384)
            .spawn(move || transmit(request))
        else {
            return Err(SendResult {
                key,
                accepted: false,
            });
        };
        Ok(Self {
            key,
            worker: Some(worker),
        })
    }

    pub fn poll(&mut self) -> Option<SendResult> {
        if !self.worker.as_ref()?.is_finished() {
            return None;
        }
        let accepted = self.worker.take()?.join().unwrap_or(false);
        Some(SendResult {
            key: self.key.clone(),
            accepted,
        })
    }
}

/// 変換の候補を、描画を止めずに受け取る。
pub struct ConvertTask {
    id: u32,
    worker: Option<JoinHandle<Vec<String>>>,
}

impl ConvertTask {
    pub fn start(
        request: ConversionRequest,
        transmit: impl FnOnce(&str) -> Option<Vec<u8>> + Send + 'static,
    ) -> Self {
        let ConversionRequest { id, reading } = request;
        let worker = std::thread::Builder::new()
            .name("rauna-convert".into())
            .stack_size(16384)
            .spawn(move || {
                transmit(&reading)
                    .and_then(|body| serde_json::from_slice::<Candidates>(&body).ok())
                    .map(|body| body.candidates)
                    .unwrap_or_default()
            })
            .ok();
        Self { id, worker }
    }

    /// 終わったら、要求の番号と候補を返す。失敗したときの候補は空。
    pub fn poll(&mut self) -> Option<(u32, Vec<String>)> {
        if self
            .worker
            .as_ref()
            .is_some_and(|worker| !worker.is_finished())
        {
            return None;
        }
        let candidates = self.worker.take().and_then(|worker| worker.join().ok());
        Some((self.id, candidates.unwrap_or_default()))
    }
}

pub fn conversion_json(reading: &str) -> Vec<u8> {
    serde_json::json!({ "reading": reading })
        .to_string()
        .into_bytes()
}

#[derive(Deserialize)]
struct Candidates {
    candidates: Vec<String>,
}

pub struct PageUpdate {
    pub contacts: Vec<Contact>,
    pub changes: Vec<Change>,
    pub cursor: u64,
    pub has_more: bool,
}

/// Decodes a whole page before callers advance their cursor.
pub fn decode(after: u64, sync: &[u8], contacts: &[u8]) -> Result<PageUpdate, &'static str> {
    let page: Page = serde_json::from_slice(sync).map_err(|_| "Invalid sync response")?;
    let contacts: Contacts =
        serde_json::from_slice(contacts).map_err(|_| "Invalid contacts response")?;
    let mut cursor = after;
    let mut changes = Vec::with_capacity(page.events.len());
    for event in page.events {
        if event.seq <= cursor {
            return Err("Invalid sync cursor");
        }
        cursor = event.seq;
        changes.push(match event.change {
            WireChange::Created { message } => Change::Created(Message {
                id: message.id,
                contact_id: message.conversation_id,
                text: message.text,
                occurred_at_ms: message.occurred_at_ms,
                sent: matches!(message.direction, Direction::Outgoing),
            }),
            WireChange::Deleted { message_id } => Change::Deleted(message_id),
        });
    }
    if page.next_cursor != cursor || (page.has_more && cursor == after) {
        return Err("Invalid sync cursor");
    }
    Ok(PageUpdate {
        contacts: contacts
            .contacts
            .into_iter()
            .map(|c| Contact {
                id: c.id,
                name: c.display_name,
            })
            .collect(),
        changes,
        cursor,
        has_more: page.has_more,
    })
}

pub fn valid_token(token: &str) -> bool {
    token.len() == 43
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn send_task_returns_the_retry_key_once_after_completion() {
        for accepted in [true, false] {
            let request = SendRequest {
                retry_key: "retry".into(),
                conversation_id: "test".into(),
                text: "test".into(),
            };
            let (release, wait) = std::sync::mpsc::channel();
            let mut task = SendTask::start(request, move |_| {
                wait.recv().unwrap();
                accepted
            })
            .ok()
            .unwrap();
            assert!(task.poll().is_none());
            release.send(()).unwrap();
            let deadline = std::time::Instant::now() + Duration::from_secs(3);
            let result = loop {
                if let Some(result) = task.poll() {
                    break result;
                }
                assert!(std::time::Instant::now() < deadline);
                std::thread::yield_now();
            };
            assert_eq!(result.key, "retry");
            assert_eq!(result.accepted, accepted);
            assert!(task.poll().is_none());
        }
    }
}
