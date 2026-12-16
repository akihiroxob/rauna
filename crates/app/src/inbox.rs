use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

pub mod api;
pub mod bitmap;
pub mod cache;
pub mod compose;
pub mod thread;

pub fn envelope_hit(point: crate::ui::Point) -> bool {
    if !point.inside_display() {
        return false;
    }
    let dx = point.x - 31;
    let dy = point.y - 233;
    dx * dx + dy * dy <= 22 * 22
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Contact {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Message {
    pub id: String,
    pub contact_id: String,
    pub text: String,
    pub occurred_at_ms: i64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub sent: bool,
}

pub enum Change {
    Created(Message),
    Deleted(String),
}

#[derive(Clone, Default)]
pub struct Inbox {
    pub cursor: u64,
    pub contacts: Vec<Contact>,
    messages: BTreeMap<String, Message>,
    unread: BTreeSet<String>,
    revision: u64,
}

impl Inbox {
    pub fn apply(&mut self, contacts: Vec<Contact>, changes: Vec<Change>, cursor: u64) {
        if self.contacts != contacts || self.cursor != cursor || !changes.is_empty() {
            self.revision = self.revision.wrapping_add(1);
        }
        let allowed: BTreeSet<_> = contacts.iter().map(|contact| contact.id.as_str()).collect();
        self.messages
            .retain(|_, message| allowed.contains(message.contact_id.as_str()));
        for change in changes {
            match change {
                Change::Created(message) if allowed.contains(message.contact_id.as_str()) => {
                    if !message.sent && !self.messages.contains_key(&message.id) {
                        self.unread.insert(message.id.clone());
                    }
                    self.messages.insert(message.id.clone(), message);
                }
                Change::Deleted(id) => {
                    self.messages.remove(&id);
                }
                Change::Created(_) => {}
            }
        }
        self.unread.retain(|id| self.messages.contains_key(id));
        self.contacts = contacts;
        self.cursor = cursor;
    }

    pub fn messages(&self, contact_id: &str) -> Vec<&Message> {
        let mut messages: Vec<_> = self
            .messages
            .values()
            .filter(|message| message.contact_id == contact_id)
            .collect();
        messages.sort_unstable_by(|a, b| {
            b.occurred_at_ms
                .cmp(&a.occurred_at_ms)
                .then_with(|| b.id.cmp(&a.id))
        });
        messages
    }

    pub fn has_unread(&self) -> bool {
        !self.unread.is_empty()
    }

    pub fn is_unread(&self, id: &str) -> bool {
        self.unread.contains(id)
    }

    pub fn mark_read(&mut self, id: &str) {
        if self.unread.remove(id) {
            self.revision = self.revision.wrapping_add(1);
        }
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn write_snapshot(&self, output: impl std::io::Write) -> Result<(), serde_json::Error> {
        serde_json::to_writer(
            output,
            &SnapshotRef {
                format: 1,
                cursor: self.cursor,
                contacts: &self.contacts,
                messages: &self.messages,
                unread: &self.unread,
            },
        )
    }

    pub fn read_snapshot(input: impl std::io::Read) -> Result<Self, &'static str> {
        let saved: Snapshot =
            serde_json::from_reader(input).map_err(|_| "Invalid inbox snapshot")?;
        let allowed: BTreeSet<_> = saved
            .contacts
            .iter()
            .map(|contact| contact.id.as_str())
            .collect();
        if saved.format != 1
            || allowed.len() != saved.contacts.len()
            || saved.messages.iter().any(|(id, message)| {
                id != &message.id || !allowed.contains(message.contact_id.as_str())
            })
            || !saved
                .unread
                .iter()
                .all(|id| saved.messages.contains_key(id))
        {
            return Err("Invalid inbox snapshot");
        }
        Ok(Self {
            cursor: saved.cursor,
            contacts: saved.contacts,
            messages: saved.messages,
            unread: saved.unread,
            revision: 0,
        })
    }

    pub fn retain_recent(&mut self, limit: usize) {
        if self.messages.len() <= limit {
            return;
        }
        let mut sorted: Vec<_> = self.messages.values().collect();
        sorted.sort_unstable_by(|a, b| {
            b.occurred_at_ms
                .cmp(&a.occurred_at_ms)
                .then_with(|| b.id.cmp(&a.id))
        });
        let keep: BTreeSet<_> = sorted
            .into_iter()
            .take(limit)
            .map(|message| message.id.clone())
            .collect();
        self.messages.retain(|id, _| keep.contains(id));
        self.unread.retain(|id| keep.contains(id));
        self.revision = self.revision.wrapping_add(1);
    }
}

#[derive(Serialize)]
struct SnapshotRef<'a> {
    format: u8,
    cursor: u64,
    contacts: &'a [Contact],
    messages: &'a BTreeMap<String, Message>,
    unread: &'a BTreeSet<String>,
}

#[derive(Deserialize)]
struct Snapshot {
    format: u8,
    cursor: u64,
    contacts: Vec<Contact>,
    messages: BTreeMap<String, Message>,
    unread: BTreeSet<String>,
}

pub fn demo_inbox() -> Inbox {
    let mut inbox = Inbox::default();
    let contacts = [("demo-mama", "ママ"), ("demo-papa", "パパ")].map(|(id, name)| Contact {
        id: id.into(),
        name: name.into(),
    });
    let changes = [
        ("1", "demo-mama", "おはよう！", thread::jst_demo_time(7, 30)),
        (
            "2",
            "demo-mama",
            "今日も楽しんでね",
            thread::jst_demo_time(7, 32),
        ),
        (
            "3",
            "demo-papa",
            "土曜日に公園へ行こうね。",
            thread::jst_demo_time(8, 0),
        ),
    ]
    .into_iter()
    .map(|(id, contact_id, text, occurred_at_ms)| {
        Change::Created(Message {
            id: id.into(),
            contact_id: contact_id.into(),
            text: text.into(),
            occurred_at_ms,
            sent: false,
        })
    })
    .collect();
    inbox.apply(contacts.into(), changes, 3);
    inbox
}
