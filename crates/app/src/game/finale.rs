//! 勝負がついたあとの演出。経過時間だけから絵を決める。

use std::time::{Duration, Instant};

use super::{
    art::{self, blend, unpack},
    rules::{Ending, Side},
};
use crate::{
    inbox::{
        bitmap::{rectangle, rounded},
        compose::Rect,
    },
    talk::{
        art::{GOLD, INK},
        text,
    },
    ui::{DISPLAY_SIZE, Point},
};

const SIZE: i32 = DISPLAY_SIZE;
/// 決着した盤を見せておく時間。
const PAUSE: Duration = Duration::from_millis(900);
const FRAME: Duration = Duration::from_millis(80);
/// 跳ね続けると電池を使うので、しばらくしたら止める。
const FRAMES: u32 = 100;

const CAT: i32 = 120;
const BANNER: (i32, i32) = (300, 100);
/// 大きな文字が飛び出すときの、フレームごとの大きさ（%）。
const POP: [i32; 6] = [30, 75, 118, 94, 104, 100];
const CONFETTI: [u16; 6] = [0xfe89, 0xf3cd, 0x6e5f, 0x8f0f, 0xfd12, 0xffff];
const LEAVES: [u16; 4] = [0xcbe6, 0xb2c5, 0xdd09, 0x8a65];

pub struct Finale {
    ending: Ending,
    since: Instant,
    shown: Option<u32>,
    /// 暗くした盤。毎回描き直さずに、この上へ重ねる。
    backdrop: Vec<u8>,
    cats: Vec<u8>,
    banners: Vec<u8>,
}

impl Finale {
    pub fn new(ending: Ending, now: Instant) -> Self {
        Self {
            ending,
            since: now + PAUSE,
            shown: None,
            backdrop: Vec::new(),
            cats: unpack(art::CATS, 4 * (CAT * CAT * 3) as usize),
            banners: unpack(art::BANNERS, 3 * (BANNER.0 * BANNER.1 * 3) as usize),
        }
    }

    /// 次の絵に進んだら `true` を返す。
    pub fn update(&mut self, now: Instant) -> bool {
        let Some(elapsed) = now.checked_duration_since(self.since) else {
            return false;
        };
        let frame = (elapsed.as_millis() / FRAME.as_millis()).min(FRAMES.into()) as u32;
        self.shown.replace(frame) != Some(frame)
    }

    pub fn is_showing(&self) -> bool {
        self.shown.is_some()
    }

    /// `board` は、演出を始めるときに一度だけ呼ぶ。
    pub fn draw(&mut self, board: impl FnOnce() -> Vec<u8>, words: &str) -> Vec<u8> {
        if self.backdrop.is_empty() {
            self.backdrop = board();
            for pixel in self.backdrop.as_chunks_mut::<2>().0 {
                // 各色を4分の1にする。
                *pixel = (u16::from_le_bytes(*pixel) >> 2 & 0x39e7).to_le_bytes();
            }
        }
        let mut frame = self.backdrop.clone();
        let step = self.shown.unwrap_or(0) as i32;
        let winner = self.ending.winner();
        match winner {
            Some(Side::Child) => falling(&mut frame, step, 46, 13, &CONFETTI, (7, 11)),
            Some(Side::Milna) => falling(&mut frame, step, 14, 5, &LEAVES, (11, 8)),
            None => falling(&mut frame, step, 18, 7, &CONFETTI, (6, 6)),
        }
        let resting = step >= FRAMES as i32;
        let jump = |offset: i32, height: i32| {
            // 放物線を描いて跳ねる。
            let at = (step + offset) % 8;
            if resting {
                0
            } else {
                at * (8 - at) * height / 16
            }
        };
        // 喜ぶねこは偶数番、くやしいねこはその次に入っている。
        match winner {
            Some(side) => {
                let cat = side as i32 * 2;
                self.cat(&mut frame, (208, 234 - jump(0, 30)), cat, CAT);
                let shiver = if resting { 0 } else { step % 2 * 4 - 2 };
                let loser = side.other() as i32 * 2 + 1;
                self.cat(&mut frame, (326 + shiver, 264), loser, CAT / 2);
            }
            None => {
                self.cat(&mut frame, (170, 240 - jump(0, 20)), 0, 88);
                self.cat(&mut frame, (296, 240 - jump(4, 20)), 2, 88);
            }
        }
        let (banner, reason) = match self.ending {
            Ending::Caught(Side::Child) => (0, "ミルナのねこをつかまえた！"),
            Ending::Reached(Side::Child) => (0, "一番おくまで行けた！"),
            Ending::Caught(Side::Milna) => (1, "ねこがつかまっちゃった"),
            Ending::Reached(Side::Milna) => (1, "ミルナが一番おくに着いた"),
            Ending::Draw => (2, "同じ形が3回出たよ"),
        };
        let scale = POP[(step as usize).min(POP.len() - 1)];
        sprite(&mut frame, (233, 104), BANNER, &self.banners, banner, scale);
        if step as usize >= POP.len() - 1 {
            rounded(
                &mut frame,
                Rect(78, 312, 310, 80),
                16,
                0x1106,
                0,
                0..SIZE as usize,
            );
            text::centered(&mut frame, 343, reason, GOLD);
            // 勝ったことは盤の上で言ったので、次は遊びに誘う。
            let words = if winner == Some(Side::Milna) {
                "もう一回やろう！"
            } else {
                words
            };
            text::centered(&mut frame, 378, words, INK);
        }
        frame
    }

    fn cat(&self, frame: &mut [u8], center: (i32, i32), index: i32, size: i32) {
        let scale = size * 100 / CAT;
        sprite(frame, center, (CAT, CAT), &self.cats, index, scale);
    }
}

/// 紙ふぶきと落ち葉。番号ごとに決まった場所と速さで落ち続ける。
fn falling(
    frame: &mut [u8],
    step: i32,
    count: i32,
    speed: i32,
    colors: &[u16],
    (width, height): (i32, i32),
) {
    if step >= FRAMES as i32 {
        return;
    }
    for at in 0..count {
        let pace = speed + at * 7 % 5;
        let y = (at * 97 + step * pace) % (SIZE + 60) - 30;
        // 最初は上から降り始める。
        if step * pace < y + 30 {
            continue;
        }
        let sway = [0, 4, 7, 4, 0, -4, -7, -4][((step / 2 + at) % 8) as usize];
        let x = at * 151 % SIZE + sway;
        // 裏返りながら落ちるように、幅を変える。
        let width =
            [width, width * 2 / 3, width / 3 + 1, width * 2 / 3][((step + at) % 4) as usize];
        let corners = [(0, 0), (width, 0), (0, height), (width, height)];
        if corners.into_iter().all(|(dx, dy)| {
            Point {
                x: x + dx,
                y: y + dy,
            }
            .inside_display()
        }) {
            let color = colors[at as usize % colors.len()];
            rectangle(
                frame,
                x as usize,
                y as usize,
                width as usize,
                height as usize,
                color,
            );
        }
    }
}

/// `center` を中心に、`scale` % の大きさで重ねる。画面の外は描かない。
fn sprite(
    frame: &mut [u8],
    center: (i32, i32),
    (width, height): (i32, i32),
    sheet: &[u8],
    index: i32,
    scale: i32,
) {
    let length = (width * height * 3) as usize;
    let texels = sheet[index as usize * length..][..length]
        .as_chunks::<3>()
        .0;
    let (wide, tall) = (width * scale / 100, height * scale / 100);
    let (left, top) = (center.0 - wide / 2, center.1 - tall / 2);
    for row in (0..tall).filter(|row| (0..SIZE).contains(&(top + row))) {
        for column in (0..wide).filter(|column| (0..SIZE).contains(&(left + column))) {
            let source = row * height / tall * width + column * width / wide;
            let [low, high, alpha] = texels[source as usize];
            if alpha > 0 {
                let at = (((top + row) * SIZE + left + column) * 2) as usize;
                let below = u16::from_le_bytes([frame[at], frame[at + 1]]);
                let color = blend(u16::from_le_bytes([low, high]), below, alpha.into());
                frame[at..at + 2].copy_from_slice(&color.to_le_bytes());
            }
        }
    }
}
