use super::{Change, Contact, Message};
use serde::{Deserialize, Serialize};
use std::sync::mpsc::{self, Receiver, TryRecvError};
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
pub fn send_key(mut bytes: [u8; 16]) -> String {
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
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
    response: Receiver<bool>,
}

impl SendTask {
    pub fn start(
        request: SendRequest,
        transmit: impl FnOnce(SendRequest) -> bool + Send + 'static,
    ) -> Result<Self, SendResult> {
        let (sender, response) = mpsc::channel();
        let key = request.retry_key.clone();
        if std::thread::Builder::new()
            .name("rauna-send".into())
            .stack_size(16384)
            .spawn(move || {
                let _ = sender.send(transmit(request));
            })
            .is_err()
        {
            return Err(SendResult {
                key,
                accepted: false,
            });
        }
        Ok(Self { key, response })
    }

    pub fn poll(&self) -> Option<SendResult> {
        let accepted = match self.response.try_recv() {
            Ok(accepted) => accepted,
            Err(TryRecvError::Empty) => return None,
            Err(TryRecvError::Disconnected) => false,
        };
        Some(SendResult {
            key: self.key.clone(),
            accepted,
        })
    }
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
