//! ミルナとの音声会話。LINE のメッセージとは別の画面と状態を持つ。
//!
//! 録音と通信は端末側が行い、この画面は `Command` で依頼して結果を受け取る。

pub mod art;
pub mod text;

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::{
    audio::{LEVEL_SAMPLES, MAX_SAMPLES, MAX_SECONDS, SAMPLE_RATE},
    inbox::{
        bitmap::{rectangle, rounded},
        compose::{BACK, Rect},
    },
    ui::{DISPLAY_SIZE, Release},
};
use art::{CARD, CORAL, Circle, DIM, GOLD, INK, LEFT_BUTTON, MIC, MUTED, RIGHT_BUTTON, button};

const SIZE: usize = DISPLAY_SIZE as usize;
const FRAME: Duration = Duration::from_millis(250);
/// 返答を待つ上限。過ぎても処理は取り消さず、もう一度確かめられる。
const WAIT_LIMIT: Duration = Duration::from_secs(60);
const MIN_SAMPLES: usize = SAMPLE_RATE * 3 / 10;
const BARS: usize = 27;

/// この色の画素には会話の表示を重ねず、部屋を見せる。
const TRANSPARENT: u16 = 0xf81f;

// 部屋にいるミルナの頭上に置く。
const BUBBLE: Rect = Rect(57, 90, 352, 122);
const BUBBLE_TEXT_X: usize = 77;
const BUBBLE_COLUMNS: usize = 12;
const LINE_HEIGHT: usize = 34;
const LINES_PER_PAGE: usize = 3;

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
    /// 部屋に戻る。
    Close,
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
    backdrop: Vec<u8>,
    phase: Phase,
    commands: VecDeque<Command>,
    samples: usize,
    levels: VecDeque<u8>,
    since: Instant,
    frame: usize,
    dirty: bool,
}

impl View {
    /// マイクボタンを押したときに開く。つながっていれば録音を始める。
    pub fn open(online: bool, now: Instant) -> Self {
        let mut view = Self {
            backdrop: art::backdrop(),
            phase: Phase::Failed(Failure::Offline),
            commands: VecDeque::new(),
            samples: 0,
            levels: VecDeque::new(),
            since: now,
            frame: 0,
            dirty: true,
        };
        if online {
            view.record(now);
        }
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
        self.dirty = true;
    }

    pub fn take_command(&mut self) -> Option<Command> {
        self.commands.pop_front()
    }

    /// 部屋に重ねて表示する画面かどうか。ミルナは手前に来て話す。
    pub fn shows_room(&self) -> bool {
        matches!(self.phase, Phase::Thinking { .. } | Phase::Reply { .. })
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
                let lines = text::wrap(&reply, BUBBLE_COLUMNS * text::CELL);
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
        match self.phase {
            Phase::Sending | Phase::Transcribing | Phase::Thinking { .. } => {
                if elapsed >= WAIT_LIMIT {
                    self.enter(Phase::Failed(Failure::Timeout), now);
                    return;
                }
                let frame = (elapsed.as_millis() / FRAME.as_millis()) as usize;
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
        self.commands.push_back(Command::Close);
    }

    pub fn release(&mut self, release: Release, online: bool, now: Instant) {
        match &mut self.phase {
            Phase::Recording { .. } => {
                if LEFT_BUTTON.button_tap(release) {
                    self.cancel();
                } else if RIGHT_BUTTON.button_tap(release) {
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
            Phase::Sending | Phase::Transcribing | Phase::Thinking { .. } => {}
            Phase::Reply { lines, page } => {
                let last = (lines.len() - 1) / LINES_PER_PAGE;
                let dx = release.end.x - release.start.x;
                let dy = release.end.y - release.start.y;
                if release.tap && BACK.contains(release.start) && BACK.contains(release.end) {
                    self.commands.push_back(Command::Close);
                } else if *page == last && MIC.tapped(release) {
                    if online {
                        self.record(now);
                    } else {
                        self.enter(Phase::Failed(Failure::Offline), now);
                    }
                } else if dx >= 60 && dx > 2 * dy.abs() && *page > 0 {
                    *page -= 1;
                    self.dirty = true;
                } else if (release.near_tap || -dx >= 60 && -dx > 2 * dy.abs()) && *page < last {
                    *page += 1;
                    self.dirty = true;
                }
            }
            Phase::Failed(failure) => {
                if LEFT_BUTTON.button_tap(release) {
                    self.commands.push_back(Command::Close);
                } else if RIGHT_BUTTON.button_tap(release) {
                    if *failure == Failure::Timeout {
                        self.commands.push_back(Command::Check);
                        self.enter(Phase::Transcribing, now);
                    } else if online {
                        self.record(now);
                    }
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
        let mut frame = if self.shows_room() {
            TRANSPARENT.to_le_bytes().repeat(SIZE * SIZE)
        } else {
            self.backdrop.clone()
        };
        match &self.phase {
            Phase::Recording { full } => self.draw_recording(&mut frame, *full),
            Phase::Sending | Phase::Transcribing => {
                let (state, detail) = if self.phase == Phase::Sending {
                    ("送信中…", "声を送っています")
                } else {
                    ("聞き取り中…", "少し待ってください")
                };
                art::title(&mut frame, "お話し");
                text::centered(&mut frame, 188, state, INK);
                art::dots(&mut frame, 233, 248, self.frame);
                text::centered(&mut frame, 284, detail, MUTED);
            }
            Phase::Thinking { heard } => draw_thinking(&mut frame, heard, self.frame),
            Phase::Reply { lines, page } => draw_reply(&mut frame, lines, *page),
            Phase::Failed(failure) => draw_failure(&mut frame, *failure),
        }
        Some(frame)
    }

    fn draw_recording(&self, frame: &mut [u8], full: bool) {
        if full {
            art::title(frame, "録音できました");
        } else {
            art::title(frame, "録音中");
            let dot = Circle {
                x: 174,
                y: 69,
                radius: 8,
            };
            art::disc(frame, dot, CORAL);
        }
        // 新しい音を右端に加える。まだ音がない部分は細い線にする。
        for bar in 0..BARS {
            let level = (bar + self.levels.len())
                .checked_sub(BARS)
                .map_or(0, |index| usize::from(self.levels[index]));
            let height = 4 + level * 76 / 100;
            let color = if level == 0 { DIM } else { GOLD };
            rectangle(frame, 100 + bar * 10, 170 - height / 2, 5, height, color);
        }
        let seconds = self.samples / SAMPLE_RATE;
        let timer = format!("00:{seconds:02} / 00:{MAX_SECONDS:02}");
        text::centered(frame, 240, &timer, MUTED);
        button(frame, LEFT_BUTTON, "やめる", false);
        button(frame, RIGHT_BUTTON, "送る", true);
    }
}

/// 部屋の画素に重ねる会話の表示。部屋を見せる位置では `None`。
pub fn overlay_pixel(overlay: &[u8], x: usize, y: usize) -> Option<u16> {
    let at = (y * SIZE + x) * 2;
    let color = u16::from_le_bytes([overlay[at], overlay[at + 1]]);
    (color != TRANSPARENT).then_some(color)
}

/// 部屋の上でも読めるように、緑の地と金の線を付けた枠。
fn panel(frame: &mut [u8], rect: Rect, radius: usize) {
    let Rect(x, y, width, height) = rect;
    rounded(frame, rect, radius, GOLD, 0, 0..SIZE);
    let inner = Rect(x + 2, y + 2, width - 4, height - 4);
    rounded(frame, inner, radius - 2, CARD, 0, 0..SIZE);
}

fn label(frame: &mut [u8], y: usize, value: &str) {
    let width = text::width(value) + 32;
    panel(frame, Rect((SIZE - width) / 2, y, width, 42), 13);
    text::centered(frame, y + 8, value, INK);
}

/// 吹き出しから、いつもの位置にいるミルナへ向けた尾。
fn tail(frame: &mut [u8], bottom: usize) {
    for row in 0..22 {
        let half = (22 - row) / 2;
        rectangle(frame, 246 - half, bottom - 2 + row, half * 2 + 1, 1, GOLD);
        if half > 2 {
            rectangle(frame, 248 - half, bottom - 2 + row, half * 2 - 3, 1, CARD);
        }
    }
}

fn draw_thinking(frame: &mut [u8], heard: &str, step: usize) {
    let mut lines = text::wrap(heard, 10 * text::CELL);
    let more = lines.len() > 1;
    lines.truncate(1);
    if let Some(mut line) = lines.pop() {
        if more {
            line.push('…');
        }
        label(frame, 84, &line);
    }
    let Rect(x, y, width, height) = Rect(196, 160, 100, 52);
    panel(frame, Rect(x, y, width, height), 22);
    tail(frame, y + height);
    art::dots(frame, (x + width / 2) as i32, (y + height / 2) as i32, step);
    label(frame, 396, "考え中…");
}

fn draw_reply(frame: &mut [u8], lines: &[String], page: usize) {
    let Rect(_, y, _, height) = BUBBLE;
    panel(frame, BUBBLE, 24);
    tail(frame, y + height);
    let shown = &lines[page * LINES_PER_PAGE..lines.len().min((page + 1) * LINES_PER_PAGE)];
    let top = y + (height - shown.len() * LINE_HEIGHT) / 2 + (LINE_HEIGHT - text::CELL) / 2;
    for (row, line) in shown.iter().enumerate() {
        text::draw(frame, BUBBLE_TEXT_X, top + row * LINE_HEIGHT, line, INK);
    }
    let pages = lines.len().div_ceil(LINES_PER_PAGE);
    if page + 1 < pages {
        label(frame, 396, &format!("次へ {}/{pages}", page + 1));
    } else {
        // 最後のページでは、部屋と同じ位置のマイクから続けて話せる。
        art::draw_mic(frame);
    }
    art::back(frame);
}

fn draw_failure(frame: &mut [u8], failure: Failure) {
    let lines = match failure {
        Failure::Offline => ["通信できません", "Wi-Fiを確かめてください"],
        Failure::Microphone => ["マイクが使えません", "少し待って試してください"],
        Failure::TooShort => ["録音が短すぎます", "もう一度話してください"],
        Failure::NoSpeech => ["聞き取れませんでした", "もう一度話してください"],
        Failure::Network => ["送信できませんでした", "もう一度話してください"],
        Failure::Timeout => ["時間がかかっています", "返事を確かめられます"],
        Failure::Unavailable => ["まだお話しできません", "準備中です"],
    };
    let retry = if failure == Failure::Timeout {
        "確かめる"
    } else {
        "もう一度"
    };
    art::notice(frame, "お話し", lines, ["部屋へ", retry]);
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
