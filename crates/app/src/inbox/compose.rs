use crate::ui::{Point, Release};

#[derive(Clone, Copy)]
pub struct Rect(pub usize, pub usize, pub usize, pub usize);

impl Rect {
    pub fn contains(self, Point { x, y }: Point) -> bool {
        let Rect(left, top, width, height) = self;
        (left..left + width).contains(&(x as usize)) && (top..top + height).contains(&(y as usize))
    }

    pub fn button_tap(self, release: Release) -> bool {
        let Rect(x, y, w, h) = self;
        let inside = |Point { x: px, y: py }: Point| {
            (x.saturating_sub(6)..x + w + 6).contains(&(px as usize))
                && (y.saturating_sub(6)..y + h + 6).contains(&(py as usize))
        };
        release.near_tap && inside(release.start) && inside(release.end)
    }
}

const LIMIT: usize = 60;
pub const KEYS: [[char; 5]; 12] = [
    ['あ', 'い', 'う', 'え', 'お'],
    ['か', 'き', 'く', 'け', 'こ'],
    ['さ', 'し', 'す', 'せ', 'そ'],
    ['た', 'ち', 'つ', 'て', 'と'],
    ['な', 'に', 'ぬ', 'ね', 'の'],
    ['は', 'ひ', 'ふ', 'へ', 'ほ'],
    ['ま', 'み', 'む', 'め', 'も'],
    ['や', '\0', 'ゆ', '\0', 'よ'],
    ['ら', 'り', 'る', 'れ', 'ろ'],
    ['\0'; 5],
    ['わ', 'を', 'ん', 'ー', ' '],
    ['、', '。', '？', '！', '…'],
];
pub const REVIEW: Rect = Rect(126, 356, 214, 55);
pub const SEND: Rect = Rect(242, 340, 128, 57);
pub const EDIT: Rect = Rect(96, 340, 128, 57);
pub const DELETE: Rect = Rect(396, 205, 47, 42);
pub const NEWLINE: Rect = Rect(392, 261, 48, 42);
pub const BACK: Rect = Rect(8, 193, 58, 80);

#[derive(Default)]
pub struct Compose {
    body: String,
    review: bool,
}

pub enum Edit {
    Unchanged,
    Changed,
    Back,
    Sent(String),
}

impl Compose {
    pub fn input(&mut self, release: Release) -> Edit {
        let Release {
            start, end, tap, ..
        } = release;
        let hit = |rect: Rect| tap && rect.contains(start) && rect.contains(end);
        if hit(BACK) || self.review && EDIT.button_tap(release) {
            if self.review {
                self.review = false;
                return Edit::Changed;
            }
            return Edit::Back;
        }
        if self.review {
            if SEND.button_tap(release) && !self.body.trim().is_empty() {
                return Edit::Sent(std::mem::take(&mut self.body));
            }
            return Edit::Unchanged;
        }
        if REVIEW.button_tap(release) && !self.body.trim().is_empty() {
            self.review = true;
            return Edit::Changed;
        }
        if hit(DELETE) {
            return if self.body.pop().is_some() {
                Edit::Changed
            } else {
                Edit::Unchanged
            };
        }
        if hit(NEWLINE) {
            // Keep the whole confirmation readable without a second scroll region.
            return if self.body.matches('\n').count() < 3 {
                self.push('\n')
            } else {
                Edit::Unchanged
            };
        }
        let Some(index) = (0..KEYS.len()).find(|&index| key_rect(index).contains(start)) else {
            return Edit::Unchanged;
        };
        if index == 9 && tap {
            return if cycle(&mut self.body) {
                Edit::Changed
            } else {
                Edit::Unchanged
            };
        }
        let character = KEYS[index][direction(start, end)];
        if character != '\0' {
            self.push(character)
        } else {
            Edit::Unchanged
        }
    }

    fn push(&mut self, character: char) -> Edit {
        if self.body.chars().count() == LIMIT {
            return Edit::Unchanged;
        }
        self.body.push(character);
        Edit::Changed
    }

    pub fn body(&self) -> &str {
        &self.body
    }

    pub fn is_review(&self) -> bool {
        self.review
    }

    pub fn can_review(&self) -> bool {
        !self.body.trim().is_empty()
    }
}

pub fn key_rect(index: usize) -> Rect {
    Rect(83 + index % 3 * 102, 165 + index / 3 * 47, 96, 44)
}

fn direction(start: Point, end: Point) -> usize {
    let dx = i64::from(end.x) - i64::from(start.x);
    let dy = i64::from(end.y) - i64::from(start.y);
    if dx.abs().max(dy.abs()) < 14 {
        0
    } else if dx.abs() >= dy.abs() {
        if dx < 0 { 1 } else { 3 }
    } else if dy < 0 {
        2
    } else {
        4
    }
}

fn cycle(body: &mut String) -> bool {
    let Some(previous) = body.chars().next_back() else {
        return false;
    };
    const VARIANTS: [&str; 31] = [
        "あぁ",
        "いぃ",
        "うぅゔ",
        "えぇ",
        "おぉ",
        "かが",
        "きぎ",
        "くぐ",
        "けげ",
        "こご",
        "さざ",
        "しじ",
        "すず",
        "せぜ",
        "そぞ",
        "ただ",
        "ちぢ",
        "つっづ",
        "てで",
        "とど",
        "はばぱ",
        "ひびぴ",
        "ふぶぷ",
        "へべぺ",
        "ほぼぽ",
        "やゃ",
        "ゆゅ",
        "よょ",
        "わゎ",
        "ゐゑ",
        "ゝゞ",
    ];
    for group in VARIANTS {
        if let Some(index) = group.chars().position(|character| character == previous) {
            body.pop();
            body.push(group.chars().cycle().nth(index + 1).unwrap());
            return true;
        }
    }
    false
}
