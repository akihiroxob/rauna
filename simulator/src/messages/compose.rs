use rauna_app::inbox::compose::{
    CONVERT, Compose, DELETE, EDIT, KEYS, REVIEW, SEND, candidate_rect, key_rect, tail,
};

use super::{CARD, INK, MUTED, Rect, SENT, SENT_INK, TextFlow, draw_text, rounded, text};

pub(super) fn draw(
    compose: &Compose,
    pixels: &mut [u32],
    recipient: &str,
    demo: bool,
    online: bool,
) {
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
            compose.review_title(demo, online),
            17.0,
            MUTED,
            true,
        );
        rounded(pixels, Rect(75, 135, 316, 197), 13, CARD, 0, 0..466);
        draw_text(
            pixels,
            Rect(92, 143, 282, 177),
            compose.body(),
            17.0,
            INK,
            TextFlow::Thread { offset: 0 },
        );
        if !compose.is_sending() {
            button(pixels, EDIT, "修正する", false);
            button(pixels, SEND, "送信する", online);
        }
        return;
    }
    if !compose.candidates().is_empty() {
        text(
            pixels,
            Rect(85, 107, 296, 26),
            "変換候補",
            17.0,
            MUTED,
            true,
        );
        for (index, value) in compose.candidates().iter().enumerate() {
            let label = if value == compose.reading() {
                "そのまま確定"
            } else {
                value
            };
            button(pixels, candidate_rect(index), label, index == 0);
        }
        return;
    }
    rounded(pixels, Rect(76, 106, 314, 54), 13, CARD, 0, 0..466);
    if compose.body().is_empty() && compose.reading().is_empty() {
        text(
            pixels,
            Rect(91, 125, 284, 29),
            "メッセージを入力",
            17.0,
            MUTED,
            true,
        );
    } else {
        text(
            pixels,
            Rect(91, 109, 284, 24),
            tail(compose.body(), 14),
            18.0,
            INK,
            false,
        );
        text(
            pixels,
            Rect(91, 134, 284, 24),
            tail(compose.reading(), 14),
            18.0,
            SENT,
            false,
        );
    }
    for (index, key) in KEYS.iter().enumerate() {
        let label = if index == 9 {
            "小゛゜".into()
        } else {
            key[0].to_string()
        };
        button(pixels, key_rect(index), &label, false);
    }
    button(pixels, DELETE, "削除", false);
    button(
        pixels,
        CONVERT,
        compose.convert_label(),
        compose.can_convert(),
    );
    let (label, active) = compose.next_button();
    button(pixels, REVIEW, label, active);
    for (rect @ Rect(x, y, w, h), label, selected) in compose.flick_tiles() {
        let (fill, ink) = if selected {
            (SENT, SENT_INK)
        } else {
            (0x4b695c, INK)
        };
        rounded(pixels, rect, 9, SENT_INK, 0, 0..466);
        rounded(pixels, Rect(x + 1, y + 1, w - 2, h - 2), 8, fill, 0, 0..466);
        text(
            pixels,
            Rect(x, y, w, h),
            &label.to_string(),
            24.0,
            ink,
            true,
        );
    }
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
