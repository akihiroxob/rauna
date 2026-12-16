use sha2::{Digest, Sha256};

use super::Inbox;

pub type Scope = [u8; 32];

pub fn scope(url: &str, authorization: &str) -> Scope {
    let mut digest = Sha256::new();
    digest.update(url.as_bytes());
    digest.update([0]);
    digest.update(authorization.as_bytes());
    digest.finalize().into()
}

// 既存の NVS パーティションで設定や Wi-Fi と領域を共用する。
pub const MAX_BYTES: usize = 7 * 1024;

pub fn encode(scope: Scope, inbox: &mut Inbox) -> Result<Vec<u8>, &'static str> {
    let mut snapshot = vec![0; MAX_BYTES];
    snapshot[..scope.len()].copy_from_slice(&scope);
    let mut count = inbox.messages.len();
    loop {
        // 容量を超える長文でも、シリアライズ用のバッファを増やさない。
        let mut unused = &mut snapshot[scope.len()..];
        if inbox.write_snapshot(&mut unused).is_ok() {
            let length = MAX_BYTES - unused.len();
            snapshot.truncate(length);
            return Ok(snapshot);
        }
        // 本文・未読を一緒に落とし、削除済みの本文を再取得しないようカーソルは残す。
        count = count
            .checked_sub(1)
            .ok_or("Inbox cache exceeds its size limit")?;
        inbox.retain_recent(count);
    }
}

pub fn decode(scope: Scope, data: &[u8]) -> Result<Inbox, &'static str> {
    if !(scope.len()..=MAX_BYTES).contains(&data.len()) {
        return Err("Invalid inbox cache size");
    }
    let (stored_scope, snapshot) = data.split_at(scope.len());
    if scope != stored_scope {
        return Ok(Inbox::default());
    }
    Inbox::read_snapshot(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inbox::{Change, Message, demo_inbox};

    #[test]
    fn restores_cursor_read_state_and_deletions_only_for_the_same_connection() {
        let a = scope("https://test.invalid", "test-token-a");
        let b = scope("https://test.invalid", "test-token-b");
        let mut inbox = demo_inbox();
        inbox.mark_read("2");
        let mut restored = decode(a, &encode(a, &mut inbox).unwrap()).unwrap();
        assert_eq!(restored.cursor, 3);
        assert!(!restored.is_unread("2"));
        assert!(restored.is_unread("1"));

        restored.apply(
            restored.contacts.clone(),
            vec![Change::Deleted("1".into())],
            4,
        );
        let saved = encode(a, &mut restored).unwrap();
        let reopened = decode(a, &saved).unwrap();
        assert_eq!(reopened.cursor, 4);
        assert_eq!(reopened.messages("demo-mama")[0].id, "2");
        assert!(!reopened.is_unread("1"));
        assert!(!reopened.is_unread("2"));
        assert!(reopened.is_unread("3"));
        assert!(decode(b, &saved).unwrap().contacts.is_empty());
        assert!(decode(a, &saved[..saved.len() / 2]).is_err());
    }

    #[test]
    fn discards_oldest_messages_to_fit_without_changing_the_cursor() {
        let mut inbox = demo_inbox();
        inbox.apply(
            inbox.contacts.clone(),
            vec![Change::Created(Message {
                id: "oversize".into(),
                contact_id: "demo-mama".into(),
                text: "あ".repeat(MAX_BYTES / 3),
                occurred_at_ms: i64::MIN,
                sent: false,
            })],
            4,
        );
        let scope = scope("https://test.invalid", "token");
        let saved = encode(scope, &mut inbox).unwrap();
        let restored = decode(scope, &saved).unwrap();
        assert_eq!(restored.cursor, 4);
        assert_eq!(restored.messages("demo-mama").len(), 2);
        assert!(!restored.is_unread("oversize"));
    }
}
