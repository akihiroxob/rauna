//! 3×4マスの将棋のルール。相手のねこをつかまえるか、自分のねこが一番奥まで行けば勝ち。

pub const COLUMNS: usize = 3;
pub const ROWS: usize = 4;
pub const SQUARES: usize = COLUMNS * ROWS;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Side {
    /// 画面の下側から上へ進む。
    Child,
    Milna,
}

impl Side {
    pub const fn other(self) -> Self {
        match self {
            Self::Child => Self::Milna,
            Self::Milna => Self::Child,
        }
    }

    const fn forward(self) -> i8 {
        match self {
            Self::Child => -1,
            Self::Milna => 1,
        }
    }

    const fn far_row(self) -> usize {
        match self {
            Self::Child => 0,
            Self::Milna => ROWS - 1,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    Cat,
    Rabbit,
    Bear,
    Acorn,
    /// どんぐりが一番奥まで進むと、りすになる。
    Squirrel,
}

impl Kind {
    pub const ALL: [Self; 5] = [
        Self::Cat,
        Self::Rabbit,
        Self::Bear,
        Self::Acorn,
        Self::Squirrel,
    ];
    /// つかまえて、持ち駒にできる種類。
    pub const HELD: [Self; 3] = [Self::Rabbit, Self::Bear, Self::Acorn];

    /// 進めるマス。前を `-1` として、縦と横のずれで表す。
    pub const fn steps(self) -> &'static [(i8, i8)] {
        match self {
            Self::Cat => &[
                (-1, -1),
                (-1, 0),
                (-1, 1),
                (0, -1),
                (0, 1),
                (1, -1),
                (1, 0),
                (1, 1),
            ],
            Self::Rabbit => &[(-1, -1), (-1, 1), (1, -1), (1, 1)],
            Self::Bear => &[(-1, 0), (0, -1), (0, 1), (1, 0)],
            Self::Acorn => &[(-1, 0)],
            Self::Squirrel => &[(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, 0)],
        }
    }

    /// 持ち駒の並び順。りすは、つかまるとどんぐりに戻る。
    const fn held(self) -> Option<usize> {
        match self {
            Self::Rabbit => Some(0),
            Self::Bear => Some(1),
            Self::Acorn | Self::Squirrel => Some(2),
            Self::Cat => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Piece {
    pub side: Side,
    pub kind: Kind,
}

/// 動かす駒。盤の上のマスか、持ち駒の種類で選ぶ。
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Source {
    Square(usize),
    Hand(Kind),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Move {
    pub from: Source,
    pub to: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Ending {
    /// 相手のねこをつかまえた。
    Caught(Side),
    /// ねこが、つかまらずに一番奥まで着いた。
    Reached(Side),
    /// 同じ形が3回出た。
    Draw,
}

impl Ending {
    pub fn winner(self) -> Option<Side> {
        match self {
            Self::Caught(side) | Self::Reached(side) => Some(side),
            Self::Draw => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Position {
    board: [Option<Piece>; SQUARES],
    hands: [[u8; 3]; 2],
    turn: Side,
}

pub const ENCODED: usize = SQUARES + 7;

impl Default for Position {
    fn default() -> Self {
        use Kind::*;
        let mut board = [None; SQUARES];
        for (square, kind) in [(9, Rabbit), (10, Cat), (11, Bear), (7, Acorn)] {
            board[square] = Some(Piece {
                side: Side::Child,
                kind,
            });
            // ミルナの側は、盤を半周回した形に並べる。
            board[SQUARES - 1 - square] = Some(Piece {
                side: Side::Milna,
                kind,
            });
        }
        Self {
            board,
            hands: [[0; 3]; 2],
            turn: Side::Child,
        }
    }
}

impl Position {
    pub fn turn(&self) -> Side {
        self.turn
    }

    pub fn piece(&self, square: usize) -> Option<Piece> {
        self.board[square]
    }

    pub fn held(&self, side: Side, kind: Kind) -> u8 {
        kind.held()
            .map_or(0, |index| self.hands[side as usize][index])
    }

    /// 駒が進めるマス。味方のいるマスは除く。
    fn targets(&self, from: usize, piece: Piece) -> impl Iterator<Item = usize> + '_ {
        let (row, column) = ((from / COLUMNS) as i8, (from % COLUMNS) as i8);
        // 前後は手番で向きが変わる。左右は対称なので、そのまま使える。
        let forward = -piece.side.forward();
        piece
            .kind
            .steps()
            .iter()
            .filter_map(move |&(ahead, across)| {
                let (row, column) = (row + ahead * forward, column + across);
                let inside = (0..ROWS as i8).contains(&row) && (0..COLUMNS as i8).contains(&column);
                inside.then(|| row as usize * COLUMNS + column as usize)
            })
            .filter(move |&to| self.board[to].is_none_or(|other| other.side != piece.side))
    }

    /// 今の番の人が選べる手を順に渡す。
    pub fn for_each_move(&self, mut visit: impl FnMut(Move)) {
        for from in 0..SQUARES {
            if let Some(piece) = self.board[from].filter(|piece| piece.side == self.turn) {
                for to in self.targets(from, piece) {
                    visit(Move {
                        from: Source::Square(from),
                        to,
                    });
                }
            }
        }
        for (kind, &count) in Kind::HELD.iter().zip(&self.hands[self.turn as usize]) {
            if count > 0 {
                for to in (0..SQUARES).filter(|&to| self.board[to].is_none()) {
                    visit(Move {
                        from: Source::Hand(*kind),
                        to,
                    });
                }
            }
        }
    }

    pub fn moves(&self) -> Vec<Move> {
        let mut moves = Vec::with_capacity(48);
        self.for_each_move(|next| moves.push(next));
        moves
    }

    pub fn is_attacked(&self, square: usize, by: Side) -> bool {
        (0..SQUARES).any(|from| {
            self.board[from]
                .filter(|piece| piece.side == by)
                .is_some_and(|piece| self.targets(from, piece).any(|to| to == square))
        })
    }

    pub fn cat(&self, side: Side) -> Option<usize> {
        self.board.iter().position(|&piece| {
            piece
                == Some(Piece {
                    side,
                    kind: Kind::Cat,
                })
        })
    }

    /// 次の相手の手で、ねこがつかまるか。
    pub fn cat_in_danger(&self, side: Side) -> bool {
        self.cat(side)
            .is_some_and(|square| self.is_attacked(square, side.other()))
    }

    pub fn captures(&self, next: Move) -> Option<Kind> {
        self.board[next.to].map(|piece| piece.kind)
    }

    /// `moves` にある手を指す。勝負がついたときは、その結果も返す。
    pub fn play(&mut self, next: Move) -> Option<Ending> {
        let side = self.turn;
        self.turn = side.other();
        let kind = match next.from {
            Source::Square(from) => {
                let piece = self.board[from].take().expect("A move needs a piece");
                let promotes = piece.kind == Kind::Acorn && next.to / COLUMNS == side.far_row();
                if promotes { Kind::Squirrel } else { piece.kind }
            }
            Source::Hand(kind) => {
                let index = kind.held().expect("A cat is never held");
                self.hands[side as usize][index] -= 1;
                kind
            }
        };
        let captured = self.board[next.to].replace(Piece { side, kind });
        if let Some(captured) = captured {
            match captured.kind.held() {
                Some(index) => self.hands[side as usize][index] += 1,
                None => return Some(Ending::Caught(side)),
            }
        }
        let reached = kind == Kind::Cat
            && next.to / COLUMNS == side.far_row()
            && !self.is_attacked(next.to, side.other());
        reached.then_some(Ending::Reached(side))
    }

    pub fn encode(&self) -> [u8; ENCODED] {
        let mut bytes = [0; ENCODED];
        for (byte, piece) in bytes.iter_mut().zip(&self.board) {
            *byte = piece.map_or(0, |piece| 1 + piece.kind as u8 + 5 * piece.side as u8);
        }
        bytes[SQUARES..SQUARES + 3].copy_from_slice(&self.hands[0]);
        bytes[SQUARES + 3..SQUARES + 6].copy_from_slice(&self.hands[1]);
        bytes[SQUARES + 6] = self.turn as u8;
        bytes
    }

    /// 保存した形を読む。駒の数が合わなければ使わない。
    pub fn decode(bytes: &[u8; ENCODED]) -> Option<Self> {
        let mut position = Self {
            board: [None; SQUARES],
            hands: [[0; 3]; 2],
            turn: match bytes[SQUARES + 6] {
                0 => Side::Child,
                1 => Side::Milna,
                _ => return None,
            },
        };
        let mut totals = [0u8; 3];
        for (square, &byte) in position.board.iter_mut().zip(bytes) {
            if byte == 0 {
                continue;
            }
            let kind = *Kind::ALL.get(usize::from(byte - 1) % 5)?;
            let side = match (byte - 1) / 5 {
                0 => Side::Child,
                1 => Side::Milna,
                _ => return None,
            };
            if let Some(index) = kind.held() {
                totals[index] += 1;
            }
            *square = Some(Piece { side, kind });
        }
        for side in 0..2 {
            for kind in 0..3 {
                let count = bytes[SQUARES + side * 3 + kind];
                position.hands[side][kind] = count;
                totals[kind] = totals[kind].checked_add(count)?;
            }
        }
        let cats = |side| {
            position
                .board
                .iter()
                .flatten()
                .filter(|piece| piece.kind == Kind::Cat && piece.side == side)
                .count()
        };
        (totals == [2; 3] && cats(Side::Child) == 1 && cats(Side::Milna) == 1).then_some(position)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(pieces: &[(usize, Side, Kind)], turn: Side) -> Position {
        let mut board = [None; SQUARES];
        for &(square, side, kind) in pieces {
            board[square] = Some(Piece { side, kind });
        }
        Position {
            board,
            hands: [[0; 3]; 2],
            turn,
        }
    }

    fn step(from: usize, to: usize) -> Move {
        Move {
            from: Source::Square(from),
            to,
        }
    }

    /// 決まった深さまでの手の数。動ける向きの書き間違いを見つける。
    fn count(position: &Position, depth: u32) -> u32 {
        position
            .moves()
            .into_iter()
            .map(|next| {
                let mut after = *position;
                let ended = after.play(next).is_some();
                if depth == 1 || ended {
                    1
                } else {
                    count(&after, depth - 1)
                }
            })
            .sum()
    }

    #[test]
    fn the_opening_is_the_same_for_both_sides() {
        use Kind::*;
        let start = Position::default();
        assert_eq!(start.turn(), Side::Child);
        for (square, kind) in [(9, Rabbit), (10, Cat), (11, Bear), (7, Acorn)] {
            assert_eq!(
                start.piece(square),
                Some(Piece {
                    side: Side::Child,
                    kind
                })
            );
            assert_eq!(
                start.piece(11 - square),
                Some(Piece {
                    side: Side::Milna,
                    kind
                })
            );
        }
        // ねこが斜め前の2つ、くまが前、どんぐりが相手のどんぐりを取る手。
        let moves = start.moves();
        assert_eq!(moves.len(), 4);
        for expected in [step(10, 6), step(10, 8), step(11, 8), step(7, 4)] {
            assert!(moves.contains(&expected), "{expected:?}");
        }
        let mut milna = start;
        milna.turn = Side::Milna;
        assert_eq!(milna.moves().len(), 4);
        assert_eq!(count(&start, 3), count(&milna, 3));
    }

    #[test]
    fn each_piece_moves_its_own_way_and_milna_faces_down() {
        use Kind::*;
        let targets = |side, kind| {
            let position = place(&[(4, side, kind)], side);
            let mut to: Vec<_> = position.moves().iter().map(|next| next.to).collect();
            to.sort();
            to
        };
        assert_eq!(targets(Side::Child, Cat), [0, 1, 2, 3, 5, 6, 7, 8]);
        assert_eq!(targets(Side::Child, Rabbit), [0, 2, 6, 8]);
        assert_eq!(targets(Side::Child, Bear), [1, 3, 5, 7]);
        assert_eq!(targets(Side::Child, Acorn), [1]);
        assert_eq!(targets(Side::Child, Squirrel), [0, 1, 2, 3, 5, 7]);
        assert_eq!(targets(Side::Milna, Acorn), [7]);
        assert_eq!(targets(Side::Milna, Squirrel), [1, 3, 5, 6, 7, 8]);
    }

    #[test]
    fn a_caught_piece_changes_sides_and_a_squirrel_becomes_an_acorn_again() {
        use Kind::*;
        let mut position = Position::default();
        assert_eq!(position.captures(step(7, 4)), Some(Acorn));
        assert_eq!(position.play(step(7, 4)), None);
        assert_eq!(position.held(Side::Child, Acorn), 1);
        // 持ち駒は、空いているマスならどこにでも置ける。
        position.turn = Side::Child;
        let drops: Vec<_> = position
            .moves()
            .into_iter()
            .filter(|next| next.from == Source::Hand(Acorn))
            .map(|next| next.to)
            .collect();
        assert_eq!(drops, [3, 5, 6, 7, 8]);

        let mut position = place(
            &[
                (0, Side::Child, Squirrel),
                (1, Side::Milna, Cat),
                (10, Side::Child, Cat),
            ],
            Side::Milna,
        );
        assert_eq!(position.play(step(1, 0)), None);
        assert_eq!(position.held(Side::Milna, Acorn), 1);
        assert_eq!(position.held(Side::Milna, Squirrel), 1);
    }

    #[test]
    fn an_acorn_is_promoted_only_by_walking_to_the_far_row() {
        use Kind::*;
        let mut walks = place(&[(3, Side::Child, Acorn)], Side::Child);
        walks.play(step(3, 0));
        assert_eq!(walks.piece(0).unwrap().kind, Squirrel);
        let mut drops = place(&[], Side::Child);
        drops.hands[0][2] = 1;
        drops.play(Move {
            from: Source::Hand(Acorn),
            to: 0,
        });
        assert_eq!(drops.piece(0).unwrap().kind, Acorn);
        drops.turn = Side::Child;
        assert!(drops.moves().is_empty());
    }

    #[test]
    fn the_game_ends_when_a_cat_is_caught_or_safely_reaches_the_far_row() {
        use Kind::*;
        let mut caught = place(
            &[
                (1, Side::Milna, Cat),
                (4, Side::Child, Bear),
                (10, Side::Child, Cat),
            ],
            Side::Child,
        );
        assert!(caught.cat_in_danger(Side::Milna));
        assert!(!caught.cat_in_danger(Side::Child));
        assert_eq!(caught.play(step(4, 1)), Some(Ending::Caught(Side::Child)));

        let pieces = [(3, Side::Child, Cat), (2, Side::Milna, Cat)];
        assert_eq!(
            place(&pieces, Side::Child).play(step(3, 0)),
            Some(Ending::Reached(Side::Child))
        );
        // すぐにつかまるマスでは、まだ勝ちにならない。
        let mut attacked = place(&pieces, Side::Child);
        assert_eq!(attacked.play(step(3, 1)), None);
        assert_eq!(attacked.play(step(2, 1)), Some(Ending::Caught(Side::Milna)));
    }

    #[test]
    fn a_saved_position_is_restored_and_a_broken_one_is_not() {
        let mut position = Position::default();
        position.play(step(7, 4));
        let bytes = position.encode();
        assert_eq!(Position::decode(&bytes), Some(position));
        for (index, value) in [(0, 0), (0, 11), (1, 0), (12, 1), (12, 255), (18, 2)] {
            let mut broken = bytes;
            broken[index] = value;
            assert_eq!(Position::decode(&broken), None, "{index}={value}");
        }
    }
}
