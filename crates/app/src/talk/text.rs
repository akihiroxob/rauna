//! ミルナとの会話に使う21 pxの文字と、日本語の折り返し。

use crate::{inbox::bitmap::rectangle, ui::DISPLAY_SIZE};

const FONT: &[u8] = include_bytes!("../../../../assets/ui/fonts/talk-jp.bin");
const SIZE: usize = DISPLAY_SIZE as usize;
/// 全角1文字の送り幅。字形は1 px 広いセルに入っている。
pub const EM: usize = 21;
const CELL: usize = 22;
const BASELINE: usize = 19;
const ASCII_WIDTH: usize = 13;
const GLYPH_BYTES: usize = (CELL * CELL).div_ceil(8);

const NOT_AT_START: &str =
    "、。，．・：；？！ー…）」』】〕々〜～ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ,.:;?!)]}";
const NOT_AT_END: &str = "（「『【〔([{";

fn advance(character: char) -> usize {
    match character {
        'M' | 'W' | 'm' | 'w' | '@' | '%' => 20,
        'i' | 'j' | 'l' | 'I' | '!' | '.' | ',' | ':' | ';' | '-' | '\'' | '|' => 8,
        _ if character.is_ascii() => ASCII_WIDTH,
        _ => EM,
    }
}

pub fn width(text: &str) -> usize {
    text.chars().map(advance).sum()
}

/// 行頭と行末に置けない文字を避けて折り返す。入力した文字は省略しない。
pub fn wrap(text: &str, limit: usize) -> Vec<String> {
    let mut lines = Vec::new();
    for paragraph in text.lines() {
        // 異体字セレクターと結合子は字形を持たないので除く。
        let mut rest: Vec<char> = paragraph
            .trim()
            .chars()
            .filter(|c| {
                !c.is_control() && !matches!(c, '\u{200b}'..='\u{200d}' | '\u{fe00}'..='\u{fe0f}')
            })
            .collect();
        while !rest.is_empty() {
            let mut used = 0;
            let fits = rest
                .iter()
                .take_while(|&&c| {
                    used += advance(c);
                    used <= limit
                })
                .count()
                .max(1);
            let mut end = fits;
            while end < rest.len()
                && end > 1
                && (NOT_AT_START.contains(rest[end]) || NOT_AT_END.contains(rest[end - 1]))
            {
                end -= 1;
            }
            // 禁則文字だけが続く場合は、入る分で切る。
            if end == 1 {
                end = fits;
            }
            // 行の後半に句読点があれば、そこで改行して言葉の途中を避ける。
            if end < rest.len()
                && let Some(stop) = rest[..end].iter().rposition(|&c| "、。！？".contains(c))
                && stop + 1 > end / 2
            {
                end = stop + 1;
            }
            let next = rest.split_off(end);
            lines.push(rest.into_iter().collect());
            rest = next;
        }
    }
    lines
}

/// `y` はベースライン。
pub fn centered(frame: &mut [u8], y: usize, text: &str, color: u16) {
    let x = SIZE.saturating_sub(width(text)) / 2;
    draw(frame, x, y - BASELINE, text, color);
}

/// 左端を決めて描く。`y` はベースライン。
pub fn at(frame: &mut [u8], x: usize, y: usize, text: &str, color: u16) {
    draw(frame, x, y - BASELINE, text, color);
}

fn draw(frame: &mut [u8], mut x: usize, y: usize, text: &str, color: u16) {
    let count = usize::from(u16::from_le_bytes([FONT[0], FONT[1]]));
    let (codes, masks) = FONT[2..].split_at(count * 2);
    let codes = codes.as_chunks::<2>().0;
    let find = |c: char| {
        codes
            .binary_search_by_key(&(c as u32), |&pair| u32::from(u16::from_le_bytes(pair)))
            .ok()
    };
    for character in text.chars() {
        let step = advance(character);
        // 字形はセルの中央にある。ASCII は左右の余白を詰めて並べる。
        let inset = (CELL - step) / 2;
        if x + step > SIZE {
            break;
        }
        let index = find(character)
            .or_else(|| find('□'))
            .expect("Missing fallback glyph");
        let mask = &masks[index * GLYPH_BYTES..][..GLYPH_BYTES];
        for row in 0..CELL {
            for column in inset..inset + step {
                let bit = row * CELL + column;
                if mask[bit / 8] & (0x80 >> (bit % 8)) != 0 {
                    rectangle(frame, x + column - inset, y + row, 1, 1, color);
                }
            }
        }
        x += step;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrapping_keeps_every_character_and_avoids_forbidden_line_starts() {
        let text =
            "朝はリンゴを食べたよ！すごく甘かったの。「また食べたいな」って思っちゃった、えへへ。";
        for columns in 4..13 {
            let lines = wrap(text, EM * columns);
            assert_eq!(lines.concat(), text);
            for line in &lines {
                assert!(width(line) <= EM * columns);
                assert!(
                    !NOT_AT_START.contains(line.chars().next().unwrap()),
                    "{line}"
                );
                assert!(!NOT_AT_END.contains(line.chars().last().unwrap()), "{line}");
            }
        }
    }

    #[test]
    fn wrapping_handles_newlines_emoji_and_punctuation_runs() {
        assert_eq!(wrap("朝\n\n夜\r\n", EM * 5), ["朝", "夜"]);
        assert_eq!(wrap("！！！！！！", EM * 2), ["！！", "！！", "！！"]);
        assert_eq!(wrap("❤\u{fe0f}", EM * 2), ["❤"]);
        assert!(wrap("", EM).is_empty());
        // 収録していない文字は代わりの記号で描く。
        let mut frame = vec![0; SIZE * SIZE * 2];
        draw(&mut frame, 200, 200, "😀", 0xffff);
        assert!(frame.iter().any(|&byte| byte != 0));
    }
}
