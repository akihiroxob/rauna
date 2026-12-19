//! 起動してから、通信と時計の準備が終わるまで見せる画面。

use std::time::{Duration, Instant};

use crate::{
    talk::art::{self, Backdrop},
    ui::Release,
};

const STEP_LIMIT: Duration = Duration::from_secs(15);
const FRAME: Duration = Duration::from_millis(125);

/// 接続の進み具合。Wi-Fi と時計は TLS で通信する前提になる。
#[derive(Clone, Copy, Default, Eq, PartialEq)]
pub struct Link {
    pub enabled: bool,
    pub saved: bool,
    pub connecting: bool,
    pub connected: bool,
    pub clock_synced: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Problem {
    WifiOff,
    NoNetwork,
    Wifi,
    Clock,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum State {
    Wifi,
    Clock,
    Failed(Problem),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Action {
    /// 接続できたか、つながないまま部屋へ進む。
    Enter,
    Retry,
    WifiSettings,
}

pub struct View {
    backdrop: Backdrop,
    state: State,
    since: Instant,
    frame: usize,
    dirty: bool,
}

impl View {
    pub fn new(now: Instant) -> Self {
        Self {
            backdrop: Backdrop::default(),
            state: State::Wifi,
            since: now,
            frame: 0,
            dirty: true,
        }
    }

    pub fn update(&mut self, link: Link, release: Option<Release>, now: Instant) -> Option<Action> {
        // 失敗を表示したあとでも、つながればそのまま部屋を開く。
        if link.connected && link.clock_synced {
            return Some(Action::Enter);
        }
        if matches!(self.state, State::Failed(_)) {
            let release = release?;
            if art::back_tapped(release) {
                return Some(Action::Enter);
            }
            if art::WIFI_SETTINGS.button_tap(release) {
                return Some(Action::WifiSettings);
            }
            if !art::RECONNECT.button_tap(release) {
                return None;
            }
            *self = Self::new(now);
            return Some(Action::Retry);
        }
        let late = now.duration_since(self.since) >= STEP_LIMIT;
        let next = if link.connected {
            if late && self.state == State::Clock {
                State::Failed(Problem::Clock)
            } else {
                State::Clock
            }
        } else if !link.enabled {
            State::Failed(Problem::WifiOff)
        } else if !link.saved && !link.connecting {
            State::Failed(Problem::NoNetwork)
        } else if late || !link.connecting {
            State::Failed(Problem::Wifi)
        } else {
            State::Wifi
        };
        if next != self.state {
            self.state = next;
            self.since = now;
            self.dirty = true;
        }
        let frame = (now.duration_since(self.since).as_millis() / FRAME.as_millis()) as usize;
        if frame != self.frame && !matches!(self.state, State::Failed(_)) {
            self.frame = frame;
            self.dirty = true;
        }
        None
    }

    /// 前回から変わったときだけ、画面全体の RGB565 を返す。
    pub fn draw(&mut self) -> Option<Vec<u8>> {
        if !std::mem::take(&mut self.dirty) {
            return None;
        }
        if let State::Failed(problem) = self.state {
            let lines = match problem {
                Problem::WifiOff => ["Wi-Fiがオフです。", "設定でオンにできるよ。"],
                Problem::NoNetwork => ["Wi-Fiが未設定です。", "設定で接続先を選んでね。"],
                Problem::Wifi => ["通信がつながりません。", "もう一度つないでみてね。"],
                Problem::Clock => ["時計を合わせられません。", "もう一度つないでみてね。"],
            };
            return Some(art::draw_offline(&mut self.backdrop, lines));
        }
        let mut frame = self.backdrop.frame(art::CONNECTING);
        art::ring(&mut frame, 363, 15, self.frame);
        Some(frame)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        inbox::compose::{BACK, Rect},
        ui::Point,
    };

    const CONNECTING: Link = Link {
        enabled: true,
        saved: true,
        connecting: true,
        connected: false,
        clock_synced: false,
    };

    fn tap(Rect(x, y, w, h): Rect) -> Option<Release> {
        let point = Point {
            x: (x + w / 2) as i32,
            y: (y + h / 2) as i32,
        };
        Some(Release {
            start: point,
            end: point,
            tap: true,
            near_tap: true,
        })
    }

    #[test]
    fn waits_for_wifi_and_clock_before_entering() {
        let start = Instant::now();
        let mut view = View::new(start);
        assert!(view.draw().is_some());
        assert_eq!(view.update(CONNECTING, None, start), None);
        assert!(view.draw().is_none());
        let connected = Link {
            connecting: false,
            connected: true,
            ..CONNECTING
        };
        // 段階ごとに待ち時間を数え直す。
        let later = start + Duration::from_secs(14);
        assert_eq!(view.update(connected, None, later), None);
        assert_eq!(view.state, State::Clock);
        let synced = Link {
            clock_synced: true,
            ..connected
        };
        assert_eq!(
            view.update(synced, None, later + Duration::from_secs(14)),
            Some(Action::Enter)
        );
    }

    #[test]
    fn failures_offer_settings_retry_or_the_offline_room() {
        let start = Instant::now();
        let mut view = View::new(start);
        let off = Link::default();
        view.update(off, None, start);
        assert_eq!(view.state, State::Failed(Problem::WifiOff));
        assert_eq!(
            view.update(off, tap(art::WIFI_SETTINGS), start),
            Some(Action::WifiSettings)
        );
        assert_eq!(view.update(off, tap(BACK), start), Some(Action::Enter));

        let mut view = View::new(start);
        let late = start + STEP_LIMIT;
        view.update(CONNECTING, None, late);
        assert_eq!(view.state, State::Failed(Problem::Wifi));
        assert_eq!(
            view.update(CONNECTING, tap(art::RECONNECT), late),
            Some(Action::Retry)
        );
        assert_eq!(view.update(CONNECTING, None, late), None);
        assert_eq!(view.state, State::Wifi);

        let mut view = View::new(start);
        let unset = Link {
            enabled: true,
            ..off
        };
        view.update(unset, None, start);
        assert_eq!(view.state, State::Failed(Problem::NoNetwork));
    }
}
