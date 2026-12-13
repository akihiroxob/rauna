use rauna_app::inbox::compose::{Compose, DELETE, EDIT, KEYS, NEWLINE, REVIEW, SEND, key_rect};

use super::{CARD, INK, MUTED, Rect, SENT, SENT_INK, TextFlow, draw_text, rounded, text};

pub(super) fn draw(compose: &Compose, pixels: &mut [u32], recipient: &str) {
    text(
        pixels,
        Rect(123, 50, 220, 35),
        recipient,
        24.0,
        0xeddfb9,
        true,
    );
    if compose.is_review() {
        text(
            pixels,
            Rect(85, 107, 296, 26),
            "デモ送信の確認",
            17.0,
            MUTED,
            true,
        );
        rounded(pixels, Rect(75, 145, 316, 202), 13, CARD, 0, 0..466);
        draw_text(
            pixels,
            Rect(92, 159, 282, 177),
            compose.body(),
            17.0,
            INK,
            TextFlow::Thread { offset: 0 },
        );
        button(pixels, EDIT, "修正する", false);
        button(pixels, SEND, "送信する", true);
        return;
    }
    rounded(pixels, Rect(76, 107, 314, 60), 13, CARD, 0, 0..466);
    let tail: String = compose
        .body()
        .chars()
        .rev()
        .take(28)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    if tail.is_empty() {
        text(
            pixels,
            Rect(91, 125, 284, 29),
            "メッセージを入力",
            17.0,
            MUTED,
            true,
        );
    } else {
        draw_text(
            pixels,
            Rect(91, 116, 284, 47),
            &tail,
            18.0,
            INK,
            TextFlow::Thread { offset: 0 },
        );
    }
    for (index, key) in KEYS.iter().enumerate() {
        let label = if index == 9 {
            "小゛゜".into()
        } else {
            key[0].to_string()
        };
        button(pixels, key_rect(index), &label, false);
        let Rect(x, y, _, _) = key_rect(index);
        for (&character, (dx, dy)) in key[1..].iter().zip([(13, 14), (38, 0), (70, 14), (38, 30)]) {
            if character != '\0' && character != ' ' {
                text(
                    pixels,
                    Rect(x + dx, y + dy, 20, 14),
                    &character.to_string(),
                    10.0,
                    MUTED,
                    true,
                );
            }
        }
    }
    button(pixels, DELETE, "削除", false);
    button(pixels, NEWLINE, "改行", false);
    button(pixels, REVIEW, "内容を確認", compose.can_review());
}

fn button(pixels: &mut [u32], rect @ Rect(x, y, w, h): Rect, label: &str, active: bool) {
    let (fill, ink) = if active {
        (SENT, SENT_INK)
    } else {
        (CARD, INK)
    };
    rounded(pixels, rect, 10, fill, 0, 0..466);
    let size = if w < 50 { 15.0 } else { 19.0 };
    text(
        pixels,
        Rect(x, y + (h - 26) / 2, w, 27),
        label,
        size,
        ink,
        true,
    );
}
