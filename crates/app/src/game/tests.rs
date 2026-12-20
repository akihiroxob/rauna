use super::*;
use crate::ui::Point;

fn center(Rect(x, y, w, h): Rect) -> Point {
    Point {
        x: (x + w / 2) as i32,
        y: (y + h / 2) as i32,
    }
}

fn tap(rect: Rect) -> Option<Release> {
    let point = center(rect);
    Some(Release {
        start: point,
        end: point,
        tap: true,
        near_tap: true,
    })
}

fn drag(from: Rect, to: Rect) -> Option<Release> {
    Some(Release {
        start: center(from),
        end: center(to),
        tap: false,
        near_tap: false,
    })
}

fn square(index: usize) -> Rect {
    art::square_rect(index)
}

fn taught() -> Vec<u8> {
    Record {
        taught: true,
        ..Record::default()
    }
    .encode()
    .to_vec()
}

/// メニューから「ふつう」で始めた画面。
fn playing(now: Instant) -> View {
    let mut view = View::open(&taught(), 7);
    let entry = view
        .entries()
        .into_iter()
        .find(|(entry, _)| *entry == Entry::Start(Strength::Normal))
        .unwrap();
    assert!(!view.update(tap(entry.1), now));
    assert_eq!(view.scene, Scene::Board);
    view
}

#[test]
fn the_first_visit_explains_the_rules_before_the_menu() {
    let now = Instant::now();
    let mut view = View::open(&[], 1);
    for page in 0..HELP_PAGES {
        assert_eq!(view.scene, Scene::Help(page));
        assert!(view.draw().is_some());
        assert!(view.draw().is_none());
        assert!(!view.update(tap(NEXT_BUTTON), now));
    }
    assert_eq!(view.scene, Scene::Menu);
    let saved = view.take_save().unwrap();
    assert!(view.take_save().is_none());
    assert_eq!(View::open(&saved, 1).scene, Scene::Menu);
}

#[test]
fn pieces_move_by_two_taps_or_by_dragging_and_milna_answers() {
    let now = Instant::now();
    for moves in [
        vec![tap(square(11)), tap(square(8))],
        vec![drag(square(11), square(8))],
    ] {
        let mut view = playing(now);
        for release in moves {
            view.update(release, now);
        }
        let position = *view.game.as_ref().unwrap().position();
        assert_eq!(position.piece(8).unwrap().kind, Kind::Bear);
        assert_eq!(position.turn(), Side::Milna);
        // 考えている間は、駒を動かせない。
        view.update(drag(square(7), square(4)), now);
        assert_eq!(*view.game.as_ref().unwrap().position(), position);
        view.update(None, now + THINKING);
        let position = *view.game.as_ref().unwrap().position();
        assert_eq!(position.turn(), Side::Child);
        assert_eq!(view.record.game, Some((Strength::Normal, position)));
    }
}

#[test]
fn illegal_moves_and_taps_on_milnas_pieces_do_nothing() {
    let now = Instant::now();
    let mut view = playing(now);
    let start = Position::default();
    for release in [
        tap(square(4)),
        drag(square(4), square(7)),
        drag(square(11), square(7)),
        drag(square(11), square(0)),
        tap(art::hand_rect(0)),
    ] {
        view.update(release, now);
        assert_eq!(view.selected, None);
        assert_eq!(*view.game.as_ref().unwrap().position(), start);
    }
    // 別の駒を選び直せる。同じ駒をもう一度押すと、選ぶのをやめる。
    view.update(tap(square(11)), now);
    view.update(tap(square(10)), now);
    assert_eq!(view.selected, Some(Source::Square(10)));
    view.update(tap(square(10)), now);
    assert_eq!(view.selected, None);
}

#[test]
fn a_caught_piece_can_be_dropped_and_undone() {
    let now = Instant::now();
    let mut view = playing(now);
    view.update(drag(square(7), square(4)), now);
    assert_eq!(view.words, "あっ、取られた！");
    view.update(None, now + THINKING);
    let before = *view.game.as_ref().unwrap().position();
    assert_eq!(before.held(Side::Child, Kind::Acorn), 1);
    let empty = (0..SQUARES).find(|&at| before.piece(at).is_none()).unwrap();
    view.update(tap(art::hand_rect(2)), now);
    assert_eq!(view.selected, Some(Source::Hand(Kind::Acorn)));
    view.update(tap(square(empty)), now);
    let after = *view.game.as_ref().unwrap().position();
    assert_eq!(after.piece(empty).unwrap().kind, Kind::Acorn);
    view.update(tap(RIGHT_BUTTON), now);
    assert_eq!(*view.game.as_ref().unwrap().position(), before);
    // 戻したあとで、前の手への返事は指さない。
    view.update(None, now + THINKING * 3);
    assert_eq!(*view.game.as_ref().unwrap().position(), before);
}

#[test]
fn leaving_midway_continues_from_the_childs_turn_even_after_sleep() {
    let now = Instant::now();
    let mut view = playing(now);
    view.update(drag(square(11), square(8)), now);
    view.update(None, now + THINKING);
    let position = *view.game.as_ref().unwrap().position();
    // ミルナが考えている間にやめる。
    let next = position.moves()[0];
    assert!(view.game.as_mut().unwrap().play(next));
    view.reply_at = Some(now + THINKING * 9);
    view.update(tap(LEFT_BUTTON), now);
    assert_eq!(view.scene, Scene::Menu);
    assert_eq!(*view.game.as_ref().unwrap().position(), position);

    let saved = view.take_save().unwrap();
    let mut woken = View::open(&saved, 3);
    let (entry, rect) = woken.entries()[0];
    assert_eq!(entry, Entry::Continue);
    woken.update(tap(rect), now);
    assert_eq!(*woken.game.as_ref().unwrap().position(), position);
    let back = Rect(8, 193, 58, 80);
    woken.update(tap(LEFT_BUTTON), now);
    assert!(woken.update(tap(back), now));
}

#[test]
fn a_finished_game_is_not_resumed_and_can_start_again() {
    let now = Instant::now();
    let mut view = playing(now);
    // ミルナのねこの前に、くまを持ち込んだ形を作る。
    let mut bytes = Position::default().encode();
    bytes[4] = 1 + Kind::Bear as u8;
    bytes[11] = 0;
    bytes[14] = 1;
    let position = Position::decode(&bytes).unwrap();
    view.record.game = Some((Strength::Normal, position));
    view.game = view.record.saved_match();
    view.update(drag(square(4), square(1)), now);
    assert_eq!(view.words, "負けたー！強いね！");
    assert_eq!(view.record.game, None);
    // 盤を少し見せてから演出を始め、しばらくすると止まる。
    view.draw();
    view.update(None, now + Duration::from_millis(100));
    assert!(view.draw().is_none());
    view.update(None, now + Duration::from_secs(2));
    let first = view.draw().unwrap();
    view.update(None, now + Duration::from_secs(3));
    assert!(view.draw().is_some_and(|next| next != first));
    view.update(None, now + Duration::from_secs(60));
    assert!(view.draw().is_some());
    view.update(None, now + Duration::from_secs(90));
    assert!(view.draw().is_none());
    // 終わったあとは、こまを動かせない。
    let finished = *view.game.as_ref().unwrap().position();
    view.update(drag(square(10), square(6)), now);
    assert_eq!(*view.game.as_ref().unwrap().position(), finished);
    view.update(tap(RIGHT_BUTTON), now);
    let game = view.game.as_ref().unwrap();
    assert_eq!(*game.position(), Position::default());
    assert_eq!(game.strength(), Strength::Normal);
}
