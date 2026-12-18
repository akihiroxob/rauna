//! 起きているミルナの居場所・動き・表情・口を、振る舞いに合わせて選ぶ。

use std::f32::consts::PI;

use rauna_app::room::Acting;

use crate::{MILNA_HOME, Renderer, renderer_fade_to_clip, renderer_patch_texture};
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

/// 口の開きが一段変わる量。`mouths.bin` は0から始まる等間隔の段階を持つ。
const MOUTH_STEP: f32 = 0.14;
const FADE_MS: u32 = 280;
const REST_FADE_MS: u32 = 450;
/// 体の向き。0は部屋での斜めの向きで、増えるとこちらへ回る。
const FACING: f32 = 0.40;
const COMING: f32 = 0.25;
const LEAVING: f32 = COMING + PI;
const TURN_MS: f32 = 220.0;

const WALK_MS: f32 = 3400.0;
/// 呼ばれたあと、何もなければ奥へ戻るまでの時間。
const STAY_MS: f32 = 20_000.0;

/// モデルを描く正方形の一辺。
pub const SIZE: usize = 234;
/// 等倍のとき、正方形の中心から足元までの長さ。
const FOOT: f32 = 75.0;
/// 足元の位置と大きさ。奥と手前の間をまっすぐ歩く。
const FAR: [f32; 3] = [292.0, 338.0, 0.80];
const NEAR: [f32; 3] = [250.0, 402.0, 1.16];
/// 描画が止まっていた間の動きを、一度に飛ばさない。
const MAX_STEP_MS: f32 = 250.0;

const THINKING: &[Clip] = &[Clip::Thinking, Clip::Curious];
const TALKING: &[Clip] = &[Clip::Call, Clip::Curious, Clip::Happy, Clip::NoticeHello];
const GREETING: &[Clip] = &[Clip::NoticeHello, Clip::Wave, Clip::Happy];

#[derive(Clone, Copy, Debug, PartialEq)]
enum Stage {
    /// 奥で一人で過ごしている。
    Alone,
    Coming,
    Greeting,
    /// 手前で待っている。奥へ戻るまでの残り時間を持つ。
    Here(f32),
    Leaving,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Motion {
    Idle,
    Walk,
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
    /// 0が奥、1が手前。
    nearness: f32,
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
    pub fn new(background: u16) -> Result<Self, &'static str> {
        let mut model = Model::new(&MILNA_HOME.0);
        // ブロックは16バイト境界にあり、`renderer` より後まで動かずに残る。
        let mut renderer =
            unsafe { Renderer::open(model.0.as_mut_ptr().cast::<u8>(), MILNA_HOME.0.len(), SIZE) }?;
        renderer.frame_milna();
        renderer.set_background(background);
        // 距離は最初の描画で決まり、先に向きを変えると合わせ直されない。
        renderer.render(0.0, |_, _, _| {})?;
        Ok(Self {
            renderer,
            _model: model,
            stage: Stage::Alone,
            nearness: 0.0,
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

    /// 部屋に触れて呼ぶ。奥にいれば歩いてきて、手前にいれば応える。
    pub fn call(&mut self) {
        self.stage = match self.stage {
            Stage::Alone | Stage::Leaving => Stage::Coming,
            Stage::Here(_) => Stage::Greeting,
            stage => stage,
        };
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
            (_, Stage::Coming | Stage::Leaving) => Motion::Walk,
            (_, Stage::Greeting) => Motion::Greet,
            _ => Motion::Idle,
        };
        self.choose_clip(motion)?;
        self.draw_face()?;
        self.dt_ms = dt_ms;

        let [x, foot, scale] = std::array::from_fn(|i| FAR[i] + (NEAR[i] - FAR[i]) * self.nearness);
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
                self.nearness = 1.0;
                self.turn_to(FACING);
            }
            self.stage = Stage::Here(STAY_MS);
        }
        let direction = match self.stage {
            Stage::Alone => 0.0,
            Stage::Coming => COMING,
            Stage::Leaving => LEAVING,
            Stage::Greeting | Stage::Here(_) => FACING,
        };
        self.turn_to(self.turn + (direction - self.turn) * dt_ms / (dt_ms + TURN_MS));

        // 進む向きに体が向くまでは、その場で足踏みしながら回る。
        let step = (direction - self.turn).cos().max(0.0) * dt_ms / WALK_MS;
        match self.stage {
            Stage::Coming => {
                self.nearness = (self.nearness + step).min(1.0);
                if self.nearness == 1.0 {
                    self.stage = Stage::Greeting;
                }
            }
            Stage::Leaving => {
                self.nearness = (self.nearness - step).max(0.0);
                if self.nearness == 0.0 {
                    self.stage = Stage::Alone;
                }
            }
            Stage::Greeting if self.motion == Motion::Greet && self.clip_ends() => {
                self.stage = Stage::Here(STAY_MS);
            }
            Stage::Here(left) if acting == Acting::Resting => {
                self.stage = if left > dt_ms {
                    Stage::Here(left - dt_ms)
                } else {
                    Stage::Leaving
                };
            }
            Stage::Alone | Stage::Greeting | Stage::Here(_) => {}
        }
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
        let changed = motion != self.motion;
        let clips = match motion {
            Motion::Idle => &[Clip::Idle],
            Motion::Walk => &[Clip::Stroll],
            Motion::Greet => GREETING,
            Motion::Think => THINKING,
            Motion::Talk => TALKING,
        };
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
        let fade = if motion == Motion::Idle {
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
        let opening = match self.motion {
            Motion::Talk => talking_mouth(self.clock_ms / 1000.0),
            Motion::Greet => greeting_mouth(self.clip_ms / 1000.0),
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
    fn a_call_brings_milna_near_and_she_returns_when_left_alone() {
        let mut milna = Milna::new(BACKGROUND).unwrap();
        let far = height(&frame(&mut milna, Acting::Resting, 0.0));
        run(&mut milna, Acting::Resting, 30.0);
        assert_eq!(milna.stage, Stage::Alone);
        milna.call();
        run(&mut milna, Acting::Resting, 1.0);
        assert_eq!((milna.stage, milna.clip), (Stage::Coming, Clip::Stroll));
        run(&mut milna, Acting::Resting, 8.0);
        assert!(matches!(milna.stage, Stage::Here(_)));
        let near = height(&frame(&mut milna, Acting::Resting, 0.0));
        assert!(near * 4 > far * 5, "{far}, {near}");
        // もう一度触れると応えて、戻るまでの時間を数え直す。
        run(&mut milna, Acting::Resting, 10.0);
        milna.call();
        run(&mut milna, Acting::Resting, 0.1);
        assert_eq!(milna.motion, Motion::Greet);
        run(&mut milna, Acting::Resting, 15.0);
        assert!(matches!(milna.stage, Stage::Here(_)));
        run(&mut milna, Acting::Resting, 20.0);
        assert_eq!((milna.stage, milna.nearness), (Stage::Alone, 0.0));
        assert_eq!(height(&frame(&mut milna, Acting::Resting, 0.0)), far);
    }

    #[test]
    fn a_conversation_is_held_nearby_and_never_walks_off() {
        let mut milna = Milna::new(BACKGROUND).unwrap();
        for acting in [Acting::Thinking, Acting::Talking, Acting::Attending] {
            run(&mut milna, acting, 60.0);
            assert_eq!((milna.stage, milna.nearness), (Stage::Here(STAY_MS), 1.0));
        }
        run(&mut milna, Acting::Resting, 10.0);
        assert!(matches!(milna.stage, Stage::Here(_)));
    }

    #[test]
    fn behaviour_changes_fade_from_the_pose_on_screen() {
        let mut milna = Milna::new(BACKGROUND).unwrap();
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
        let mut called = Milna::new(BACKGROUND).unwrap();
        called.call();
        run(&mut called, Acting::Resting, 12.0);
        let mut opened = Milna::new(BACKGROUND).unwrap();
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
        let mut milna = Milna::new(BACKGROUND).unwrap();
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
