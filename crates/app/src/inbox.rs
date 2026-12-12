use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Contact {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Eq, PartialEq)]
pub struct Message {
    pub id: String,
    pub contact_id: String,
    pub text: String,
    pub occurred_at_ms: i64,
}

pub enum Change {
    Created(Message),
    Deleted(String),
}

#[derive(Default)]
pub struct Inbox {
    pub cursor: u64,
    pub contacts: Vec<Contact>,
    messages: BTreeMap<String, Message>,
    unread: BTreeSet<String>,
}

impl Inbox {
    pub fn apply(&mut self, contacts: Vec<Contact>, changes: Vec<Change>, cursor: u64) {
        let allowed: BTreeSet<_> = contacts.iter().map(|contact| contact.id.as_str()).collect();
        self.messages
            .retain(|_, message| allowed.contains(message.contact_id.as_str()));
        for change in changes {
            match change {
                Change::Created(message) if allowed.contains(message.contact_id.as_str()) => {
                    if !self.messages.contains_key(&message.id) {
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
        self.unread.remove(id);
    }
}
