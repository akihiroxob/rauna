use crate::ui::Point;

#[derive(Clone, Copy, Default)]
pub enum Mode {
    #[default]
    Lower,
    Upper,
    Digits,
    Symbols,
}

impl Mode {
    pub fn from_tab(tab: i32) -> Self {
        [Self::Lower, Self::Upper, Self::Digits, Self::Symbols][tab as usize]
    }

    pub fn tab(self) -> usize {
        self as usize
    }

    pub fn keys(self) -> [&'static str; 9] {
        match self {
            Self::Lower => [
                "abc", "def", "ghi", "jkl", "mno", "pqrs", "tuv", "wxyz", " ",
            ],
            Self::Upper => [
                "ABC", "DEF", "GHI", "JKL", "MNO", "PQRS", "TUV", "WXYZ", " ",
            ],
            Self::Digits => ["1", "2", "3", "4", "5", "6", "7", "8", "90"],
            Self::Symbols => [
                "!\"#$", "%&'(", ")*+,", "-./:", ";<=>", "?@[\\", "]^_`", "{|}~", " ",
            ],
        }
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub enum PressedKey {
    Character(usize),
    Delete,
}

pub(crate) fn pressed_key(mode: Mode, point: Point) -> Option<PressedKey> {
    if (374..454).contains(&point.x) && (190..276).contains(&point.y) {
        Some(PressedKey::Delete)
    } else {
        key_at(mode, point).map(PressedKey::Character)
    }
}

fn key_at(mode: Mode, point: Point) -> Option<usize> {
    // The round screen leaves room beside the connect button to catch a
    // numeric flick started just outside the bottom-right key.
    if matches!(mode, Mode::Digits)
        && (345..395).contains(&point.x)
        && (350..384).contains(&point.y)
    {
        return Some(8);
    }
    if !(86..386).contains(&point.x) || !(199..372).contains(&point.y) {
        return None;
    }
    let x = point.x.clamp(92, 373) - 92;
    let y = point.y.clamp(200, 361) - 200;
    Some((y / 54 * 3 + x / 94) as usize)
}

pub fn character(mode: Mode, start: Point, end: Point) -> Option<char> {
    let index = key_at(mode, start)?;
    let dx = i64::from(end.x) - i64::from(start.x);
    let dy = i64::from(end.y) - i64::from(start.y);
    let direction = if dx.abs().max(dy.abs()) < 14 {
        0
    } else if dx.abs() >= dy.abs() {
        if dx < 0 { 1 } else { 3 }
    } else if dy < 0 {
        2
    } else {
        4
    };
    mode.keys()[index].chars().nth(direction)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_accepts_left_flicks_started_at_the_measured_edge() {
        for (x, y) in [(375, 360), (361, 371), (388, 379), (380, 378)] {
            let start = Point { x, y };
            assert!(start.inside_display());
            assert_eq!(
                character(Mode::Digits, start, Point { x: x - 40, y }),
                Some('0'),
            );
        }
        let button = Point { x: 272, y: 417 };
        assert_eq!(character(Mode::Digits, button, button), None);
    }

    #[test]
    fn every_printable_ascii_character_is_reachable() {
        let mut found = Vec::new();
        for tab in 0..4 {
            for index in 0..9 {
                let start = Point {
                    x: 135 + index % 3 * 94,
                    y: 226 + index / 3 * 54,
                };
                for (x, y) in [(0, 0), (-20, 0), (0, -20), (20, 0), (0, 20)] {
                    if let Some(c) = character(
                        Mode::from_tab(tab),
                        start,
                        Point {
                            x: start.x + x,
                            y: start.y + y,
                        },
                    ) {
                        found.push(c as u8);
                    }
                }
            }
        }
        assert!((32..=126).all(|byte| found.contains(&byte)));
    }
}
