use std::collections::VecDeque;

use crate::levels::{Level, Levels, SLIDER_END, SLIDER_START};

use crate::talk::art::MIC;
use crate::wifi::{Credentials, Setup, Wifi};
use crate::wifi_keyboard::{self, Mode, PressedKey};

const MAX_RELEASES: usize = 16;
pub const DISPLAY_SIZE: i32 = 466;
/// 画面を切り替えるスワイプを始められる、端からの幅。
/// 速くはらうと、最初に読める位置はすでに端から離れている。
const EDGE_WIDTH: i32 = 140;
const EDGE_HALF_SPAN: i32 = 150;
/// 丸い画面のふちに触れたとき、センサーが画面の少し外と報告する幅。
const RIM: i32 = 30;
/// 戻るの矢印を押せる範囲。絵は左端から少し離れているが、ふちまで受け付ける。
pub(crate) const BACK_HIT: (std::ops::Range<i32>, std::ops::Range<i32>) = (0..78, 173..293);
const SWIPE_DISTANCE: u32 = 80;
const TAP_RADIUS_SQUARED: i32 = 12 * 12;
/// 本体情報を続けてタップすると、初めて開く前の状態に戻す回数。
const FORGET_TAPS: u8 = 7;
const DELETE_TAP_RADIUS_SQUARED: i32 = 26 * 26;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Screen {
    #[default]
    Main,
    Clock,
    Settings,
    Messages,
    /// 起動したときの接続画面。
    Connecting,
    /// ミルナとの音声会話。
    Talk,
    /// ミルナと遊ぶ将棋。
    Game,
    Setting(Setting),
    WifiNetworks,
    WifiSetup,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Setting {
    Wifi,
    Brightness,
    DeviceInfo,
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub fn inside_display(self) -> bool {
        if !(0..DISPLAY_SIZE).contains(&self.x) || !(0..DISPLAY_SIZE).contains(&self.y) {
            return false;
        }
        let x = 2 * self.x + 1 - DISPLAY_SIZE;
        let y = 2 * self.y + 1 - DISPLAY_SIZE;
        x * x + y * y <= DISPLAY_SIZE * DISPLAY_SIZE
    }

    /// ふちの少し外側なら、画面の中の一番近い点に寄せる。
    fn onto_display(self) -> Self {
        let center = (DISPLAY_SIZE - 1) as f32 / 2.0;
        let (x, y) = (self.x as f32 - center, self.y as f32 - center);
        let distance = x.hypot(y);
        if self.inside_display() || distance > (DISPLAY_SIZE / 2 + RIM) as f32 {
            return self;
        }
        let scale = (center - 1.0) / distance;
        Self {
            x: (center + x * scale).round() as i32,
            y: (center + y * scale).round() as i32,
        }
    }
}

pub enum PointerEvent {
    Down(Point),
    Move(Point),
    Up(Point),
    Cancel,
}

#[derive(Clone, Copy)]
pub struct Release {
    pub start: Point,
    pub end: Point,
    pub tap: bool,
    pub near_tap: bool,
}

#[derive(Default)]
pub struct Navigation {
    screen: Screen,
    gesture: Option<Gesture>,
    slider: Option<Level>,
    levels: Levels,
    committed_levels: Levels,
    wifi: Wifi,
    /// まだ画面に反映していない操作。描画が遅れても、続けて押したキーを失わない。
    releases: VecDeque<Release>,
    touched: bool,
    forget_taps: u8,
    unread_envelope: bool,
    message_detail: bool,
    /// 部屋にマイクを出しているか。出していない間はタップも受け付けない。
    mic: bool,
    /// 接続できない画面から開いた Wi-Fi 設定は、戻るときに接続を確かめ直す。
    wifi_for_connection: bool,
}

struct Gesture {
    start: Point,
    current: Point,
    furthest_distance_squared: i32,
}

impl Gesture {
    fn moved_to(&mut self, point: Point) {
        self.current = point;
        if !point.inside_display() {
            self.furthest_distance_squared = i32::MAX;
            return;
        }
        let dx = point.x - self.start.x;
        let dy = point.y - self.start.y;
        self.furthest_distance_squared = self.furthest_distance_squared.max(dx * dx + dy * dy);
    }
}

impl Navigation {
    pub fn new(levels: Levels, wifi_enabled: bool) -> Self {
        Self {
            levels,
            committed_levels: levels,
            wifi: Wifi::new(wifi_enabled),
            ..Self::default()
        }
    }

    pub fn levels(&self) -> Levels {
        self.levels
    }

    pub fn committed_levels(&self) -> Levels {
        self.committed_levels
    }

    pub fn wifi(&self) -> &Wifi {
        &self.wifi
    }

    pub fn wifi_mut(&mut self) -> &mut Wifi {
        &mut self.wifi
    }

    pub fn finish_wifi_connection(&mut self, id: u32, success: bool) -> Option<Credentials> {
        let attempt = self.wifi.finish(id, success)?;
        if success && attempt.manual {
            self.screen = Screen::Setting(Setting::Wifi);
            return Some(attempt.credentials);
        }
        None
    }

    pub fn screen(&self) -> Screen {
        self.screen
    }

    /// 接続や会話の画面を、操作以外の理由で切り替える。
    pub fn show(&mut self, screen: Screen) {
        self.cancel_pointer();
        self.releases.clear();
        self.wifi_for_connection = screen == Screen::Setting(Setting::Wifi);
        self.screen = screen;
    }

    pub fn take_release(&mut self) -> Option<Release> {
        self.releases.pop_front()
    }

    /// 画面が変わる前に押した操作を、次の画面の操作として扱わない。
    pub fn drop_releases(&mut self) {
        self.releases.clear();
    }

    /// 前回から画面に触れたか。指を止めて触れ続けている間も含む。
    pub fn take_touched(&mut self) -> bool {
        std::mem::take(&mut self.touched) || self.gesture.is_some() || self.slider.is_some()
    }

    /// 本体情報の隠し操作で、初めて会う前に戻すよう頼まれたか。
    pub fn take_forget(&mut self) -> bool {
        let requested = self.forget_taps >= FORGET_TAPS;
        if requested {
            self.forget_taps = 0;
        }
        requested
    }

    pub fn message_contact(&self) -> Option<(Point, Point)> {
        self.gesture.as_ref().and_then(|gesture| {
            (self.screen == Screen::Messages && gesture.furthest_distance_squared != i32::MAX)
                .then_some((gesture.start, gesture.current))
        })
    }

    pub fn set_mic(&mut self, shown: bool) {
        self.mic = shown;
    }

    pub fn set_messages_context(&mut self, unread: bool, detail: bool) {
        self.unread_envelope = unread;
        self.message_detail = detail;
    }

    pub fn handle(&mut self, event: PointerEvent) {
        // 読み取りの失敗でも届く `Cancel` は、操作に数えない。
        self.touched |= !matches!(event, PointerEvent::Cancel);
        match event {
            PointerEvent::Down(start) => {
                let start = start.onto_display();
                self.cancel_pointer();
                if start.inside_display()
                    && (SLIDER_START - 18..=SLIDER_END + 18).contains(&start.x)
                    && (258..329).contains(&start.y)
                    && let Some(level) = self.screen.level()
                {
                    self.slider = Some(level);
                    self.levels.set_from_x(level, start.x);
                    return;
                }
                self.gesture = start.inside_display().then_some(Gesture {
                    start,
                    current: start,
                    furthest_distance_squared: 0,
                });
                if self.gesture.is_some()
                    && self.screen == Screen::WifiSetup
                    && self.wifi.setup() == Setup::Password
                {
                    self.wifi
                        .set_pressed_key(wifi_keyboard::pressed_key(self.wifi.mode(), start));
                }
            }
            PointerEvent::Move(point) => {
                if let Some(level) = self.slider {
                    self.levels.set_from_x(level, point.x);
                } else if let Some(gesture) = self.gesture.as_mut() {
                    gesture.moved_to(point.onto_display());
                }
            }
            PointerEvent::Up(end) => {
                let end = end.onto_display();
                self.wifi.set_pressed_key(None);
                if let Some(level) = self.slider.take() {
                    self.levels.set_from_x(level, end.x);
                    self.committed_levels = self.levels;
                } else if let Some(mut gesture) = self.gesture.take() {
                    if !end.inside_display() {
                        return;
                    }
                    gesture.moved_to(end);
                    let is_tap = gesture.furthest_distance_squared <= TAP_RADIUS_SQUARED;
                    if self.handle_wifi_gesture(&gesture, end, is_tap) {
                        return;
                    }
                    let opens_inbox = self.screen == Screen::Main
                        && self.unread_envelope
                        && gesture.furthest_distance_squared <= 24 * 24
                        && [gesture.start, end]
                            .into_iter()
                            .all(crate::inbox::envelope_hit);
                    let release = Release {
                        start: gesture.start,
                        end,
                        tap: is_tap,
                        near_tap: gesture.furthest_distance_squared <= 24 * 24,
                    };
                    let next = if opens_inbox {
                        Some(Screen::Messages)
                    } else if self.screen == Screen::Main && self.mic && MIC.tapped(release) {
                        Some(Screen::Talk)
                    } else if self.screen == Screen::Messages && self.message_detail {
                        // A detail view owns its pointer gestures, including keyboard flicks.
                        None
                    } else {
                        swipe(self.screen, gesture.start, end).or_else(|| {
                            is_tap
                                .then(|| tap(self.screen, gesture.start, end))
                                .flatten()
                        })
                    };
                    self.forget_taps = if self.screen == Screen::Setting(Setting::DeviceInfo)
                        && is_tap
                        && next.is_none()
                    {
                        self.forget_taps + 1
                    } else {
                        0
                    };
                    if let Some(next) = next {
                        let checks_connection = std::mem::take(&mut self.wifi_for_connection);
                        self.screen = if checks_connection {
                            Screen::Connecting
                        } else {
                            next
                        };
                        self.releases.clear();
                    } else if matches!(
                        self.screen,
                        Screen::Main
                            | Screen::Messages
                            | Screen::Talk
                            | Screen::Connecting
                            | Screen::Game
                    ) && gesture.furthest_distance_squared != i32::MAX
                    {
                        if self.screen != Screen::Messages || self.releases.len() >= MAX_RELEASES {
                            self.releases.clear();
                        }
                        self.releases.push_back(release);
                    }
                }
            }
            PointerEvent::Cancel => self.cancel_pointer(),
        }
    }

    fn handle_wifi_gesture(&mut self, gesture: &Gesture, end: Point, tap: bool) -> bool {
        let start = gesture.start;
        let hits = |x: std::ops::Range<i32>, y: std::ops::Range<i32>| {
            [start, end]
                .iter()
                .all(|point| x.contains(&point.x) && y.contains(&point.y))
        };
        match self.screen {
            Screen::Setting(Setting::Wifi) if tap && hits(90..376, 274..328) => {
                self.wifi.toggle();
                true
            }
            Screen::Setting(Setting::Wifi) if tap && hits(98..368, 347..401) => {
                if self.wifi.enabled() {
                    self.wifi.begin_scan();
                    self.screen = Screen::WifiNetworks;
                }
                true
            }
            Screen::WifiNetworks if tap && hits(BACK_HIT.0, BACK_HIT.1) => {
                self.wifi.leave();
                self.screen = Screen::Setting(Setting::Wifi);
                true
            }
            Screen::WifiNetworks if tap && hits(110..356, 353..406) => {
                self.wifi.begin_scan();
                true
            }
            Screen::WifiNetworks
                if tap
                    && (0..4).any(|row| {
                        hits(87..379, 118 + 48 * row..160 + 48 * row)
                            && self.wifi.choose(row as usize)
                    }) =>
            {
                self.screen = Screen::WifiSetup;
                true
            }
            Screen::WifiNetworks => {
                let dx = (end.x - start.x).unsigned_abs();
                let dy = end.y - start.y;
                if (83..383).contains(&start.x)
                    && (115..343).contains(&start.y)
                    && dy.unsigned_abs() >= 56
                    && dy.unsigned_abs() >= 2 * dx
                {
                    self.wifi.scroll(dy < 0);
                }
                true
            }
            Screen::WifiSetup if tap && hits(BACK_HIT.0, BACK_HIT.1) => {
                self.wifi.leave_setup();
                self.screen = Screen::WifiNetworks;
                true
            }
            Screen::WifiSetup => {
                match self.wifi.setup() {
                    Setup::Password if tap && hits(330..377, 120..160) => {
                        self.wifi.toggle_visibility()
                    }
                    Setup::Password
                        if wifi_keyboard::pressed_key(self.wifi.mode(), start)
                            == Some(PressedKey::Delete) =>
                    {
                        if gesture.furthest_distance_squared <= DELETE_TAP_RADIUS_SQUARED {
                            self.wifi.delete_character();
                        }
                    }
                    Setup::Password | Setup::Failed if tap && hits(125..341, 372..418) => {
                        if self.wifi.setup() == Setup::Failed {
                            self.wifi.retry();
                        } else {
                            self.wifi.submit();
                        }
                    }
                    Setup::Password
                        if tap
                            && hits(100..368, 163..198)
                            && (start.x - 100) / 67 == (end.x - 100) / 67 =>
                    {
                        self.wifi.change_mode(Mode::from_tab((start.x - 100) / 67));
                    }
                    Setup::Password => {
                        if let Some(c) = wifi_keyboard::character(self.wifi.mode(), start, end) {
                            self.wifi.type_character(c);
                        }
                    }
                    _ => {}
                }
                true
            }
            _ => false,
        }
    }

    fn cancel_pointer(&mut self) {
        self.gesture = None;
        self.wifi.set_pressed_key(None);
        if self.slider.take().is_some() {
            self.levels = self.committed_levels;
        }
    }
}

impl Screen {
    pub fn level(self) -> Option<Level> {
        match self {
            Self::Setting(Setting::Brightness) => Some(Level::Brightness),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Direction {
    Down,
    Up,
    Right,
    Left,
}

fn swipe(screen: Screen, start: Point, end: Point) -> Option<Screen> {
    use Direction::*;
    use Screen::*;

    let dx = end.x - start.x;
    let dy = end.y - start.y;
    let horizontal = dx.unsigned_abs();
    let vertical = dy.unsigned_abs();
    let near_x_center = (start.x - DISPLAY_SIZE / 2).abs() <= EDGE_HALF_SPAN;
    let near_y_center = (start.y - DISPLAY_SIZE / 2).abs() <= EDGE_HALF_SPAN;
    let far_edge = DISPLAY_SIZE - EDGE_WIDTH;

    let direction = if vertical >= SWIPE_DISTANCE && vertical * 2 >= horizontal * 3 && near_x_center
    {
        if dy > 0 && start.y < EDGE_WIDTH {
            Down
        } else if dy < 0 && start.y >= far_edge {
            Up
        } else {
            return None;
        }
    } else if horizontal >= SWIPE_DISTANCE && horizontal * 2 >= vertical * 3 && near_y_center {
        if dx > 0 && start.x < EDGE_WIDTH {
            Right
        } else if dx < 0 && start.x >= far_edge {
            Left
        } else {
            return None;
        }
    } else {
        return None;
    };

    match (screen, direction) {
        (Main, Down) => Some(Clock),
        (Main, Up) => Some(Settings),
        (Main, Right) => Some(Messages),
        (Main, Left) => Some(Game),
        (Clock, Up) | (Settings, Down) | (Messages, Left) => Some(Main),
        _ => None,
    }
}

fn tap(screen: Screen, start: Point, end: Point) -> Option<Screen> {
    match screen {
        Screen::Settings => {
            let setting = setting_at(start)?;
            (setting_at(end) == Some(setting)).then_some(Screen::Setting(setting))
        }
        Screen::Setting(_)
            if [start, end]
                .iter()
                .all(|point| BACK_HIT.0.contains(&point.x) && BACK_HIT.1.contains(&point.y)) =>
        {
            Some(Screen::Settings)
        }
        _ => None,
    }
}

fn setting_at(point: Point) -> Option<Setting> {
    if !(90..376).contains(&point.x) {
        return None;
    }
    match point.y {
        143..197 => Some(Setting::Wifi),
        206..260 => Some(Setting::Brightness),
        269..323 => Some(Setting::DeviceInfo),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn touches_count_as_activity_but_read_errors_do_not() {
        let mut nav = Navigation::default();
        let point = Point { x: 233, y: 233 };
        nav.handle(PointerEvent::Cancel);
        assert!(!nav.take_touched());
        nav.handle(PointerEvent::Down(point));
        assert!(nav.take_touched());
        // 指を止めている間は、新しい入力が届かない。
        assert!(nav.take_touched());
        nav.handle(PointerEvent::Up(point));
        assert!(nav.take_touched());
        assert!(!nav.take_touched());
    }

    #[test]
    fn password_delete_accepts_edge_drift_without_stealing_neighboring_keys() {
        let mut nav = Navigation {
            screen: Screen::WifiSetup,
            ..Navigation::default()
        };
        nav.wifi.type_character('a');
        nav.wifi.type_character('b');

        nav.handle(PointerEvent::Down(Point { x: 377, y: 201 }));
        assert!(nav.wifi.view().pressed_key == Some(PressedKey::Delete));
        assert_eq!(nav.wifi.view().shown_password, "**");
        nav.handle(PointerEvent::Up(Point { x: 365, y: 214 }));
        assert!(nav.wifi.view().pressed_key.is_none());
        assert_eq!(nav.wifi.view().shown_password, "*");
        gesture(&mut nav, (420, 235), (440, 235));
        assert!(nav.wifi.view().shown_password.is_empty());

        gesture(&mut nav, (367, 228), (377, 232));
        assert_eq!(nav.wifi.view().shown_password, "*");
        nav.handle(PointerEvent::Down(Point { x: 412, y: 233 }));
        nav.handle(PointerEvent::Move(Point { x: 345, y: 233 }));
        nav.handle(PointerEvent::Up(Point { x: 412, y: 233 }));
        assert_eq!(nav.wifi.view().shown_password, "*");

        nav.handle(PointerEvent::Down(Point { x: 137, y: 226 }));
        assert!(nav.wifi.view().pressed_key == Some(PressedKey::Character(0)));
        nav.handle(PointerEvent::Cancel);
        assert!(nav.wifi.view().pressed_key.is_none());
        assert_eq!(nav.wifi.view().shown_password, "*");
    }

    fn gesture(nav: &mut Navigation, start: (i32, i32), end: (i32, i32)) {
        nav.handle(PointerEvent::Down(Point {
            x: start.0,
            y: start.1,
        }));
        nav.handle(PointerEvent::Up(Point { x: end.0, y: end.1 }));
    }

    #[test]
    fn opens_and_closes_each_root_from_its_edge() {
        let mut nav = Navigation::default();
        for (screen, first_edge, reverse_edge) in [
            (Screen::Clock, (233, 20), (233, 445)),
            (Screen::Settings, (233, 445), (233, 20)),
            (Screen::Messages, (20, 233), (445, 233)),
        ] {
            gesture(&mut nav, first_edge, (233, 233));
            assert_eq!(nav.screen(), screen);
            gesture(&mut nav, reverse_edge, (233, 233));
            assert_eq!(nav.screen(), Screen::Main);
        }
    }

    #[test]
    fn a_fast_or_rim_swipe_still_opens_each_screen() {
        // ふちに触れて画面の少し外と報告された点と、速くはらって内側から届いた点。
        for (start, end, screen) in [
            ((465, 160), (300, 170), Screen::Game),
            ((340, 250), (200, 250), Screen::Game),
            ((0, 300), (150, 290), Screen::Messages),
            ((125, 233), (260, 233), Screen::Messages),
            ((160, 2), (170, 150), Screen::Clock),
            ((233, 335), (233, 200), Screen::Settings),
        ] {
            let mut nav = Navigation::default();
            gesture(&mut nav, start, end);
            assert_eq!(nav.screen(), screen, "{start:?}");
        }
        let mut nav = Navigation::default();
        nav.show(Screen::Setting(Setting::DeviceInfo));
        gesture(&mut nav, (0, 180), (3, 185));
        assert_eq!(nav.screen(), Screen::Settings);
    }

    #[test]
    fn the_game_opens_from_the_right_edge_and_owns_its_gestures() {
        let mut nav = Navigation::default();
        gesture(&mut nav, (445, 233), (233, 233));
        assert_eq!(nav.screen(), Screen::Game);
        // 駒を引っぱる操作と戻る操作は、ゲームの画面が受け取る。
        for (start, end) in [((20, 233), (233, 233)), ((150, 350), (150, 270))] {
            gesture(&mut nav, start, end);
            assert_eq!(nav.screen(), Screen::Game);
            assert!(!nav.take_release().unwrap().near_tap);
        }
    }

    #[test]
    fn unread_envelope_opens_the_list_and_only_the_list_exits_at_the_edge() {
        let mut nav = Navigation::default();
        gesture(&mut nav, (31, 233), (31, 233));
        assert_eq!(nav.screen(), Screen::Main);

        nav.set_messages_context(true, false);
        gesture(&mut nav, (20, 233), (36, 234));
        assert_eq!(nav.screen(), Screen::Messages);
        assert!(nav.take_release().is_none());

        nav.set_messages_context(true, true);
        gesture(&mut nav, (445, 233), (233, 233));
        assert_eq!(nav.screen(), Screen::Messages);
        assert!(!nav.take_release().unwrap().tap);

        nav.set_messages_context(true, false);
        gesture(&mut nav, (445, 233), (233, 233));
        assert_eq!(nav.screen(), Screen::Main);
    }

    #[test]
    fn keys_pressed_while_the_screen_is_late_are_all_kept_in_order() {
        let mut nav = Navigation::default();
        gesture(&mut nav, (20, 233), (233, 233));
        assert_eq!(nav.screen(), Screen::Messages);
        nav.set_messages_context(false, true);
        for x in [120, 220, 320] {
            gesture(&mut nav, (x, 200), (x, 200));
        }
        let taps = std::iter::from_fn(|| nav.take_release()).map(|release| release.end.x);
        assert_eq!(taps.collect::<Vec<_>>(), [120, 220, 320]);
        gesture(&mut nav, (120, 200), (120, 200));
        nav.drop_releases();
        assert!(nav.take_release().is_none());
        // ほかの画面では、最後の操作だけを使う。
        nav.show(Screen::Talk);
        gesture(&mut nav, (120, 200), (120, 200));
        gesture(&mut nav, (220, 200), (220, 200));
        assert_eq!(nav.take_release().map(|release| release.end.x), Some(220));
        assert!(nav.take_release().is_none());
    }

    #[test]
    fn the_microphone_opens_the_conversation_only_while_shown() {
        let mut nav = Navigation::default();
        gesture(&mut nav, (MIC.x, MIC.y), (MIC.x, MIC.y));
        assert_eq!(nav.screen(), Screen::Main);
        // マイクのない場所に触れたことは、ミルナを呼ぶために伝える。
        assert!(nav.take_release().is_some_and(|release| release.near_tap));
        nav.set_mic(true);
        gesture(&mut nav, (MIC.x, MIC.y), (MIC.x, MIC.y));
        assert_eq!(nav.screen(), Screen::Talk);
    }

    #[test]
    fn ignores_center_short_diagonal_and_outside_gestures() {
        let mut nav = Navigation::default();
        for (start, end) in [
            ((180, 180), (180, 300)),
            ((233, 20), (233, 90)),
            ((233, 20), (345, 140)),
            ((0, 0), (233, 233)),
            ((233, 20), (233, 500)),
        ] {
            gesture(&mut nav, start, end);
            assert_eq!(nav.screen(), Screen::Main);
        }
        nav.handle(PointerEvent::Down(Point { x: 233, y: 20 }));
        nav.handle(PointerEvent::Cancel);
        nav.handle(PointerEvent::Up(Point { x: 233, y: 200 }));
        assert_eq!(nav.screen(), Screen::Main);
    }

    #[test]
    fn opens_settings_details_and_uses_the_back_hit_area() {
        let mut nav = Navigation::default();
        gesture(&mut nav, (233, 445), (233, 233));

        nav.handle(PointerEvent::Down(Point { x: 233, y: 170 }));
        nav.handle(PointerEvent::Move(Point { x: 233, y: 233 }));
        nav.handle(PointerEvent::Up(Point { x: 233, y: 170 }));
        assert_eq!(nav.screen(), Screen::Settings);

        for (y, setting) in [
            (170, Setting::Wifi),
            (233, Setting::Brightness),
            (296, Setting::DeviceInfo),
        ] {
            gesture(&mut nav, (233, y), (234, y));
            assert_eq!(nav.screen(), Screen::Setting(setting));
            gesture(&mut nav, (233, 20), (233, 233));
            assert_eq!(nav.screen(), Screen::Setting(setting));
            gesture(&mut nav, (26, 233), (26, 233));
            assert_eq!(nav.screen(), Screen::Settings);
        }
    }

    #[test]
    fn only_repeated_taps_on_the_device_info_ask_to_forget() {
        let mut nav = Navigation {
            screen: Screen::Setting(Setting::DeviceInfo),
            ..Navigation::default()
        };
        let tap = |nav: &mut Navigation| gesture(nav, (233, 233), (233, 233));
        for _ in 1..FORGET_TAPS {
            tap(&mut nav);
        }
        assert!(!nav.take_forget());
        // ほかの操作をはさんだら、初めから数え直す。
        gesture(&mut nav, (26, 233), (26, 233));
        gesture(&mut nav, (233, 296), (233, 296));
        assert_eq!(nav.screen(), Screen::Setting(Setting::DeviceInfo));
        tap(&mut nav);
        assert!(!nav.take_forget());
        for _ in 1..FORGET_TAPS {
            tap(&mut nav);
        }
        assert!(nav.take_forget());
        assert!(!nav.take_forget());
    }

    #[test]
    fn sliders_preview_commit_and_cancel_without_changing_screens() {
        let stored = Levels::from_bytes([55, 0]);
        let mut nav = Navigation::new(stored, true);
        gesture(&mut nav, (233, 445), (233, 233));
        gesture(&mut nav, (95, 208), (95, 208));

        nav.handle(PointerEvent::Down(Point { x: 80, y: 265 }));
        assert_eq!(nav.levels().get(Level::Brightness), 10);
        nav.handle(PointerEvent::Move(Point { x: 366, y: 295 }));
        assert_eq!(nav.levels().get(Level::Brightness), 100);
        assert_eq!(nav.committed_levels(), stored);

        nav.handle(PointerEvent::Cancel);
        assert_eq!(nav.levels(), stored);

        gesture(&mut nav, (233, 291), (233, 291));
        assert_eq!(nav.committed_levels().to_bytes(), [55, 0]);
        gesture(&mut nav, (100, 291), (400, 310));
        assert_eq!(nav.committed_levels().to_bytes(), [100, 0]);
        assert_eq!(nav.screen(), Screen::Setting(Setting::Brightness));
    }

    #[test]
    fn wifi_search_ignores_old_results_and_pages_through_unique_names() {
        use crate::wifi::{Network, Security};
        fn network(name: &str) -> Network {
            Network {
                name: name.into(),
                security: Security::Open,
            }
        }
        let mut nav = Navigation::default();
        gesture(&mut nav, (233, 445), (233, 233));
        gesture(&mut nav, (200, 150), (200, 150));
        gesture(&mut nav, (350, 300), (350, 300));
        assert!(!nav.wifi().enabled());
        gesture(&mut nav, (233, 373), (233, 373));
        assert_eq!(nav.screen(), Screen::Setting(Setting::Wifi));
        gesture(&mut nav, (350, 300), (350, 300));
        gesture(&mut nav, (233, 373), (233, 373));
        let old = nav.wifi().request().unwrap();
        gesture(&mut nav, (35, 233), (35, 233));
        assert!(!nav.wifi_mut().complete(old, Ok(vec![network("stale")])));
        gesture(&mut nav, (233, 373), (233, 373));
        let request = nav.wifi().request().unwrap();
        assert_ne!(old, request);
        let names = ["A", "A", "", "B", "C", "D", "E"];
        assert!(
            nav.wifi_mut()
                .complete(request, Ok(names.map(network).to_vec()))
        );
        assert_eq!(
            nav.wifi()
                .view()
                .page()
                .2
                .iter()
                .map(|ap| ap.name.as_str())
                .collect::<Vec<_>>(),
            ["A", "B", "C", "D"]
        );
        gesture(&mut nav, (233, 286), (233, 170));
        assert_eq!(
            nav.wifi()
                .view()
                .page()
                .2
                .iter()
                .map(|ap| ap.name.as_str())
                .collect::<Vec<_>>(),
            ["E"]
        );
    }

    #[test]
    fn password_is_masked_validated_and_saved_only_for_an_active_success() {
        use crate::wifi::{Network, Security};
        let mut nav = Navigation::default();
        gesture(&mut nav, (233, 445), (233, 233));
        gesture(&mut nav, (200, 150), (200, 150));
        gesture(&mut nav, (233, 373), (233, 373));
        let scan = nav.wifi().request().unwrap();
        nav.wifi_mut().complete(
            scan,
            Ok(vec![Network {
                name: "Demo".into(),
                security: Security::Wpa2,
            }]),
        );
        gesture(&mut nav, (210, 139), (210, 139));
        assert_eq!(nav.screen(), Screen::WifiSetup);
        gesture(&mut nav, (233, 390), (233, 390));
        assert!(nav.wifi().attempt().is_none());
        for _ in 0..8 {
            gesture(&mut nav, (136, 226), (110, 226));
        }
        assert_eq!(nav.wifi().view().shown_password, "********");
        gesture(&mut nav, (233, 390), (233, 390));
        let id = nav.wifi().attempt().unwrap().id;
        assert_eq!(
            nav.wifi().attempt().unwrap().credentials.password,
            "bbbbbbbb"
        );
        assert!(nav.wifi().view().saved.is_none());
        assert!(nav.finish_wifi_connection(id, false).is_none());
        assert!(nav.wifi().view().saved.is_none());
        gesture(&mut nav, (233, 390), (233, 390));
        gesture(&mut nav, (233, 390), (233, 390));
        let id = nav.wifi().attempt().unwrap().id;
        gesture(&mut nav, (32, 233), (32, 233));
        assert!(nav.finish_wifi_connection(id, true).is_none());
        assert!(nav.wifi().view().saved.is_none());
        gesture(&mut nav, (210, 139), (210, 139));
        for _ in 0..8 {
            gesture(&mut nav, (136, 226), (136, 226));
        }
        gesture(&mut nav, (233, 390), (233, 390));
        let id = nav.wifi().attempt().unwrap().id;
        let saved = nav.finish_wifi_connection(id, true).unwrap();
        assert!(Credentials::decode(&saved.encode()).is_some_and(|decoded| decoded == saved));
        assert_eq!(nav.screen(), Screen::Setting(Setting::Wifi));

        nav.wifi_mut().toggle();
        nav.wifi_mut().toggle();
        let automatic = nav.wifi().attempt().unwrap();
        assert!(!automatic.manual);
        assert!(automatic.credentials == saved);
    }

    #[test]
    fn wifi_settings_opened_from_a_connection_error_return_to_the_connection() {
        let mut nav = Navigation::default();
        for expected in [Screen::Connecting, Screen::Settings] {
            if expected == Screen::Connecting {
                nav.show(Screen::Setting(Setting::Wifi));
            } else {
                nav.screen = Screen::Setting(Setting::Wifi);
            }
            let back = Point { x: 33, y: 233 };
            nav.handle(PointerEvent::Down(back));
            nav.handle(PointerEvent::Up(back));
            assert_eq!(nav.screen(), expected);
        }
    }
}
