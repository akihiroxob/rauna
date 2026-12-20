//! ミルナとの音声会話。LINE のメッセージとは別の画面と状態を持つ。
//!
//! 録音と通信は端末側が行い、この画面は `Command` で依頼して結果を受け取る。

pub mod art;
pub mod text;
pub mod voice;

use std::collections::VecDeque;
use std::ops::Range;
use std::time::{Duration, Instant};

use crate::{
    audio::{LEVEL_SAMPLES, MAX_SAMPLES, SAMPLE_RATE},
    inbox::{
        bitmap::{rectangle, rounded},
        compose::Rect,
    },
    preview::draw_tinted_mask,
    room::Acting,
    ui::{DISPLAY_SIZE, Release, Screen, Setting},
};
use art::{Backdrop, CORAL, Circle, DIM, GOLD, INK, MUTED};

const SIZE: usize = DISPLAY_SIZE as usize;
const FRAME: Duration = Duration::from_millis(125);
/// 返答を待つ上限。過ぎても処理は取り消さず、もう一度確かめられる。
const WAIT_LIMIT: Duration = Duration::from_secs(60);
/// 返答を話す速さ。読み終わる頃に口を閉じる。
const SPEECH_PER_CHARACTER: Duration = Duration::from_millis(140);
const MIN_SAMPLES: usize = SAMPLE_RATE * 3 / 10;
const BARS: usize = 35;

const CANCEL: Rect = Rect(91, 334, 132, 44);
const SEND: Rect = Rect(243, 334, 132, 44);
const LINE_WIDTH: usize = 274;
const LINE_HEIGHT: usize = 28;
const LINES_PER_PAGE: usize = 3;

/// ページ送りの矢印を押せる範囲。見た目は直径42 px。
const fn arrow(x: i32, y: i32) -> Circle {
    Circle { x, y, radius: 34 }
}
/// 最後のページでは、同じ場所が「とじる」になる。
const NEXT: Circle = arrow(347, 386);
const PREVIOUS: Circle = arrow(119, 386);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Command {
    /// マイクを開いて録音を始める。
    Record,
    /// マイクを止め、音声を消す。
    Discard,
    /// 録音を終えて送る。
    Send,
    /// 送信済みの発言の結果を、同じ ID で確かめる。
    Check,
    /// 会話を離れて、ほかの画面を開く。
    Leave(Screen),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Failure {
    Offline,
    Microphone,
    TooShort,
    NoSpeech,
    Network,
    Timeout,
    Unavailable,
}

/// 会話エラーで選べる操作。できないことは表示しない。
#[derive(Clone, Copy, Eq, PartialEq)]
enum Recovery {
    Check,
    Rerecord,
    Return,
}

impl Recovery {
    fn rerecord(self) -> Option<Rect> {
        match self {
            Self::Check => Some(Rect(112, 309, 242, 44)),
            Self::Rerecord => Some(Rect(112, 274, 242, 44)),
            Self::Return => None,
        }
    }

    fn leave(self) -> Rect {
        let y = match self {
            Self::Check => 365,
            Self::Rerecord => 330,
            Self::Return => 295,
        };
        Rect(145, y, 176, 44)
    }
}

const CHECK: Rect = Rect(112, 254, 242, 44);

impl Failure {
    fn recovery(self) -> Recovery {
        match self {
            // 送信は済んでいるので、声を送り直さずに結果だけを確かめる。
            Self::Timeout => Recovery::Check,
            Self::Unavailable => Recovery::Return,
            _ => Recovery::Rerecord,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Update {
    /// サーバーが音声を受け取った。
    Received,
    /// 文字起こしが確定した。
    Heard(String),
    Reply(String),
    Failed(Failure),
}

#[derive(Debug, Eq, PartialEq)]
enum Phase {
    Recording { full: bool },
    Sending,
    Transcribing,
    Thinking { heard: String },
    Reply { lines: Vec<String>, page: usize },
    Failed(Failure),
}

pub struct View {
    backdrop: Backdrop,
    phase: Phase,
    commands: VecDeque<Command>,
    samples: usize,
    levels: VecDeque<u8>,
    since: Instant,
    frame: usize,
    speaking: bool,
    dirty: bool,
}

impl View {
    /// マイクボタンを押したときに開く。つながっていれば録音を始める。
    pub fn open(online: bool, now: Instant) -> Self {
        let mut view = Self {
            backdrop: Backdrop::default(),
            phase: Phase::Failed(Failure::Offline),
            commands: VecDeque::new(),
            samples: 0,
            levels: VecDeque::new(),
            since: now,
            frame: 0,
            speaking: false,
            dirty: true,
        };
        if online {
            view.record(now);
        }
        view
    }

    /// 眠る前に送った発言の返事が届いたときに、続きから開く。
    pub fn resume(update: Update, now: Instant) -> Self {
        let mut view = Self::open(false, now);
        view.enter(Phase::Transcribing, now);
        view.update(update, now);
        view
    }

    /// ミルナから話しかける。`pages` の1つを1ページに出す。
    pub fn speak(pages: &[&str], now: Instant) -> Self {
        let mut view = Self::open(false, now);
        let mut lines = Vec::new();
        for page in pages {
            let start = lines.len();
            lines.extend(text::wrap(page, LINE_WIDTH));
            debug_assert!(lines.len() <= start + LINES_PER_PAGE);
            lines.resize(start + LINES_PER_PAGE, String::new());
        }
        while lines.last().is_some_and(String::is_empty) {
            lines.pop();
        }
        view.enter(Phase::Reply { lines, page: 0 }, now);
        view
    }

    fn record(&mut self, now: Instant) {
        self.samples = 0;
        self.levels.clear();
        self.commands.push_back(Command::Record);
        self.enter(Phase::Recording { full: false }, now);
    }

    fn enter(&mut self, phase: Phase, now: Instant) {
        self.phase = phase;
        self.since = now;
        self.frame = 0;
        self.speaking = matches!(self.phase, Phase::Reply { .. });
        self.dirty = true;
    }

    /// 開いたページを初めから話す。
    fn turned_page(&mut self, now: Instant) {
        self.since = now;
        self.speaking = true;
        self.dirty = true;
    }

    pub fn take_command(&mut self) -> Option<Command> {
        self.commands.pop_front()
    }

    /// 部屋に重ねて表示する画面かどうか。
    pub fn shows_room(&self) -> bool {
        matches!(self.phase, Phase::Thinking { .. } | Phase::Reply { .. })
    }

    /// 録音中と返事を待つ間は、操作がなくても本体を眠らせない。
    pub fn keeps_awake(&self) -> bool {
        self.is_waiting() || matches!(self.phase, Phase::Recording { full: false })
    }

    /// 送った発言の返事を待っているか。
    pub fn is_waiting(&self) -> bool {
        matches!(
            self.phase,
            Phase::Sending | Phase::Transcribing | Phase::Thinking { .. }
        )
    }

    /// 部屋にいるミルナの振る舞い。
    pub fn acting(&self) -> Acting {
        match self.phase {
            Phase::Thinking { .. } => Acting::Thinking,
            Phase::Reply { .. } if self.speaking => Acting::Talking,
            Phase::Reply { .. } => Acting::Attending,
            _ => Acting::Resting,
        }
    }

    /// 録音済みの長さと直近の音量を伝える。
    pub fn capture(&mut self, samples: usize, level: u8) {
        let Phase::Recording { full } = &mut self.phase else {
            return;
        };
        let samples = samples.min(MAX_SAMPLES);
        if samples / LEVEL_SAMPLES != self.samples / LEVEL_SAMPLES {
            self.levels.push_back(level);
            if self.levels.len() > BARS {
                self.levels.pop_front();
            }
            self.dirty = true;
        }
        self.samples = samples;
        if samples == MAX_SAMPLES && !*full {
            // 上限で録音だけが止まる。送るかどうかは本人が選ぶ。
            *full = true;
            self.dirty = true;
        }
    }

    pub fn update(&mut self, update: Update, now: Instant) {
        let phase = match (&self.phase, update) {
            (Phase::Recording { .. }, Update::Failed(failure)) => Phase::Failed(failure),
            (Phase::Recording { .. } | Phase::Reply { .. } | Phase::Failed(_), _) => return,
            (_, Update::Received) => Phase::Transcribing,
            (_, Update::Heard(heard)) => Phase::Thinking { heard },
            (_, Update::Reply(reply)) => {
                let lines = text::wrap(&reply, LINE_WIDTH);
                if lines.is_empty() {
                    Phase::Failed(Failure::Network)
                } else {
                    Phase::Reply { lines, page: 0 }
                }
            }
            (_, Update::Failed(failure)) => Phase::Failed(failure),
        };
        if phase != self.phase {
            self.enter(phase, now);
        }
    }

    /// 待機中の動きと、返答を待つ上限を進める。
    pub fn tick(&mut self, now: Instant) {
        let elapsed = now.duration_since(self.since);
        match &self.phase {
            Phase::Reply { lines, page } => {
                let characters: usize = lines[page_lines(lines, *page)]
                    .iter()
                    .map(|line| line.chars().count())
                    .sum();
                self.speaking = elapsed < SPEECH_PER_CHARACTER * characters as u32;
            }
            Phase::Sending | Phase::Transcribing | Phase::Thinking { .. } => {
                if elapsed >= WAIT_LIMIT {
                    self.enter(Phase::Failed(Failure::Timeout), now);
                    return;
                }
                // 部屋に重ねる間は画面全体を描き直すので、動きを少なくする。
                let interval = if self.shows_room() { FRAME * 4 } else { FRAME };
                let frame = (elapsed.as_millis() / interval.as_millis()) as usize;
                self.dirty |= frame != self.frame;
                self.frame = frame;
            }
            _ => {}
        }
    }

    /// 蓋を閉じたときは、録音中の音声を送らずに捨てる。
    pub fn lid_closed(&mut self) {
        if matches!(self.phase, Phase::Recording { .. }) {
            self.cancel();
        }
    }

    fn cancel(&mut self) {
        self.commands.push_back(Command::Discard);
        self.leave(Screen::Main);
    }

    fn leave(&mut self, screen: Screen) {
        self.commands.push_back(Command::Leave(screen));
    }

    fn record_if(&mut self, online: bool, now: Instant) {
        if online {
            self.record(now);
        } else {
            self.enter(Phase::Failed(Failure::Offline), now);
        }
    }

    pub fn release(&mut self, release: Release, online: bool, now: Instant) {
        match &mut self.phase {
            Phase::Recording { .. } => {
                if CANCEL.button_tap(release) {
                    self.cancel();
                } else if SEND.button_tap(release) {
                    let failure = if self.samples < MIN_SAMPLES {
                        Failure::TooShort
                    } else if !online {
                        Failure::Offline
                    } else {
                        self.commands.push_back(Command::Send);
                        self.enter(Phase::Sending, now);
                        return;
                    };
                    self.commands.push_back(Command::Discard);
                    self.enter(Phase::Failed(failure), now);
                }
            }
            Phase::Sending | Phase::Transcribing | Phase::Thinking { .. } => {
                if art::back_tapped(release) {
                    self.leave(Screen::Main);
                }
            }
            Phase::Reply { lines, page } => {
                let last = (lines.len() - 1) / LINES_PER_PAGE;
                if *page > 0 && PREVIOUS.tapped(release) {
                    *page -= 1;
                    self.turned_page(now);
                } else if NEXT.tapped(release) {
                    if *page < last {
                        *page += 1;
                        self.turned_page(now);
                    } else {
                        self.leave(Screen::Main);
                    }
                }
            }
            Phase::Failed(Failure::Offline) => {
                if art::back_tapped(release) {
                    self.leave(Screen::Main);
                } else if art::RECONNECT.button_tap(release) {
                    self.leave(Screen::Connecting);
                } else if art::WIFI_SETTINGS.button_tap(release) {
                    self.leave(Screen::Setting(Setting::Wifi));
                }
            }
            Phase::Failed(failure) => {
                let recovery = failure.recovery();
                // ボタンの間が狭いので、余白を広げずに判定する。
                let hit = |rect: Rect| {
                    release.near_tap && rect.contains(release.start) && rect.contains(release.end)
                };
                if hit(recovery.leave()) {
                    self.leave(Screen::Main);
                } else if recovery.rerecord().is_some_and(hit) {
                    self.record_if(online, now);
                } else if recovery == Recovery::Check && hit(CHECK) {
                    self.commands.push_back(Command::Check);
                    self.enter(Phase::Transcribing, now);
                }
            }
        }
    }

    /// 前回から変わったときだけ画面全体の RGB565 を返す。
    /// `shows_room` のときは、`overlay_pixel` で部屋に重ねる。
    pub fn draw(&mut self) -> Option<Vec<u8>> {
        if !std::mem::take(&mut self.dirty) {
            return None;
        }
        let backdrop = &mut self.backdrop;
        Some(match &self.phase {
            Phase::Recording { full } => {
                let mut frame = backdrop.frame(if *full { art::RECORDED } else { art::RECORDING });
                draw_recording(&mut frame, &self.levels, self.samples, *full);
                frame
            }
            Phase::Sending => {
                let mut frame = backdrop.frame(art::SENDING);
                // 転送量を測れるまでは、割合を示さずに動きだけを見せる。
                let step = self.frame % 24;
                let offset = step.min(24 - step) * 14;
                let bar = Rect(112 + offset, 294, 74, 6);
                rounded(&mut frame, bar, 3, GOLD, 0, 0..SIZE);
                frame
            }
            Phase::Transcribing => {
                let mut frame = backdrop.frame(art::RECOGNIZING);
                art::ring(&mut frame, 326, 17, self.frame);
                frame
            }
            Phase::Thinking { heard } => draw_thinking(backdrop, heard, self.frame),
            Phase::Reply { lines, page } => draw_reply(backdrop, lines, *page),
            Phase::Failed(failure) => draw_failure(backdrop, *failure),
        })
    }
}

/// 部屋の画素に重ねる会話の表示。部屋を見せる位置では `None`。
pub fn overlay_pixel(overlay: &[u8], x: usize, y: usize) -> Option<u16> {
    let at = (y * SIZE + x) * 2;
    art::opaque(u16::from_le_bytes([overlay[at], overlay[at + 1]]))
}

/// 決まった文字だけの字形を並べる。
fn draw_digits<const WIDTH: usize>(
    frame: &mut [u8],
    (mut x, y): (usize, usize),
    masks: &[u8],
    value: &str,
    color: u16,
    advance: impl Fn(u8) -> usize,
) {
    let cell = masks.len() / 11;
    for character in value.bytes() {
        let step = advance(character);
        if character != b' ' {
            // `/` と `:` は数字の次の、最後のセルにある。
            let index = if character.is_ascii_digit() {
                usize::from(character - b'0')
            } else {
                10
            };
            let left = x + step / 2 - WIDTH / 2;
            draw_tinted_mask::<WIDTH>(frame, left, y, &masks[index * cell..][..cell], color);
        }
        x += step;
    }
}

fn draw_recording(frame: &mut [u8], levels: &VecDeque<u8>, samples: usize, full: bool) {
    const TIMER: &[u8; 11 * 28 * 44] = include_bytes!("../../../assets/ui/voice-timer.bin");
    // マイクから音が届くまでは、録音中と示さない。
    if samples > 0 && !full {
        let dot = Circle {
            x: 233,
            y: 126,
            radius: 5,
        };
        art::disc(frame, dot, CORAL);
    }
    // 新しい音を右端に加える。上の案内と重ならない高さに収める。
    for bar in 0..BARS {
        let level = (bar + levels.len())
            .checked_sub(BARS)
            .map_or(0, |index| usize::from(levels[index]));
        let height = 4 + level * 58 / 100;
        let color = if level == 0 { DIM } else { GOLD };
        let y = 194 - height / 2;
        rectangle(frame, 97 + bar * 8, y + 1, 4, height - 2, color);
        rectangle(frame, 98 + bar * 8, y, 2, height, color);
    }
    let timer = format!("00:{:02}", samples / SAMPLE_RATE);
    let advance = |c| if c == b':' { 14 } else { 24 };
    draw_digits::<28>(frame, (178, 234), TIMER, &timer, INK, advance);
}

fn draw_lines(frame: &mut [u8], y: usize, lines: &[String]) {
    for (row, line) in lines.iter().enumerate() {
        text::centered(frame, y + row * LINE_HEIGHT, line, INK);
    }
}

fn draw_thinking(backdrop: &mut Backdrop, heard: &str, step: usize) -> Vec<u8> {
    let mut lines = text::wrap(heard, LINE_WIDTH);
    if lines.len() > LINES_PER_PAGE {
        // 全文ではないことが分かるように、末尾に「…」を付ける。
        lines.truncate(LINES_PER_PAGE);
        let line = &mut lines[LINES_PER_PAGE - 1];
        while text::width(line) + text::EM > LINE_WIDTH {
            line.pop();
        }
        line.push('…');
    }
    let (source, y) = if lines.len() < LINES_PER_PAGE {
        (art::WAITING, 192)
    } else {
        (art::WAITING_LONG, 210)
    };
    let mut frame = backdrop.frame(source);
    draw_lines(&mut frame, 113, &lines);
    for dot in 0..3 {
        let (radius, color) = if step % 3 == dot {
            (2, INK)
        } else {
            (1, MUTED)
        };
        let x = 324 + dot as i32 * 7;
        art::disc(&mut frame, Circle { x, y, radius }, color);
    }
    frame
}

fn page_lines(lines: &[String], page: usize) -> Range<usize> {
    page * LINES_PER_PAGE..lines.len().min((page + 1) * LINES_PER_PAGE)
}

fn draw_reply(backdrop: &mut Backdrop, lines: &[String], page: usize) -> Vec<u8> {
    const PAGE: &[u8; 11 * 10 * 18] = include_bytes!("../../../assets/ui/voice-page.bin");
    let pages = lines.len().div_ceil(LINES_PER_PAGE);
    // 3行のページは2行用の枠に入らない。
    let (source, center) = match (page, pages) {
        (_, 1) if lines.len() < LINES_PER_PAGE => (art::REPLY, 129),
        (_, 1) => (art::REPLY_TALL, 132),
        (0, _) => (art::REPLY_FIRST, 132),
        _ if page + 1 == pages => (art::REPLY_LAST, 132),
        _ => (art::REPLY_MIDDLE, 132),
    };
    let mut frame = backdrop.frame(source);
    let mut shown = &lines[page_lines(lines, page)];
    // 短いページを次のページと分ける空行は、高さに数えない。
    while let [rest @ .., last] = shown
        && last.is_empty()
    {
        shown = rest;
    }
    let top = center - (shown.len() - 1) * LINE_HEIGHT / 2;
    draw_lines(&mut frame, top, shown);
    if pages > 1 {
        let number = format!("{} / {pages}", page + 1);
        let width = number.len() * 9;
        let x = (SIZE - width) / 2;
        // 部屋の明るさによらず読めるように、濃い地を敷く。
        let plate = Rect(x - 8, 375, width + 16, 20);
        rounded(&mut frame, plate, 10, 0x1963, 0, 0..SIZE);
        draw_digits::<10>(&mut frame, (x, 377), PAGE, &number, MUTED, |_| 9);
    }
    frame
}

fn draw_failure(backdrop: &mut Backdrop, failure: Failure) -> Vec<u8> {
    let lines = match failure {
        Failure::Offline => {
            let lines = ["通信がつながりません。", "もう一度つないでみてね。"];
            return art::draw_offline(backdrop, lines);
        }
        Failure::Microphone => ["声を録音できませんでした。", "もう一度試してみてね。"],
        Failure::TooShort => ["声が短すぎたみたいです。", "もう一度話しかけてね。"],
        Failure::NoSpeech => ["ことばを聞き取れませんでした。", "もう一度話しかけてね。"],
        Failure::Network => ["声を届けられませんでした。", "もう一度話しかけてね。"],
        Failure::Timeout => ["返事を受け取れませんでした。", "もう一度試してみてね。"],
        Failure::Unavailable => ["まだお話しできません。", "もう少し待っていてね。"],
    };
    let mut frame = backdrop.frame(match failure.recovery() {
        Recovery::Check => art::ERROR,
        Recovery::Rerecord => art::ERROR_RERECORD,
        Recovery::Return => art::ERROR_RETURN,
    });
    art::message(&mut frame, 203, 27, lines);
    frame
}

/// Worker につながる前に画面の流れを試すための、決まった応答。
pub struct DemoReply {
    started: Instant,
    sent: usize,
}

impl DemoReply {
    pub fn new(now: Instant) -> Self {
        Self {
            started: now,
            sent: 0,
        }
    }

    pub fn poll(&mut self, now: Instant) -> Option<Update> {
        let (after, update) = match self.sent {
            0 => (800, Update::Received),
            1 => (2000, Update::Heard("今日なにしてたの？".into())),
            2 => (
                5000,
                Update::Reply(
                    "朝はリンゴを食べたよ！すごく甘かったの。\nそのあと学校に行って、フィアと図書館で本を読んだんだ。"
                        .into(),
                ),
            ),
            _ => return None,
        };
        (now.duration_since(self.started) >= Duration::from_millis(after)).then(|| {
            self.sent += 1;
            update
        })
    }
}

#[cfg(test)]
mod tests;
