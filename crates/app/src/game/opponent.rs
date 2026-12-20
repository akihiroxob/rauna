//! ミルナの考え方。本体だけで計算し、通信は使わない。

use super::rules::{Ending, Kind, Move, Position, SQUARES, Side};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Strength {
    /// 先を読まず、ときどきうっかりする。
    #[default]
    Gentle,
    Normal,
    Strong,
}

impl Strength {
    pub const ALL: [Self; 3] = [Self::Gentle, Self::Normal, Self::Strong];
}

const WIN: i32 = 10_000;
/// 画面を長く止めないための、読む局面の上限。
const STRONG_NODES: u32 = 12_000;
const STRONG_DEPTH: i32 = 8;

/// 手を選ぶための乱数。同じ種からは同じ手を選ぶ。
pub struct Dice(u32);

impl Dice {
    pub fn new(seed: u32) -> Self {
        Self(seed | 1)
    }

    fn below(&mut self, limit: u32) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        (self.0 >> 8) % limit
    }
}

struct Search {
    nodes: u32,
    limit: u32,
}

impl Search {
    /// 今の番の人から見た良さ。上限に達したら `None`。
    fn score(&mut self, position: &Position, depth: i32, mut best: i32, limit: i32) -> Option<i32> {
        self.nodes += 1;
        if self.nodes > self.limit {
            return None;
        }
        if depth <= 0 {
            return Some(if position.cat_in_danger(position.turn().other()) {
                WIN
            } else {
                value(position)
            });
        }
        let (moves, count) = ordered(position);
        for &next in moves[..count].iter().flatten() {
            let mut after = *position;
            let score = match after.play(next) {
                // 早く勝つ手と、遅く負ける手を選ぶ。
                Some(_) => WIN + depth,
                None => -self.score(&after, depth - 1, -limit, -best)?,
            };
            best = best.max(score);
            if best >= limit {
                break;
            }
        }
        Some(best)
    }
}

const MAX_MOVES: usize = 96;

/// 駒を取る手から先に調べると、残りを早く打ち切れる。
fn ordered(position: &Position) -> ([Option<Move>; MAX_MOVES], usize) {
    let mut moves = [None; MAX_MOVES];
    let mut count = 0;
    let mut captures = 0;
    position.for_each_move(|next| {
        debug_assert!(count < MAX_MOVES);
        if count == MAX_MOVES {
            return;
        }
        moves[count] = Some(next);
        if position.captures(next).is_some() {
            moves.swap(captures, count);
            captures += 1;
        }
        count += 1;
    });
    (moves, count)
}

fn value(position: &Position) -> i32 {
    let worth = |kind| match kind {
        Kind::Cat => 0,
        Kind::Rabbit => 300,
        Kind::Bear => 330,
        Kind::Acorn => 100,
        Kind::Squirrel => 420,
    };
    let mut total = 0;
    for piece in (0..SQUARES).filter_map(|square| position.piece(square)) {
        let worth = worth(piece.kind);
        total += if piece.side == Side::Child {
            worth
        } else {
            -worth
        };
    }
    for kind in Kind::HELD {
        let held = i32::from(position.held(Side::Child, kind))
            - i32::from(position.held(Side::Milna, kind));
        total += held * worth(kind) * 11 / 10;
    }
    if position.turn() == Side::Child {
        total
    } else {
        -total
    }
}

/// 今の番の人の手を選ぶ。動かせる駒がなければ `None`。
pub fn choose(position: &Position, strength: Strength, dice: &mut Dice) -> Option<Move> {
    let moves = position.moves();
    let first = *moves.first()?;
    let wins = |next: &Move| {
        let mut after = *position;
        matches!(
            after.play(*next),
            Some(Ending::Caught(_) | Ending::Reached(_))
        )
    };
    let winning = moves.iter().copied().find(wins);
    if strength == Strength::Gentle {
        if let Some(next) = winning.filter(|_| dice.below(2) == 0) {
            return Some(next);
        }
        // 勝てる手に気づかなかったときは、その手以外から選ぶ。
        let open: Vec<_> = moves.iter().copied().filter(|next| !wins(next)).collect();
        if open.is_empty() || dice.below(3) == 0 {
            let from = if open.is_empty() { &moves } else { &open };
            return Some(from[dice.below(from.len() as u32) as usize]);
        }
        return best_by(&open, |next| {
            let mut after = *position;
            after.play(next);
            Some(-value(&after) + dice.below(80) as i32)
        });
    }
    if winning.is_some() {
        return winning;
    }
    if strength == Strength::Normal {
        return best_by(&moves, |next| {
            let mut after = *position;
            after.play(next);
            let mut search = Search {
                nodes: 0,
                limit: u32::MAX,
            };
            let score = -search.score(&after, 1, -WIN * 2, WIN * 2)?;
            Some(score + dice.below(60) as i32)
        });
    }
    let mut search = Search {
        nodes: 0,
        limit: STRONG_NODES,
    };
    let mut order: Vec<_> = moves
        .iter()
        .map(|&next| (dice.below(10) as i32, next))
        .collect();
    let mut best = first;
    for depth in 1..=STRONG_DEPTH {
        // 前の深さで良かった手から調べる。
        order.sort_by_key(|&(score, _)| -score);
        let mut alpha = -WIN * 2;
        let mut scored = Vec::with_capacity(order.len());
        for &(_, next) in &order {
            let mut after = *position;
            after.play(next);
            let Some(score) = search.score(&after, depth - 1, -WIN * 2, -alpha) else {
                // 途中まで読んだ深さは、前の深さの一番と比べ終えた分だけ使う。
                return Some(
                    scored
                        .iter()
                        .max_by_key(|&&(score, _)| score)
                        .map_or(best, |&(_, next)| next),
                );
            };
            let score = -score;
            // 打ち切った手の点は上限なので、同じ点なら先に調べた手を残す。
            scored.push((if score > alpha { score } else { alpha - 1 }, next));
            alpha = alpha.max(score);
        }
        order = scored;
        best = order.iter().max_by_key(|&&(score, _)| score)?.1;
        if alpha.abs() >= WIN {
            break;
        }
    }
    Some(best)
}

fn best_by(moves: &[Move], mut score: impl FnMut(Move) -> Option<i32>) -> Option<Move> {
    let mut best = None;
    for &next in moves {
        let score = score(next)?;
        if best.is_none_or(|(top, _)| score > top) {
            best = Some((score, next));
        }
    }
    best.map(|(_, next)| next)
}

#[cfg(test)]
mod tests {
    use super::super::rules::Source;
    use super::*;

    /// 先手が勝った数、後手が勝った数、引き分けの数。
    fn matches(first: Strength, second: Strength, games: u32) -> [u32; 3] {
        let mut results = [0; 3];
        for seed in 0..games {
            let mut dice = Dice::new(seed * 7919 + 13);
            let mut position = Position::default();
            let mut winner = 2;
            for ply in 0..120 {
                let strength = if ply % 2 == 0 { first } else { second };
                let Some(next) = choose(&position, strength, &mut dice) else {
                    winner = 1 - ply % 2;
                    break;
                };
                assert!(position.moves().contains(&next));
                if let Some(side) = position.play(next).and_then(Ending::winner) {
                    winner = side as usize;
                    break;
                }
            }
            results[winner] += 1;
        }
        results
    }

    #[test]
    fn stronger_settings_win_more_often() {
        let [normal, gentle, _] = matches(Strength::Normal, Strength::Gentle, 60);
        assert!(normal > gentle * 3, "normal {normal}, gentle {gentle}");
        let [gentle, normal, _] = matches(Strength::Gentle, Strength::Normal, 60);
        assert!(normal > gentle * 3, "normal {normal}, gentle {gentle}");
        let [strong, normal, _] = matches(Strength::Strong, Strength::Normal, 20);
        assert!(strong > normal * 2, "strong {strong}, normal {normal}");
        let [normal, strong, _] = matches(Strength::Normal, Strength::Strong, 20);
        assert!(strong > normal * 2, "strong {strong}, normal {normal}");
    }

    #[test]
    fn only_the_gentle_setting_overlooks_a_win() {
        // くまを進めれば、相手のねこをつかまえられる。
        let mut position = Position::default();
        let step = |from, to| Move {
            from: Source::Square(from),
            to,
        };
        position.play(step(7, 4));
        assert!(position.cat_in_danger(Side::Milna));
        let takes = |strength, seed| {
            let mut after = position;
            let next = choose(&position, strength, &mut Dice::new(seed)).unwrap();
            after.play(next);
            !after.cat_in_danger(Side::Milna)
        };
        for seed in 0..20 {
            assert!(takes(Strength::Normal, seed));
            assert!(takes(Strength::Strong, seed));
        }
        let overlooked = (0..100)
            .filter(|&seed| !takes(Strength::Gentle, seed))
            .count();
        assert!((1..60).contains(&overlooked), "{overlooked}");
    }
}
