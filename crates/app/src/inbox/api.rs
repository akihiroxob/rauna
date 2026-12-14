use super::{Change, Contact, Message};
use serde::Deserialize;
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
