//! 起きているミルナの居場所・動き・表情・口を、振る舞いに合わせて選ぶ。

use std::{
    f32::consts::{PI, TAU},
    hash::{BuildHasher, RandomState},
};

use rauna_app::room::{Acting, Attire, Pastime};

use crate::{AlignedAsset, MILNA_HOME, Renderer, renderer_fade_to_clip, renderer_patch_texture};
use motion::{CLIPS, FACE_RECT, FACES, Face, MOUTH_RECT, MOUTHS};

#[rustfmt::skip]
#[path = "../../../assets/milna/motion.rs"]
mod motion;
pub use motion::Clip;

const FACE_BYTES: usize = FACE_RECT[2] * FACE_RECT[3] * 2;
const FACE_PIXELS: &[u8; FACE_BYTES * FACES] = include_bytes!("../../../assets/milna/faces.bin");
const MOUTH_BYTES: usize = MOUTH_RECT[2] * MOUTH_RECT[3] * 2;
const MOUTH_PIXELS: &[u8; MOUTH_BYTES * MOUTHS] =
    include_bytes!("../../../assets/milna/mouths.bin");

macro_rules! outfit {
    ($name:ident, $path:literal) => {
        static $name: AlignedAsset<{ include_bytes!($path).len() }> =
            AlignedAsset(*include_bytes!($path));
    };
}
outfit!(PAJAMAS, "../../../assets/MilnaPajamas.a3d");
outfit!(UNIFORM, "../../../assets/MilnaUniform.a3d");
outfit!(SUMMER_UNIFORM, "../../../assets/MilnaUniformSummer.a3d");
outfit!(OUTING, "../../../assets/MilnaOuting.a3d");
outfit!(WINTER_OUTING, "../../../assets/MilnaOutingWinter.a3d");
outfit!(DRESS, "../../../assets/MilnaDress.a3d");

/// 口の開きが一段変わる量。`mouths.bin` は0から始まる等間隔の段階を持つ。
const MOUTH_STEP: f32 = 0.14;
const BLINK_MS: f32 = 4300.0;
const FADE_MS: u32 = 280;
const REST_FADE_MS: u32 = 450;
/// 体の向き。0は左手前を向き、増えると本人の左へ回る。
const FACING: f32 = 0.40;
/// 画面の真下へ歩くときの向き。
const TOWARD_VIEWER: f32 = 0.50;
const TURN_MS: f32 = 220.0;

/// 床の奥行きは画面では縮んで見えるので、縦の移動を長く数える。
const DEPTH: f32 = 2.6;
const WALK_PER_MS: f32 = 0.05;
/// 呼ばれたあと、何もなければ自分の過ごし方に戻るまでの時間。
const STAY_MS: f32 = 20_000.0;
/// 一つのことを続ける時間。
const HOBBY_MS: f32 = 30_000.0;
/// 予定になっていることを続ける時間。合間に少しだけほかのことをする。
const PLAN_MS: f32 = 90_000.0;

/// モデルを描く正方形の一辺。
pub const SIZE: usize = 234;
/// 等倍のとき、正方形の中心から足元までの長さ。
const FOOT: f32 = 75.0;
/// 呼ばれたときと会話中に立つ、足元の位置。
const NEAR: [f32; 2] = [250.0, 402.0];

/// 一人で過ごす場所と、そこですること。
struct Hobby {
    place: [f32; 2],
    turn: f32,
    clip: Clip,
    ms: f32,
}

const READ: Hobby = Hobby {
    place: [196.0, 350.0],
    turn: 0.30,
    clip: Clip::ReadBook,
    ms: HOBBY_MS,
};
/// 窓の前で、外を見上げる。
const WINDOW: Hobby = Hobby {
    place: [236.0, 318.0],
    turn: 2.80,
    clip: Clip::WindowWatch,
    ms: HOBBY_MS,
};
const DRAW: Hobby = Hobby {
    place: [300.0, 340.0],
    turn: 0.0,
    clip: Clip::DrawPicture,
    ms: HOBBY_MS,
};
const STUDY: Hobby = Hobby {
    place: [300.0, 340.0],
    turn: 0.0,
    clip: Clip::Study,
    ms: PLAN_MS,
};
const SNACK: Hobby = Hobby {
    place: [248.0, 352.0],
    turn: 0.30,
    clip: Clip::EatSnack,
    ms: HOBBY_MS,
};

/// 過ごし方ごとに、順番にすること。予定があれば、それを先頭に置く。
fn hobbies(pastime: Pastime) -> &'static [Hobby] {
    const LONG_READ: Hobby = Hobby {
        ms: PLAN_MS,
        ..READ
    };
    match pastime {
        Pastime::Free => &[READ, WINDOW, DRAW],
        Pastime::Reading => &[LONG_READ, WINDOW],
        Pastime::Studying => &[STUDY, WINDOW],
        Pastime::Afternoon => &[READ, SNACK, DRAW, WINDOW],
    }
}

/// 描画が止まっていた間の動きを、一度に飛ばさない。
const MAX_STEP_MS: f32 = 250.0;

const THINKING: &[Clip] = &[Clip::Thinking, Clip::Curious];
const TALKING: &[Clip] = &[Clip::Call, Clip::Curious, Clip::Happy, Clip::NoticeHello];
const GREETING: &[Clip] = &[Clip::NoticeHello, Clip::Wave, Clip::Happy];

#[derive(Clone, Copy, Debug, PartialEq)]
enum Stage {
    /// 一人で過ごしている。次のことを始めるまでの残り時間を持つ。
    Busy(f32),
    /// 次に過ごす場所へ歩いている。
    Strolling,
    /// 顔を上げて、こちらに気づく。
    Noticing,
    Coming,
    Greeting,
    /// 手前で待っている。自分の過ごし方に戻るまでの残り時間を持つ。
    Here(f32),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Motion {
    Idle,
    Hobby,
    Walk,
    Notice,
    Greet,
    Think,
    Talk,
}

/// 顔のテクスチャを書き換えるために、モデルをメモリーに写して持つ。
struct Model(Vec<Block>);

#[derive(Clone, Copy)]
#[repr(C, align(16))]
struct Block([u8; 16]);

impl Model {
    fn new(bytes: &[u8]) -> Self {
        let mut blocks = vec![Block([0; 16]); bytes.len().div_ceil(16)];
        for (block, bytes) in blocks.iter_mut().zip(bytes.chunks(16)) {
            block.0[..bytes.len()].copy_from_slice(bytes);
        }
        Self(blocks)
    }
}

pub struct Milna {
    // `model` を参照するので、先に破棄する。
    renderer: Renderer,
    _model: Model,
    stage: Stage,
    pastime: Pastime,
    hobby: usize,
    /// 画面での足元の位置。
    place: [f32; 2],
    scale: f32,
    turn: f32,
    motion: Motion,
    clip: Clip,
    clip_ms: f32,
    clock_ms: f32,
    dt_ms: f32,
    gesture: usize,
    face: Face,
    mouth: usize,
}

impl Milna {
    pub fn new(background: u16, attire: Attire, pastime: Pastime) -> Result<Self, &'static str> {
        let asset: &[u8] = match attire {
            Attire::Home => &MILNA_HOME.0,
            Attire::Pajamas => &PAJAMAS.0,
            Attire::Uniform => &UNIFORM.0,
            Attire::SummerUniform => &SUMMER_UNIFORM.0,
            Attire::Outing => &OUTING.0,
            Attire::WinterOuting => &WINTER_OUTING.0,
            Attire::Dress => &DRESS.0,
        };
        let mut model = Model::new(asset);
        // ブロックは16バイト境界にあり、`renderer` より後まで動かずに残る。
        let mut renderer =
            unsafe { Renderer::open(model.0.as_mut_ptr().cast::<u8>(), asset.len(), SIZE) }?;
        renderer.frame_milna();
        renderer.set_background(background);
        // 距離は最初の描画で決まり、先に向きを変えると合わせ直されない。
        renderer.render(0.0, |_, _, _| {})?;
        let hobbies = hobbies(pastime);
        let hobby = match pastime {
            Pastime::Reading | Pastime::Studying => 0,
            Pastime::Free | Pastime::Afternoon => {
                RandomState::new().hash_one(0) as usize % hobbies.len()
            }
        };
        Ok(Self {
            renderer,
            _model: model,
            stage: Stage::Busy(hobbies[hobby].ms),
            pastime,
            hobby,
            place: hobbies[hobby].place,
            scale: 1.0,
            turn: 0.0,
            motion: Motion::Idle,
            clip: Clip::Idle,
            clip_ms: 0.0,
            clock_ms: 0.0,
            dt_ms: 0.0,
            gesture: 0,
            face: Face::Neutral,
            mouth: 0,
        })
    }

    /// 部屋に触れて呼ぶ。離れていれば手を止めて歩いてきて、手前にいれば応える。
    pub fn call(&mut self) {
        self.stage = match self.stage {
            Stage::Busy(_) | Stage::Strolling => Stage::Coming,
            Stage::Here(_) => Stage::Greeting,
            stage => stage,
        };
    }

    /// 初めてこちらに気づく。顔を上げてから歩いてくる。
    pub fn notice(&mut self) {
        self.stage = Stage::Noticing;
    }

    /// 手前に来て、挨拶を終えているか。
    pub fn is_here(&self) -> bool {
        matches!(self.stage, Stage::Here(_))
    }

    /// 次の予定の時刻になったら、していたことをやめて移る。
    pub fn follow(&mut self, pastime: Pastime) {
        if pastime == self.pastime {
            return;
        }
        self.pastime = pastime;
        if matches!(self.stage, Stage::Busy(_) | Stage::Strolling) {
            self.hobby = 0;
            self.stage = Stage::Strolling;
        } else {
            // こちらにいる間は、離れるときに最初のことから始める。
            self.hobby = hobbies(pastime).len() - 1;
        }
    }

    fn hobby(&self) -> &'static Hobby {
        &hobbies(self.pastime)[self.hobby]
    }

    /// 時間を進めて、描く正方形の左上を返す。
    pub fn advance(&mut self, acting: Acting, dt_ms: f32) -> Result<(i32, i32), &'static str> {
        let dt_ms = dt_ms.min(MAX_STEP_MS);
        self.clock_ms += dt_ms;
        self.clip_ms += dt_ms;
        self.move_around(acting, dt_ms);
        let motion = match (acting, self.stage) {
            (Acting::Thinking, _) => Motion::Think,
            (Acting::Talking, _) => Motion::Talk,
            (_, Stage::Coming | Stage::Strolling) => Motion::Walk,
            (_, Stage::Noticing) => Motion::Notice,
            (_, Stage::Greeting) => Motion::Greet,
            (_, Stage::Busy(_)) => Motion::Hobby,
            (_, Stage::Here(_)) => Motion::Idle,
        };
        self.choose_clip(motion)?;
        self.draw_face()?;
        self.dt_ms = dt_ms;

        let [x, foot] = self.place;
        let scale = scale_at(foot);
        self.renderer.zoom(self.scale / scale);
        self.scale = scale;
        let half = SIZE as f32 / 2.0;
        let top = (foot - FOOT * scale - half).round() as i32;
        // 画面へは2行単位で転送する。
        Ok(((x - half).round() as i32, top & !1))
    }

    pub fn render<F>(&mut self, output: F) -> Result<(), &'static str>
    where
        F: FnMut(usize, usize, &[u16]) + Send,
    {
        self.renderer.render(self.dt_ms, output)
    }

    fn move_around(&mut self, acting: Acting, dt_ms: f32) {
        if acting != Acting::Resting {
            // 会話の前には録音などの画面があり、その間に手前まで来たことにする。
            if !matches!(self.stage, Stage::Here(_)) {
                self.place = NEAR;
                self.turn_to(FACING);
            }
            self.stage = Stage::Here(STAY_MS);
        }
        let hobby = self.hobby();
        let target = match self.stage {
            Stage::Coming => Some(NEAR),
            Stage::Strolling => Some(hobby.place),
            Stage::Busy(_) | Stage::Noticing | Stage::Greeting | Stage::Here(_) => None,
        };
        let path = target.map(|[x, foot]| [x - self.place[0], (foot - self.place[1]) * DEPTH]);
        let direction = match (path, self.stage) {
            (Some([right, near]), _) => TOWARD_VIEWER + right.atan2(near),
            (None, Stage::Busy(_)) => hobby.turn,
            (None, _) => FACING,
        };
        let turn = nearest_turn(direction - self.turn);
        self.turn_to(self.turn + turn * dt_ms / (dt_ms + TURN_MS));

        if let (Some(target), Some([right, near])) = (target, path) {
            // 進む向きに体が向くまでは、その場で足踏みしながら回る。
            let ahead = nearest_turn(direction - self.turn).cos().max(0.0);
            let step = ahead * dt_ms * WALK_PER_MS;
            let left = right.hypot(near);
            if left > step {
                let part = step / left;
                for (place, target) in self.place.iter_mut().zip(target) {
                    *place += (target - *place) * part;
                }
            } else {
                self.place = target;
                self.stage = if self.stage == Stage::Coming {
                    Stage::Greeting
                } else {
                    Stage::Busy(hobby.ms)
                };
            }
            return;
        }
        match self.stage {
            Stage::Noticing if self.motion == Motion::Notice && self.clip_ends() => {
                self.stage = Stage::Coming;
            }
            Stage::Greeting if self.motion == Motion::Greet && self.clip_ends() => {
                self.stage = Stage::Here(STAY_MS);
            }
            Stage::Here(left) if acting == Acting::Resting => {
                self.stage = if left > dt_ms {
                    Stage::Here(left - dt_ms)
                } else {
                    self.next_hobby()
                };
            }
            Stage::Busy(left) => {
                self.stage = if left > dt_ms {
                    Stage::Busy(left - dt_ms)
                } else {
                    self.next_hobby()
                };
            }
            _ => {}
        }
    }

    fn next_hobby(&mut self) -> Stage {
        self.hobby = (self.hobby + 1) % hobbies(self.pastime).len();
        Stage::Strolling
    }

    fn turn_to(&mut self, turn: f32) {
        self.renderer.orbit(self.turn - turn, 0.0);
        self.renderer.turn_light(-turn);
        self.turn = turn;
    }

    /// 動きが終わる前に次へ移り、止まって見えないようにする。
    fn clip_ends(&self) -> bool {
        self.clip_ms >= CLIPS[self.clip as usize].0 - FADE_MS as f32
    }

    fn choose_clip(&mut self, motion: Motion) -> Result<(), &'static str> {
        let clips = match motion {
            Motion::Idle => &[Clip::Idle],
            Motion::Hobby => std::slice::from_ref(&self.hobby().clip),
            Motion::Walk => &[Clip::Stroll],
            Motion::Notice => &[Clip::Curious],
            Motion::Greet => GREETING,
            Motion::Think => THINKING,
            Motion::Talk => TALKING,
        };
        // 同じ場所で次のことを始めるときは、歩かずに動きだけが変わる。
        let changed = motion != self.motion || clips.len() == 1 && clips[0] != self.clip;
        if !changed {
            if clips.len() == 1 {
                self.clip_ms %= CLIPS[self.clip as usize].0;
                return Ok(());
            }
            if !self.clip_ends() {
                return Ok(());
            }
        }
        if changed && motion == Motion::Think {
            self.gesture = 0;
        }
        self.motion = motion;
        self.clip = clips[self.gesture % clips.len()];
        if clips.len() > 1 {
            self.gesture += 1;
        }
        self.clip_ms = 0.0;
        // 小数の定数から選ぶと Xtensa のコンパイラーが失敗するので、整数で渡す。
        let fade = if matches!(motion, Motion::Idle | Motion::Hobby) {
            REST_FADE_MS
        } else {
            FADE_MS
        };
        let handle = self.renderer.handle.as_ptr();
        match unsafe { renderer_fade_to_clip(handle, self.clip as u32, fade) } {
            0 => Err("Milna's clip is missing"),
            _ => Ok(()),
        }
    }

    fn draw_face(&mut self) -> Result<(), &'static str> {
        let track = CLIPS[self.clip as usize].1;
        let next = track.partition_point(|&(start, _)| f32::from(start) <= self.clip_ms);
        // 考え終わるときの笑顔は、まだ返事がない間は出さない。
        let face = if self.clip == Clip::Thinking {
            Face::Thinking
        } else {
            track[next.max(1) - 1].1
        };
        // 繰り返す区間にはまばたきが入っていない。
        let face = match (self.motion, (self.clock_ms % BLINK_MS) as u32) {
            _ if face == Face::Happy => face,
            (Motion::Hobby | Motion::Walk, 0..70 | 170..240) => Face::Half,
            (Motion::Hobby | Motion::Walk, 70..170) => Face::Closed,
            _ => face,
        };
        let opening = match self.motion {
            Motion::Talk => talking_mouth(self.clock_ms / 1000.0),
            Motion::Greet => greeting_mouth(self.clip_ms / 1000.0),
            Motion::Hobby if self.clip == Clip::EatSnack => eating_mouth(self.clip_ms / 1000.0),
            _ => 0.0,
        };
        let mouth = ((opening / MOUTH_STEP).round() as usize).min(MOUTHS - 1);

        if face != self.face {
            let start = face as usize * FACE_BYTES;
            self.patch(FACE_RECT, &FACE_PIXELS[start..start + FACE_BYTES])?;
        }
        // 口の上端は表情の範囲に重なるので、表情を変えたら描き直す。
        if face != self.face || mouth != self.mouth {
            let start = mouth * MOUTH_BYTES;
            self.patch(MOUTH_RECT, &MOUTH_PIXELS[start..start + MOUTH_BYTES])?;
        }
        self.face = face;
        self.mouth = mouth;
        Ok(())
    }

    fn patch(
        &mut self,
        [x, y, width, height]: [usize; 4],
        pixels: &[u8],
    ) -> Result<(), &'static str> {
        assert_eq!(pixels.len(), width * height * 2);
        let handle = self.renderer.handle.as_ptr();
        // 描画の合間なので、テクスチャを読んでいる処理はない。
        match unsafe { renderer_patch_texture(handle, x, y, width, height, pixels.as_ptr()) } {
            0 => Err("Milna's face does not fit the texture"),
            _ => Ok(()),
        }
    }
}

/// 手前ほど大きく見せる。部屋の遠近に合わせて、縦の位置だけで決める。
fn scale_at(foot: f32) -> f32 {
    1.16 + (foot - NEAR[1]) * 0.0056
}

/// 同じ向きになる回り方のうち、短いほう。
fn nearest_turn(angle: f32) -> f32 {
    (angle + PI).rem_euclid(TAU) - PI
}

/// B18.4 のビューアの話す口。0が閉じた状態で、最大は約0.7。
fn talking_mouth(seconds: f32) -> f32 {
    let wave = (seconds * 9.0 + 0.35 * (seconds * 3.0).sin()).sin().abs();
    0.10 + 0.60 * wave.powf(1.6)
}

/// B18.4 のビューアで、手を振るときなどに一度だけ開く口。
fn greeting_mouth(seconds: f32) -> f32 {
    let progress = ((seconds - 0.15) / 1.70).clamp(0.0, 1.0);
    0.45 * (PI * progress).sin().powi(2)
}

/// B18.4 のビューアで、おやつをかじって噛む口。動きの始まりを省いた分だけ早い。
fn eating_mouth(seconds: f32) -> f32 {
    const BITE: f32 = 2.3;
    let after = seconds - BITE;
    let open = ((after + 0.45) / 0.65).clamp(0.0, 1.0);
    let bite = 0.62 * (PI * open).sin().powi(2);
    if !(0.2..1.2).contains(&after) {
        return bite;
    }
    let chew = 0.10 + 0.20 * (after * 17.0).sin().powi(2);
    chew * ((1.2 - after) * 5.0).min(1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BACKGROUND: u16 = 0xf81f;

    fn frame(milna: &mut Milna, acting: Acting, dt_ms: f32) -> Vec<u16> {
        let mut pixels = vec![0; SIZE * SIZE];
        milna.advance(acting, dt_ms).unwrap();
        milna
            .render(|y, rows, tile| {
                pixels[y * SIZE..(y + rows) * SIZE].copy_from_slice(tile);
            })
            .unwrap();
        pixels
    }

    fn run(milna: &mut Milna, acting: Acting, seconds: f32) {
        for _ in 0..(seconds * 20.0) as usize {
            milna.advance(acting, 50.0).unwrap();
        }
    }

    fn height(pixels: &[u16]) -> usize {
        let rows = pixels.chunks(SIZE);
        rows.filter(|row| row.iter().any(|&pixel| pixel != BACKGROUND))
            .count()
    }

    fn difference(a: &[u16], b: &[u16]) -> usize {
        a.iter().zip(b).filter(|(a, b)| a != b).count()
    }

    #[test]
    fn every_outfit_is_different_and_the_same_size_on_screen() {
        let shown = |attire| {
            let mut milna = Milna::new(BACKGROUND, attire, Pastime::Reading).unwrap();
            run(&mut milna, Acting::Resting, 2.0);
            frame(&mut milna, Acting::Resting, 0.0)
        };
        let home = shown(Attire::Home);
        for attire in [
            Attire::Pajamas,
            Attire::Uniform,
            Attire::SummerUniform,
            Attire::Outing,
            Attire::WinterOuting,
            Attire::Dress,
        ] {
            let other = shown(attire);
            assert_ne!(other, home, "{attire:?}");
            assert!(height(&other).abs_diff(height(&home)) <= 1, "{attire:?}");
        }
    }

    const PASTIMES: [Pastime; 4] = [
        Pastime::Free,
        Pastime::Reading,
        Pastime::Studying,
        Pastime::Afternoon,
    ];

    #[test]
    fn milna_walks_from_one_hobby_to_the_next() {
        for pastime in PASTIMES {
            let mut milna = Milna::new(BACKGROUND, Attire::Home, pastime).unwrap();
            let mut seen = Vec::new();
            for _ in hobbies(pastime) {
                run(&mut milna, Acting::Resting, 2.0);
                assert!(matches!(milna.stage, Stage::Busy(_)));
                let hobby = milna.hobby();
                assert_eq!((milna.place, milna.clip), (hobby.place, hobby.clip));
                seen.push(milna.hobby);
                milna.stage = Stage::Busy(0.0);
                run(&mut milna, Acting::Resting, 0.5);
                assert_eq!((milna.stage, milna.clip), (Stage::Strolling, Clip::Stroll));
                run(&mut milna, Acting::Resting, 8.0);
            }
            seen.sort();
            assert!(seen.into_iter().eq(0..hobbies(pastime).len()));
        }
    }

    #[test]
    fn milna_starts_the_next_plan_when_its_time_comes() {
        let mut milna = Milna::new(BACKGROUND, Attire::Home, Pastime::Free).unwrap();
        // 絵を描く場所は、勉強する場所と同じ。
        milna.hobby = 2;
        milna.place = milna.hobby().place;
        run(&mut milna, Acting::Resting, 2.0);
        milna.follow(Pastime::Studying);
        run(&mut milna, Acting::Resting, 10.0);
        assert_eq!(milna.clip, Clip::Study);

        // こちらに来ている間は、そのまま残る。
        milna.call();
        run(&mut milna, Acting::Resting, 10.0);
        milna.follow(Pastime::Reading);
        run(&mut milna, Acting::Resting, 1.0);
        assert!(matches!(milna.stage, Stage::Here(_)));
        run(&mut milna, Acting::Resting, 30.0);
        assert_eq!(milna.clip, Clip::ReadBook);
    }

    #[test]
    fn a_call_interrupts_any_hobby_and_milna_resumes_one_when_left_alone() {
        for pastime in PASTIMES {
            for (hobby, start) in hobbies(pastime).iter().enumerate() {
                let mut milna = Milna::new(BACKGROUND, Attire::Home, pastime).unwrap();
                milna.hobby = hobby;
                milna.place = start.place;
                run(&mut milna, Acting::Resting, 2.0);
                let far = height(&frame(&mut milna, Acting::Resting, 0.0));
                milna.call();
                run(&mut milna, Acting::Resting, 1.0);
                assert_eq!((milna.stage, milna.clip), (Stage::Coming, Clip::Stroll));
                run(&mut milna, Acting::Resting, 8.0);
                assert!(matches!(milna.stage, Stage::Here(_)));
                let near = height(&frame(&mut milna, Acting::Resting, 0.0));
                assert!(near > far, "{far}, {near}");
                // もう一度触れると応えて、戻るまでの時間を数え直す。
                run(&mut milna, Acting::Resting, 10.0);
                milna.call();
                run(&mut milna, Acting::Resting, 0.1);
                assert_eq!(milna.motion, Motion::Greet);
                run(&mut milna, Acting::Resting, 15.0);
                assert!(matches!(milna.stage, Stage::Here(_)));
                run(&mut milna, Acting::Resting, 16.0);
                assert!(matches!(milna.stage, Stage::Busy(_)));
                assert_ne!(milna.hobby, hobby);
            }
        }
    }

    #[test]
    fn milna_looks_up_before_coming_to_meet_someone_new() {
        let mut milna = Milna::new(BACKGROUND, Attire::Home, Pastime::Reading).unwrap();
        run(&mut milna, Acting::Resting, 1.0);
        let place = milna.place;
        milna.notice();
        run(&mut milna, Acting::Resting, 0.5);
        assert_eq!((milna.clip, milna.place), (Clip::Curious, place));
        assert!(!milna.is_here());
        run(&mut milna, Acting::Resting, 16.0);
        assert!(milna.is_here());
        assert_eq!(milna.place, NEAR);
    }

    #[test]
    fn the_mouth_opens_for_a_bite_and_closes_before_the_next() {
        let mut milna = Milna::new(BACKGROUND, Attire::Home, Pastime::Afternoon).unwrap();
        milna.hobby = 1;
        milna.place = milna.hobby().place;
        run(&mut milna, Acting::Resting, 0.1);
        assert_eq!((milna.clip, milna.mouth), (Clip::EatSnack, 0));
        let mut widest = 0;
        for _ in 0..(CLIPS[Clip::EatSnack as usize].0 / 33.0) as usize {
            milna.advance(Acting::Resting, 33.0).unwrap();
            widest = widest.max(milna.mouth);
        }
        assert!(widest >= 4);
        assert_eq!(milna.mouth, 0);
    }

    #[test]
    fn a_conversation_is_held_nearby_and_never_walks_off() {
        let mut milna = Milna::new(BACKGROUND, Attire::Home, Pastime::Free).unwrap();
        for acting in [Acting::Thinking, Acting::Talking, Acting::Attending] {
            run(&mut milna, acting, 60.0);
            assert_eq!((milna.stage, milna.place), (Stage::Here(STAY_MS), NEAR));
        }
        run(&mut milna, Acting::Resting, 10.0);
        assert!(matches!(milna.stage, Stage::Here(_)));
    }

    #[test]
    fn behaviour_changes_fade_from_the_pose_on_screen() {
        let mut milna = Milna::new(BACKGROUND, Attire::Home, Pastime::Free).unwrap();
        let mut previous = Vec::new();
        let mut current = Acting::Attending;
        for acting in [Acting::Thinking, Acting::Talking, Acting::Attending] {
            for _ in 0..45 {
                previous = frame(&mut milna, current, 33.0);
            }
            current = acting;
            // 変わった直後はほぼ同じ姿勢で、切り替え後は別の姿勢になる。
            let first = frame(&mut milna, acting, 1.0);
            let mut later = first.clone();
            for _ in 0..24 {
                later = frame(&mut milna, acting, 33.0);
            }
            let (start, end) = (difference(&previous, &first), difference(&previous, &later));
            assert!(start * 2 < end, "{acting:?}: {start}, {end}");
        }
    }

    #[test]
    fn a_conversation_faces_the_viewer_whether_or_not_milna_was_called() {
        let mut called = Milna::new(BACKGROUND, Attire::Home, Pastime::Free).unwrap();
        called.call();
        run(&mut called, Acting::Resting, 12.0);
        let mut opened = Milna::new(BACKGROUND, Attire::Home, Pastime::Free).unwrap();
        for milna in [&mut called, &mut opened] {
            run(milna, Acting::Attending, 2.0);
            // 同じ瞬間の姿勢で比べる。
            milna.choose_clip(Motion::Walk).unwrap();
            run(milna, Acting::Attending, 1.0);
        }
        let called = frame(&mut called, Acting::Attending, 0.0);
        let opened = frame(&mut opened, Acting::Attending, 0.0);
        assert!(difference(&called, &opened) < SIZE * SIZE / 50);
    }

    #[test]
    fn the_mouth_moves_only_while_talking_and_then_closes() {
        let mut milna = Milna::new(BACKGROUND, Attire::Home, Pastime::Free).unwrap();
        for acting in [Acting::Resting, Acting::Thinking, Acting::Attending] {
            for _ in 0..300 {
                milna.advance(acting, 33.0).unwrap();
                assert_eq!(milna.mouth, 0);
            }
        }
        let mut shapes = [false; MOUTHS];
        let mut gestures = Vec::new();
        for _ in 0..500 {
            milna.advance(Acting::Talking, 33.0).unwrap();
            shapes[milna.mouth] = true;
            if !gestures.contains(&milna.clip) {
                gestures.push(milna.clip);
            }
        }
        assert!(shapes[1..].iter().all(|&shown| shown));
        assert_eq!(gestures.len(), TALKING.len());
        milna.advance(Acting::Resting, 33.0).unwrap();
        assert_eq!(milna.mouth, 0);
    }
}
