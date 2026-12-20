//! 1回の対局と、次に開いたときのために残す記録。

use super::{
    opponent::Strength,
    rules::{ENCODED, Ending, Move, Position, Side},
};

pub struct Match {
    position: Position,
    strength: Strength,
    ending: Option<Ending>,
    last: Option<Move>,
    /// 指す前の形と、その前に指した手。やり直しと、同じ形の数え上げに使う。
    history: Vec<(Position, Option<Move>)>,
}

impl Match {
    pub fn new(strength: Strength) -> Self {
        Self::resume(strength, Position::default())
    }

    fn resume(strength: Strength, position: Position) -> Self {
        Self {
            position,
            strength,
            ending: None,
            last: None,
            history: Vec::new(),
        }
    }

    pub fn position(&self) -> &Position {
        &self.position
    }

    pub fn strength(&self) -> Strength {
        self.strength
    }

    pub fn ending(&self) -> Option<Ending> {
        self.ending
    }

    pub fn last(&self) -> Option<Move> {
        self.last
    }

    /// 指せる手なら指す。指せなければ何も変えず `false` を返す。
    pub fn play(&mut self, next: Move) -> bool {
        if self.ending.is_some() || !self.position.moves().contains(&next) {
            return false;
        }
        self.history.push((self.position, self.last));
        let side = self.position.turn();
        self.ending = self.position.play(next);
        self.last = Some(next);
        if self.ending.is_none() {
            let seen = self
                .history
                .iter()
                .filter(|(before, _)| *before == self.position)
                .count();
            if seen >= 2 {
                self.ending = Some(Ending::Draw);
            } else if self.position.moves().is_empty() {
                // 動かせる駒がなくなったほうの負け。
                self.ending = Some(Ending::Caught(side));
            }
        }
        true
    }

    pub fn can_undo(&self) -> bool {
        self.ending.is_none() && !self.history.is_empty()
    }

    /// 子どもが1つ前に指したところまで戻す。
    pub fn undo(&mut self) {
        if !self.can_undo() {
            return;
        }
        while let Some((position, last)) = self.history.pop() {
            self.position = position;
            self.last = last;
            if position.turn() == Side::Child {
                break;
            }
        }
    }
}

pub const SAVED: usize = 9 + ENCODED;
const VERSION: u8 = 1;

/// 眠っても残す記録。
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Record {
    /// 強さごとに、子どもが勝った回数。
    pub wins: [u16; 3],
    /// 遊び方を見たか。
    pub taught: bool,
    pub game: Option<(Strength, Position)>,
}

impl Record {
    pub fn encode(&self) -> [u8; SAVED] {
        let mut bytes = [0; SAVED];
        bytes[0] = VERSION;
        for (pair, wins) in bytes[1..7].chunks_mut(2).zip(self.wins) {
            pair.copy_from_slice(&wins.to_le_bytes());
        }
        bytes[7] = u8::from(self.taught);
        if let Some((strength, position)) = &self.game {
            bytes[8] = 1 + *strength as u8;
            bytes[9..].copy_from_slice(&position.encode());
        }
        bytes
    }

    /// 読めない記録は、初めて開いたときと同じに扱う。
    pub fn decode(bytes: &[u8]) -> Self {
        let Ok(bytes) = <&[u8; SAVED]>::try_from(bytes) else {
            return Self::default();
        };
        if bytes[0] != VERSION {
            return Self::default();
        }
        let wins =
            std::array::from_fn(|at| u16::from_le_bytes([bytes[1 + at * 2], bytes[2 + at * 2]]));
        let strength = usize::from(bytes[8])
            .checked_sub(1)
            .and_then(|at| Strength::ALL.get(at).copied());
        let position = bytes[9..].try_into().ok().and_then(Position::decode);
        Self {
            wins,
            taught: bytes[7] != 0,
            game: strength.zip(position),
        }
    }

    pub fn saved_match(&self) -> Option<Match> {
        self.game
            .map(|(strength, position)| Match::resume(strength, position))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::rules::Source;

    fn step(from: usize, to: usize) -> Move {
        Move {
            from: Source::Square(from),
            to,
        }
    }

    #[test]
    fn undo_returns_to_the_childs_last_turn() {
        let mut game = Match::new(Strength::Normal);
        assert!(!game.can_undo());
        assert!(!game.play(step(10, 7)), "味方のいるマスには動けない");
        assert!(game.play(step(11, 8)));
        // ミルナが考えている間は、今の手だけを戻す。
        game.undo();
        assert_eq!(*game.position(), Position::default());
        assert!(game.play(step(11, 8)));
        assert!(game.play(step(0, 3)));
        let before = *game.position();
        assert!(game.play(step(8, 11)));
        assert!(game.play(step(3, 0)));
        game.undo();
        assert_eq!(*game.position(), before);
        assert_eq!(game.last(), Some(step(0, 3)));
    }

    #[test]
    fn the_same_position_three_times_is_a_draw() {
        let mut game = Match::new(Strength::Normal);
        let round = [step(11, 8), step(0, 3), step(8, 11), step(3, 0)];
        for &next in round.iter().chain(&round[..3]) {
            assert!(game.play(next));
            assert_eq!(game.ending(), None);
        }
        assert!(game.play(round[3]));
        assert_eq!(game.ending(), Some(Ending::Draw));
        assert!(!game.play(round[0]));
        assert!(!game.can_undo());
    }

    #[test]
    fn the_record_survives_a_restart_and_rejects_broken_bytes() {
        let mut position = Position::default();
        position.play(step(7, 4));
        let record = Record {
            wins: [3, 300, 0],
            taught: true,
            game: Some((Strength::Strong, position)),
        };
        assert_eq!(Record::decode(&record.encode()), record);
        let mut broken = record.encode();
        broken[10] = 99;
        let decoded = Record::decode(&broken);
        assert_eq!(decoded.wins, record.wins);
        assert_eq!(decoded.game, None);
        assert_eq!(Record::decode(&[]), Record::default());
        broken[0] = 9;
        assert_eq!(Record::decode(&broken), Record::default());
    }
}
