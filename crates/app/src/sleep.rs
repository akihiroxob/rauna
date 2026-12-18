//! 操作がないまま時間がたったら、本体を眠らせる。

use std::time::{Duration, Instant};

pub const IDLE_LIMIT: Duration = Duration::from_secs(2 * 60);

pub struct IdleTimer {
    since: Instant,
}

impl IdleTimer {
    pub fn new(now: Instant) -> Self {
        Self { since: now }
    }

    /// 眠る時刻になったら `true` を返す。操作中と、途中で止められない処理の間は数え直す。
    pub fn expired(&mut self, active: bool, now: Instant) -> bool {
        if active {
            self.since = now;
        }
        now.duration_since(self.since) >= IDLE_LIMIT
    }
}

/// 磁石を離すとき、リードスイッチは一瞬だけ入り直す。それを開閉に数えないための時間。
const LID_SETTLE: Duration = Duration::from_millis(300);

/// 蓋の開閉。接点の短い変化を除く。
pub struct Lid {
    closed: bool,
    changing: Option<Instant>,
}

impl Lid {
    pub fn new(closed: bool) -> Self {
        Self {
            closed,
            changing: None,
        }
    }

    /// 今の接点の状態を渡すと、蓋が閉じているかを返す。
    pub fn update(&mut self, contact: bool, now: Instant) -> bool {
        if contact == self.closed {
            self.changing = None;
        } else if now.duration_since(*self.changing.get_or_insert(now)) >= LID_SETTLE {
            self.closed = contact;
            self.changing = None;
        }
        self.closed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sleep_comes_two_minutes_after_the_last_activity() {
        let start = Instant::now();
        let at = |seconds| start + Duration::from_secs(seconds);
        let mut idle = IdleTimer::new(start);
        assert!(!idle.expired(false, at(119)));
        assert!(!idle.expired(true, at(119)));
        assert!(!idle.expired(false, at(238)));
        assert!(idle.expired(false, at(239)));
        // 動きがあれば、時間を過ぎていても眠らない。
        assert!(!idle.expired(true, at(500)));
    }

    #[test]
    fn the_lid_ignores_short_contact_changes() {
        let start = Instant::now();
        let at = |millis| start + Duration::from_millis(millis);
        let mut lid = Lid::new(false);
        assert!(!lid.update(true, at(0)));
        assert!(!lid.update(true, at(299)));
        assert!(lid.update(true, at(300)));
        // 開けるときの、一瞬の入り直し。
        assert!(lid.update(false, at(1000)));
        assert!(lid.update(true, at(1100)));
        assert!(lid.update(false, at(1300)));
        assert!(lid.update(false, at(1599)));
        assert!(!lid.update(false, at(1600)));
    }
}
