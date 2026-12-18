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
}
