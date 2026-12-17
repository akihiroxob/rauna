//! 接続画面と会話画面の絵。変わらない部分は `tools/build_ui_previews.swift` で作る。

use super::text;
use crate::{
    inbox::{
        bitmap::{self, rectangle},
        compose::{BACK, Rect},
    },
    preview::decode_background,
    ui::{DISPLAY_SIZE, Point, Release},
};

macro_rules! asset {
    ($name:literal) => {
        include_bytes!(concat!("../../../../assets/ui/", $name, ".rgb565.zlib")).as_slice()
    };
}

pub const CONNECTING: &[u8] = asset!("voice_connecting");
pub const OFFLINE: &[u8] = asset!("voice_offline");
pub const RECORDING: &[u8] = asset!("voice_recording");
pub const RECORDED: &[u8] = asset!("voice_recorded");
pub const SENDING: &[u8] = asset!("voice_sending");
pub const RECOGNIZING: &[u8] = asset!("voice_recognizing");
pub const ERROR: &[u8] = asset!("voice_error");
pub const ERROR_RERECORD: &[u8] = asset!("voice_error_rerecord");
pub const ERROR_RETURN: &[u8] = asset!("voice_error_return");
// ここから下は部屋に重ねる。
pub const WAITING: &[u8] = asset!("voice_waiting");
pub const WAITING_LONG: &[u8] = asset!("voice_waiting_long");
pub const REPLY: &[u8] = asset!("voice_reply");
pub const REPLY_TALL: &[u8] = asset!("voice_reply_tall");
pub const REPLY_FIRST: &[u8] = asset!("voice_reply_first");
pub const REPLY_MIDDLE: &[u8] = asset!("voice_reply_middle");
pub const REPLY_LAST: &[u8] = asset!("voice_reply_last");

pub const INK: u16 = 0xeef7;
pub const MUTED: u16 = 0xa636;
pub const GOLD: u16 = 0xd5f2;
pub const DIM: u16 = 0x534b;
pub const CORAL: u16 = 0xcbed;

/// この色の画素には会話の表示を重ねず、部屋を見せる。
pub const TRANSPARENT: u16 = 0xf81f;

pub const RECONNECT: Rect = Rect(112, 286, 242, 44);
pub const WIFI_SETTINGS: Rect = Rect(112, 343, 242, 44);

/// 直前に使った絵を展開したまま持ち、動きを描くたびの展開を避ける。
#[derive(Default)]
pub struct Backdrop {
    source: &'static [u8],
    pixels: Vec<u8>,
}

impl Backdrop {
    pub fn frame(&mut self, source: &'static [u8]) -> Vec<u8> {
        if !std::ptr::eq(self.source, source) {
            self.pixels = decode_background(source).expect("Decoding a voice screen failed");
            self.source = source;
        }
        self.pixels.clone()
    }
}

#[derive(Clone, Copy)]
pub struct Circle {
    pub x: i32,
    pub y: i32,
    pub radius: i32,
}

impl Circle {
    pub fn tapped(self, release: Release) -> bool {
        let inside = |point: Point| {
            let (dx, dy) = (point.x - self.x, point.y - self.y);
            dx * dx + dy * dy <= self.radius * self.radius
        };
        release.near_tap && inside(release.start) && inside(release.end)
    }
}

/// マイクを押せる範囲。見た目は直径58 px で、部屋と返答で共用する。
pub const MIC: Circle = Circle {
    x: 233,
    y: 400,
    radius: 36,
};
pub const MIC_ROWS: std::ops::Range<usize> = 366..450;
pub const MIC_COLUMNS: std::ops::Range<usize> = 192..274;
const MIC_PIXELS: &[u8; 82 * 84 * 2] = include_bytes!("../../../../assets/ui/voice-mic.bin");

/// 部屋の描画に重ねるマイクボタンの画素。ボタンの外は `None`。
pub fn mic_pixel(x: usize, y: usize) -> Option<u16> {
    if !MIC_ROWS.contains(&y) || !MIC_COLUMNS.contains(&x) {
        return None;
    }
    let at = ((y - MIC_ROWS.start) * MIC_COLUMNS.len() + x - MIC_COLUMNS.start) * 2;
    opaque(u16::from_le_bytes([MIC_PIXELS[at], MIC_PIXELS[at + 1]]))
}

pub fn opaque(color: u16) -> Option<u16> {
    (color != TRANSPARENT).then_some(color)
}

pub fn disc(frame: &mut [u8], Circle { x, y, radius }: Circle, color: u16) {
    for row in (y - radius).max(0)..=(y + radius).min(DISPLAY_SIZE - 1) {
        let half = (radius * radius - (row - y).pow(2)).isqrt();
        let left = (x - half).max(0) as usize;
        let right = (x + half).min(DISPLAY_SIZE - 1) as usize;
        rectangle(frame, left, row as usize, right - left + 1, 1, color);
    }
}

/// 待っている間だけ回る、輪の4分の1の弧。
pub fn ring(frame: &mut [u8], y: i32, radius: i32, step: usize) {
    use std::f32::consts::FRAC_PI_4;
    for part in 0..=24 {
        let angle = (step % 8) as f32 * FRAC_PI_4 + part as f32 * FRAC_PI_4 / 12.0;
        let dot = Circle {
            x: 233 + (angle.sin() * radius as f32).round() as i32,
            y: y - (angle.cos() * radius as f32).round() as i32,
            radius: 1,
        };
        disc(frame, dot, GOLD);
    }
}

/// 戻るの矢印。絵より広い範囲で受け付ける。
pub fn back_tapped(release: Release) -> bool {
    release.tap && BACK.contains(release.start) && BACK.contains(release.end)
}

/// 本文と補助の2行。`y` はベースライン。
pub fn message(frame: &mut [u8], y: usize, gap: usize, lines: [&str; 2]) {
    text::centered(frame, y, lines[0], INK);
    bitmap::centered(frame, y + gap - 16, lines[1], MUTED);
}

/// 接続できないときの画面。起動時と会話で共用する。
pub fn draw_offline(backdrop: &mut Backdrop, lines: [&str; 2]) -> Vec<u8> {
    let mut frame = backdrop.frame(OFFLINE);
    message(&mut frame, 225, 28, lines);
    frame
}
