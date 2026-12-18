//! 起きているミルナの動き・表情・口を、振る舞いに合わせて選ぶ。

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
/// 会話中にこちらへ向き直る角度。部屋では斜めを向いている。
const TURN: f32 = 0.40;
const TURN_PER_MS: f32 = TURN / 500.0;
/// 描画が止まっていた間の動きを、一度に飛ばさない。
const MAX_STEP_MS: f32 = 250.0;

const THINKING: &[Clip] = &[Clip::Thinking, Clip::Curious];
const TALKING: &[Clip] = &[Clip::Call, Clip::Curious, Clip::Happy, Clip::NoticeHello];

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
    acting: Acting,
    clip: Clip,
    clip_ms: f32,
    clock_ms: f32,
    gesture: usize,
    face: Face,
    mouth: usize,
    /// 0が部屋での向き、`TURN` がこちら向き。
    turn: f32,
}

impl Milna {
    pub fn new(size: usize, background: u16) -> Result<Self, &'static str> {
        let mut model = Model::new(&MILNA_HOME.0);
        // ブロックは16バイト境界にあり、`renderer` より後まで動かずに残る。
        let mut renderer =
            unsafe { Renderer::open(model.0.as_mut_ptr().cast::<u8>(), MILNA_HOME.0.len(), size) }?;
        renderer.frame_milna();
        renderer.set_background(background);
        // 距離は最初の描画で決まり、先に向きを変えると合わせ直されない。
        renderer.render(0.0, |_, _, _| {})?;
        Ok(Self {
            renderer,
            _model: model,
            acting: Acting::Resting,
            clip: Clip::Idle,
            clip_ms: 0.0,
            clock_ms: 0.0,
            gesture: 0,
            face: Face::Neutral,
            mouth: 0,
            turn: 0.0,
        })
    }

    pub fn render<F>(&mut self, acting: Acting, dt_ms: f32, output: F) -> Result<(), &'static str>
    where
        F: FnMut(usize, usize, &[u16]) + Send,
    {
        let dt_ms = dt_ms.min(MAX_STEP_MS);
        self.clock_ms += dt_ms;
        self.clip_ms += dt_ms;
        self.choose_clip(acting)?;
        self.face_viewer(dt_ms);
        self.draw_face()?;
        self.renderer.render(dt_ms, output)
    }

    fn face_viewer(&mut self, dt_ms: f32) {
        let step = TURN_PER_MS * dt_ms;
        let turn = if self.acting == Acting::Resting {
            self.turn - step
        } else {
            self.turn + step
        }
        .clamp(0.0, TURN);
        self.renderer.orbit(self.turn - turn, 0.0);
        self.turn = turn;
    }

    fn choose_clip(&mut self, acting: Acting) -> Result<(), &'static str> {
        let changed = acting != self.acting;
        let duration = CLIPS[self.clip as usize].0;
        let clips = match acting {
            Acting::Resting | Acting::Attending if !changed => {
                self.clip_ms %= duration;
                return Ok(());
            }
            Acting::Resting | Acting::Attending => &[Clip::Idle],
            Acting::Thinking => THINKING,
            Acting::Talking => TALKING,
        };
        // 動きが終わる前に次へ移り、止まって見えないようにする。
        if !changed && self.clip_ms < duration - FADE_MS as f32 {
            return Ok(());
        }
        if changed && acting == Acting::Thinking {
            self.gesture = 0;
        }
        self.acting = acting;
        self.clip = clips[self.gesture % clips.len()];
        self.gesture += 1;
        self.clip_ms = 0.0;
        // 小数の定数から選ぶと Xtensa のコンパイラーが失敗するので、整数で渡す。
        let fade = if self.clip == Clip::Idle {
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
        let mouth = if self.acting == Acting::Talking {
            (mouth_opening(self.clock_ms / 1000.0) / MOUTH_STEP).round() as usize
        } else {
            0
        }
        .min(MOUTHS - 1);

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
fn mouth_opening(seconds: f32) -> f32 {
    let wave = (seconds * 9.0 + 0.35 * (seconds * 3.0).sin()).sin().abs();
    0.10 + 0.60 * wave.powf(1.6)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: usize = 234;

    fn frame(milna: &mut Milna, acting: Acting, dt_ms: f32) -> Vec<u16> {
        let mut pixels = vec![0; SIZE * SIZE];
        milna
            .render(acting, dt_ms, |y, rows, tile| {
                pixels[y * SIZE..(y + rows) * SIZE].copy_from_slice(tile);
            })
            .unwrap();
        pixels
    }

    fn difference(a: &[u16], b: &[u16]) -> usize {
        a.iter().zip(b).filter(|(a, b)| a != b).count()
    }

    #[test]
    fn behaviour_changes_fade_from_the_pose_on_screen() {
        let mut milna = Milna::new(SIZE, 0xf81f).unwrap();
        let mut previous = frame(&mut milna, Acting::Resting, 0.0);
        let changes = [Acting::Thinking, Acting::Talking, Acting::Resting];
        for acting in changes {
            for _ in 0..45 {
                let current = milna.acting;
                previous = frame(&mut milna, current, 33.0);
            }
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
    fn turning_to_the_viewer_keeps_milnas_size() {
        let height = |acting| {
            let mut milna = Milna::new(SIZE, 0xf81f).unwrap();
            let mut pixels = Vec::new();
            for _ in 0..30 {
                pixels = frame(&mut milna, acting, 33.0);
            }
            let rows = pixels.chunks(SIZE);
            rows.filter(|row| row.iter().any(|&pixel| pixel != 0xf81f))
                .count()
        };
        let (away, facing) = (height(Acting::Resting), height(Acting::Attending));
        assert!(away.abs_diff(facing) < 8, "{away}, {facing}");
    }

    #[test]
    fn the_mouth_moves_only_while_talking_and_then_closes() {
        let mut milna = Milna::new(SIZE, 0xf81f).unwrap();
        for acting in [Acting::Resting, Acting::Thinking, Acting::Attending] {
            for _ in 0..300 {
                frame(&mut milna, acting, 33.0);
                assert_eq!(milna.mouth, 0);
            }
        }
        let mut shapes = [false; MOUTHS];
        let mut gestures = Vec::new();
        for _ in 0..500 {
            frame(&mut milna, Acting::Talking, 33.0);
            shapes[milna.mouth] = true;
            if !gestures.contains(&milna.clip) {
                gestures.push(milna.clip);
            }
        }
        assert!(shapes[1..].iter().all(|&shown| shown));
        assert_eq!(gestures.len(), TALKING.len());
        frame(&mut milna, Acting::Resting, 33.0);
        assert_eq!(milna.mouth, 0);
    }
}
