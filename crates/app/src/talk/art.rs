//! 接続画面と会話画面で共用する部品。枠と配色はほかの画面に揃える。

use super::text;
use crate::{
    inbox::{
        bitmap::{rectangle, rounded},
        compose::Rect,
    },
    preview::decode_background,
    ui::{DISPLAY_SIZE, Point, Release},
};

const SIZE: usize = DISPLAY_SIZE as usize;
const BACKDROP: &[u8] = include_bytes!("../../../../assets/ui/plain.rgb565.zlib");

// 受信箱と同じ色。
pub const INK: u16 = 0xf71a;
pub const MUTED: u16 = 0xb657;
pub const GOLD: u16 = 0xf652;
pub const CARD: u16 = 0x3288;
pub const BUTTON: u16 = 0xc5b1;
pub const BUTTON_INK: u16 = 0x1964;
pub const DIM: u16 = 0x51c3;
pub const CORAL: u16 = 0xdc2f;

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

/// メイン画面のマイクボタン。ミルナに重ならないよう足元より下に置く。
/// 見た目は直径68 px、押せる範囲は直径80 px。
pub const MIC: Circle = Circle {
    x: 233,
    y: 422,
    radius: 40,
};
const MIC_FACE: i32 = 34;
pub const MIC_ROWS: std::ops::Range<usize> = 388..458;
pub const MIC_COLUMNS: std::ops::Range<usize> = 198..268;

/// 部屋の描画に重ねるマイクボタンの画素。ボタンの外は `None`。
pub fn mic_pixel(x: usize, y: usize, online: bool) -> Option<u16> {
    let (dx, dy) = (x as i32 - MIC.x, y as i32 - MIC.y);
    let distance = dx * dx + dy * dy;
    if distance > MIC_FACE * MIC_FACE {
        return None;
    }
    let (rim, ink) = if online { (GOLD, INK) } else { (DIM, MUTED) };
    if distance >= (MIC_FACE - 3).pow(2) {
        return Some(rim);
    }
    // 使えないときは色に加えて斜線でも示す。
    if !online && (dx + dy).abs() <= 1 && dx.abs() <= 17 {
        return Some(CORAL);
    }
    let capsule = dx * dx + (dy - dy.clamp(-12, -2)).pow(2) <= 49;
    let cup = dx * dx + (dy + 2).pow(2);
    let holder = dy >= -2 && (12 * 12..=15 * 15).contains(&cup);
    let stand = dx.abs() <= 1 && (12..20).contains(&dy) || dx.abs() <= 8 && (19..22).contains(&dy);
    Some(if capsule || holder || stand {
        ink
    } else {
        BUTTON_INK
    })
}

pub fn draw_mic(frame: &mut [u8]) {
    for y in MIC_ROWS {
        for x in MIC_COLUMNS {
            if let Some(color) = mic_pixel(x, y, true) {
                rectangle(frame, x, y, 1, 1, color);
            }
        }
    }
}

pub fn disc(frame: &mut [u8], Circle { x, y, radius }: Circle, color: u16) {
    for row in (y - radius).max(0)..=(y + radius).min(DISPLAY_SIZE - 1) {
        let half = (radius * radius - (row - y).pow(2)).isqrt();
        let left = (x - half).max(0) as usize;
        let right = (x + half).min(DISPLAY_SIZE - 1) as usize;
        rectangle(frame, left, row as usize, right - left + 1, 1, color);
    }
}

pub fn backdrop() -> Vec<u8> {
    decode_background(BACKDROP).expect("Decoding the embedded backdrop failed")
}

/// ほかの画面と同じ位置の見出し。下の罫線は背景に含まれる。
pub fn title(frame: &mut [u8], value: &str) {
    text::centered(frame, 56, value, INK);
}

/// 待機中の点。進み具合は分からないので割合を示さない。
pub fn dots(frame: &mut [u8], x: i32, y: i32, step: usize) {
    for dot in 0..3 {
        let (radius, color) = if step % 3 == dot {
            (6, GOLD)
        } else {
            (4, MUTED)
        };
        let x = x + (dot as i32 - 1) * 24;
        disc(frame, Circle { x, y, radius }, color);
    }
}

pub const LEFT_BUTTON: Rect = Rect(92, 312, 134, 60);
pub const RIGHT_BUTTON: Rect = Rect(240, 312, 134, 60);

pub fn button(frame: &mut [u8], rect: Rect, label: &str, primary: bool) {
    let Rect(x, y, width, height) = rect;
    let (fill, ink) = if primary {
        (BUTTON, BUTTON_INK)
    } else {
        (CARD, INK)
    };
    rounded(frame, rect, 13, fill, 0, 0..SIZE);
    text::draw(
        frame,
        x + (width - text::width(label)) / 2,
        y + (height - text::CELL) / 2,
        label,
        ink,
    );
}

/// 2つのボタンで次の操作を選ぶ、つながらないときなどの画面。
pub fn notice(frame: &mut [u8], heading: &str, lines: [&str; 2], buttons: [&str; 2]) {
    title(frame, heading);
    text::centered(frame, 166, lines[0], INK);
    text::centered(frame, 218, lines[1], MUTED);
    button(frame, LEFT_BUTTON, buttons[0], false);
    button(frame, RIGHT_BUTTON, buttons[1], true);
}

/// 部屋の上でも見える、左端中央の戻る矢印。
pub fn back(frame: &mut [u8]) {
    disc(
        frame,
        Circle {
            x: 40,
            y: 233,
            radius: 22,
        },
        BUTTON_INK,
    );
    for i in 0..10 {
        rectangle(frame, 34 + i, 233 - i, 3, 2, INK);
        rectangle(frame, 34 + i, 232 + i, 3, 2, INK);
    }
}
