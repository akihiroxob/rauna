//! 将棋の画面の絵。駒と背景は `tools/build_game_art.swift` で作る。

use miniz_oxide::inflate::decompress_to_vec_zlib_with_limit;

use super::rules::{COLUMNS, Kind, Piece, SQUARES, Side};
use crate::{
    inbox::{
        bitmap::{rectangle, rounded},
        compose::Rect,
    },
    preview::decode_background,
    talk::{
        art::{Circle, GOLD, INK, MUTED, disc},
        text,
    },
    ui::{DISPLAY_SIZE, Point},
};

const SIZE: usize = DISPLAY_SIZE as usize;
const BACKGROUND: &[u8] = include_bytes!("../../../../assets/ui/game.rgb565.zlib");
const PIECES: &[u8] = include_bytes!("../../../../assets/ui/game-pieces.zlib");
const HELD: &[u8] = include_bytes!("../../../../assets/ui/game-held.zlib");
pub const CATS: &[u8] = include_bytes!("../../../../assets/ui/game-cats.zlib");
pub const BANNERS: &[u8] = include_bytes!("../../../../assets/ui/game-banners.zlib");
const PIECE: usize = 76;
const HELD_PIECE: usize = 56;
/// RGB565 の2バイトと、不透明度の1バイト。
const TEXEL: usize = 3;

pub const CELL: usize = 84;
pub const BOARD: Rect = Rect(107, 60, CELL * COLUMNS, CELL * 4);
const HANDS: [usize; 2] = [372, 38];
const HAND_TOP: usize = 136;
const HAND_PITCH: usize = 64;

/// 画面下の2つのボタン。
pub const LEFT_BUTTON: Rect = Rect(133, 402, 96, 36);
pub const RIGHT_BUTTON: Rect = Rect(237, 402, 96, 36);
pub const NEXT_BUTTON: Rect = Rect(163, 402, 140, 36);

const WOOD: u16 = 0xc4cc;
const LINE: u16 = 0x7a87;
/// 一番奥の段。どちらの陣地かを色で示す。
const MILNA_ROW: u16 = 0x9d75;
const CHILD_ROW: u16 = 0xdd6f;
pub const BUTTON_INK: u16 = 0x1964;
const BUTTON: u16 = 0x3288;

/// マスに付ける印。
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Mark {
    None,
    /// 最後に動いたところ。
    Last,
    Selected,
    /// 進めるマス。相手の駒がいれば、つかまえられる。
    Target,
    /// ねらわれているねこ。
    Danger,
}

pub struct Art {
    background: Vec<u8>,
    pieces: Vec<u8>,
    held: Vec<u8>,
}

pub fn unpack(source: &[u8], length: usize) -> Vec<u8> {
    let bytes =
        decompress_to_vec_zlib_with_limit(source, length).expect("Decoding the game art failed");
    assert_eq!(bytes.len(), length);
    bytes
}

impl Default for Art {
    fn default() -> Self {
        Self {
            background: decode_background(BACKGROUND).expect("Decoding the game screen failed"),
            pieces: unpack(PIECES, 10 * PIECE * PIECE * TEXEL),
            held: unpack(HELD, 6 * HELD_PIECE * HELD_PIECE * TEXEL),
        }
    }
}

impl Art {
    pub fn frame(&self) -> Vec<u8> {
        self.background.clone()
    }

    pub fn piece(&self, frame: &mut [u8], x: usize, y: usize, piece: Piece) {
        let index = piece.side as usize * Kind::ALL.len() + piece.kind as usize;
        sprite(frame, x, y, PIECE, &self.pieces, index);
    }

    /// 盤のマス。`mark` は駒のまわりの余白と、空いたマスの印で示す。
    pub fn square(&self, frame: &mut [u8], square: usize, piece: Option<Piece>, mark: Mark) {
        let Rect(x, y, width, height) = square_rect(square);
        rectangle(frame, x, y, width, height, LINE);
        let plain = match square {
            0..COLUMNS => MILNA_ROW,
            _ if square >= SQUARES - COLUMNS => CHILD_ROW,
            _ => WOOD,
        };
        let fill = match mark {
            Mark::Selected => 0xffe8,
            Mark::Danger => 0xe986,
            Mark::Target if piece.is_some() => 0x3e6a,
            Mark::Last => 0xfff6,
            Mark::None | Mark::Target => plain,
        };
        rectangle(frame, x + 1, y + 1, width - 2, height - 2, fill);
        if let Some(piece) = piece {
            let inset = (CELL - PIECE) / 2;
            self.piece(frame, x + inset, y + inset, piece);
        } else if mark == Mark::Target {
            let center = Circle {
                x: (x + CELL / 2) as i32,
                y: (y + CELL / 2) as i32,
                radius: 15,
            };
            disc(frame, center, 0xef9d);
            disc(
                frame,
                Circle {
                    radius: 12,
                    ..center
                },
                0x2d89,
            );
        }
    }

    pub fn hand(&self, frame: &mut [u8], side: Side, kind: Kind, count: u8, selected: bool) {
        let Some(slot) = Kind::HELD.iter().position(|&held| held == kind) else {
            return;
        };
        let (x, y) = (HANDS[side as usize], HAND_TOP + slot * HAND_PITCH);
        if count == 0 {
            return;
        }
        if selected {
            let outline = Rect(x - 4, y - 4, HELD_PIECE + 8, HELD_PIECE + 8);
            rounded(frame, outline, 13, 0xffe8, 0, 0..SIZE);
        }
        let index = side as usize * Kind::HELD.len() + slot;
        sprite(frame, x, y, HELD_PIECE, &self.held, index);
        if count > 1 {
            let badge = Circle {
                x: (x + HELD_PIECE - 8) as i32,
                y: (y + HELD_PIECE - 8) as i32,
                radius: 13,
            };
            disc(frame, badge, 0xc9e6);
            let label = count.to_string();
            let left = badge.x as usize - text::width(&label) / 2;
            text::at(frame, left, badge.y as usize + 8, &label, 0xffff);
        }
    }
}

pub fn square_rect(square: usize) -> Rect {
    Rect(
        BOARD.0 + square % COLUMNS * CELL,
        BOARD.1 + square / COLUMNS * CELL,
        CELL,
        CELL,
    )
}

pub fn square_at(point: Point) -> Option<usize> {
    (0..SQUARES).find(|&square| square_rect(square).contains(point))
}

/// 子どもの持ち駒。画面の端まで反応させる。
pub fn hand_rect(slot: usize) -> Rect {
    Rect(362, HAND_TOP - 4 + slot * HAND_PITCH, 104, HAND_PITCH)
}

fn sprite(frame: &mut [u8], x: usize, y: usize, size: usize, sheet: &[u8], index: usize) {
    let length = size * size * TEXEL;
    let texels = sheet[index * length..][..length].as_chunks::<TEXEL>().0;
    for (at, &[low, high, alpha]) in texels.iter().enumerate() {
        if alpha == 0 {
            continue;
        }
        let offset = ((y + at / size) * SIZE + x + at % size) * 2;
        let pixel = &mut frame[offset..offset + 2];
        let color = u16::from_le_bytes([low, high]);
        let below = u16::from_le_bytes([pixel[0], pixel[1]]);
        pixel.copy_from_slice(&blend(color, below, u32::from(alpha)).to_le_bytes());
    }
}

pub fn blend(color: u16, below: u16, alpha: u32) -> u16 {
    if alpha == 255 {
        return color;
    }
    let mix = |shift: u32, mask: u32| {
        let channel = |value: u16| u32::from(value) >> shift & mask;
        ((channel(color) * alpha + channel(below) * (255 - alpha)) / 255) << shift
    };
    (mix(11, 31) | mix(5, 63) | mix(0, 31)) as u16
}

pub fn button(frame: &mut [u8], rect: Rect, label: &str, main: bool) {
    let (fill, ink) = if main {
        (GOLD, BUTTON_INK)
    } else {
        (BUTTON, INK)
    };
    rounded(frame, rect, rect.3 / 2, fill, 0, 0..SIZE);
    let left = rect.0 + rect.2.saturating_sub(text::width(label)) / 2;
    text::at(frame, left, rect.1 + rect.3 / 2 + 8, label, ink);
}

/// 戻るの矢印。当たり判定は `talk::art::back_tapped` を使う。
pub fn back(frame: &mut [u8]) {
    for step in 0..=10 {
        for y in [233 - step, 233 + step] {
            disc(
                frame,
                Circle {
                    x: 22 + step,
                    y,
                    radius: 1,
                },
                GOLD,
            );
        }
    }
}

/// 遊び方の、今のページを示す点。
pub fn pages(frame: &mut [u8], page: usize, count: usize) {
    for at in 0..count {
        let dot = Circle {
            x: 233 + (at as i32 * 2 - count as i32 + 1) * 8,
            y: 390,
            radius: if at == page { 4 } else { 2 },
        };
        disc(frame, dot, if at == page { GOLD } else { MUTED });
    }
}
