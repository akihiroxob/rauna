use super::{Inbox, Message, compose::Rect};
use crate::ui::Release;

pub const TOP: usize = 115;
pub const BOTTOM: usize = 349;
pub const LEFT: usize = 85;
pub const RIGHT: usize = 381;
pub const SEND_BUTTON: Rect = Rect(112, 368, 242, 45);
pub const TIMESTAMP_FONT_PX: usize = 14;

pub fn swipe_delta(release: Release) -> Option<isize> {
    let dx = release.start.x.abs_diff(release.end.x);
    let dy = release.start.y - release.end.y;
    let thread = Rect(LEFT, TOP, RIGHT - LEFT, BOTTOM - TOP);
    (thread.contains(release.start) && dy.unsigned_abs() > dx && dy.unsigned_abs() >= 16)
        .then_some(dy as isize)
}

pub struct Bubble<'a> {
    pub id: Option<&'a str>,
    pub body: &'a str,
    pub time: Option<i64>,
    pub sent: bool,
    pub demo_width: Option<usize>,
}

pub fn bubbles<'a>(
    inbox: &'a Inbox,
    sent: &'a [Message],
    contact: &str,
    demo: bool,
) -> Vec<Bubble<'a>> {
    let sample = demo && contact == "demo-mama";
    let mut history: Vec<_> = inbox
        .messages(contact)
        .into_iter()
        .rev()
        .map(|message| Bubble {
            id: Some(&message.id),
            body: &message.text,
            time: Some(message.occurred_at_ms),
            sent: message.sent,
            demo_width: match (sample, message.id.as_str()) {
                (true, "1") => Some(165),
                (true, "2") => Some(255),
                _ => None,
            },
        })
        .collect();
    // SVG にある送信例はデモだけに表示し、既読管理の対象にはしない。
    if sample {
        history.insert(
            history.len().min(1),
            Bubble {
                id: None,
                body: "おはよう！",
                time: Some(jst_demo_time(7, 31)),
                sent: true,
                demo_width: Some(160),
            },
        );
    }
    history.extend(
        sent.iter()
            .filter(|message| message.contact_id == contact)
            .map(|message| Bubble {
                id: Some(&message.id),
                body: &message.text,
                time: (message.occurred_at_ms != 0).then_some(message.occurred_at_ms),
                sent: true,
                demo_width: None,
            }),
    );
    history
}

pub fn timestamp(ms: i64) -> String {
    let minute = (ms.div_euclid(60_000) + 9 * 60).rem_euclid(24 * 60);
    format!("{:02}:{:02}", minute / 60, minute % 60)
}

pub fn jst_demo_time(hour: i64, minute: i64) -> i64 {
    ((hour - 9) * 60 + minute) * 60_000
}
