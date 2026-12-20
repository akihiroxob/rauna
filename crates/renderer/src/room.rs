use std::ops::Range;

use rauna_app::{
    room::{self, Acting, Attire, Occupancy, RoomState},
    ui::Point,
};

use crate::{
    AlignedAsset, HEIGHT, Renderer, WIDTH,
    milna::{self, Milna},
};

const COLOR_KEY: u16 = 0xf81f;
static MILNA_SLEEP: AlignedAsset<{ include_bytes!("../../../assets/room/MilnaSleep.a3d").len() }> =
    AlignedAsset(*include_bytes!("../../../assets/room/MilnaSleep.a3d"));

/// 寝ているミルナを描く正方形の左上と一辺。
const ASLEEP: (i32, i32) = (19, 160);
const ASLEEP_SIZE: usize = 138;

enum Model {
    Awake(Box<Milna>),
    Asleep(Renderer),
}

pub struct Room {
    day: Vec<u8>,
    night: Vec<u8>,
    frame: Vec<u8>,
    model: Option<(Occupancy, Attire, Model)>,
    state: Option<RoomState>,
    /// 前回ミルナを描いた行。動いたあとに背景へ戻す。
    drawn: Range<usize>,
}

impl Room {
    pub fn new() -> Result<Self, &'static str> {
        let day = room::preview_background()?;
        let night = day
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|&pixel| night_color(u16::from_le_bytes(pixel)).to_le_bytes())
            .collect();
        let frame = day.clone();
        Ok(Self {
            day,
            night,
            frame,
            model: None,
            state: None,
            drawn: 0..0,
        })
    }

    /// 部屋に触れて、起きているミルナを呼ぶ。
    pub fn call(&mut self) {
        if let Some((_, _, Model::Awake(milna))) = &mut self.model {
            milna.call();
        }
    }

    /// 部屋にいるミルナが、初めてこちらに気づく。
    pub fn notice(&mut self) {
        if let Some((_, _, Model::Awake(milna))) = &mut self.model {
            milna.notice();
        }
    }

    /// 呼ばれたミルナが手前に来て、挨拶を終えているか。
    pub fn is_here(&self) -> bool {
        matches!(&self.model, Some((_, _, Model::Awake(milna))) if milna.is_here())
    }

    pub fn draw(
        &mut self,
        state: RoomState,
        acting: Acting,
        dt_ms: f32,
    ) -> Result<Range<usize>, &'static str> {
        let shown =
            (state.occupancy != Occupancy::Empty).then_some((state.occupancy, state.attire));
        if self
            .model
            .as_ref()
            .map(|&(occupancy, attire, _)| (occupancy, attire))
            != shown
        {
            // Each viewer owns tile buffers and ESP32 render workers.
            self.model = None;
            let model = match state.occupancy {
                Occupancy::Present => Some(Model::Awake(Box::new(Milna::new(
                    COLOR_KEY,
                    state.attire,
                    state.pastime,
                )?))),
                Occupancy::Sleeping => {
                    let mut model = Renderer::at_size(&MILNA_SLEEP.0, ASLEEP_SIZE)?;
                    model.set_background(COLOR_KEY);
                    Some(Model::Asleep(model))
                }
                Occupancy::Empty => None,
            };
            self.model = model.map(|model| (state.occupancy, state.attire, model));
        }
        let ((left, top), size) = match &mut self.model {
            Some((_, _, Model::Awake(milna))) => {
                milna.follow(state.pastime);
                (milna.advance(acting, dt_ms)?, milna::SIZE)
            }
            Some((_, _, Model::Asleep(_))) => (ASLEEP, ASLEEP_SIZE),
            None => ((0, 0), 0),
        };
        let row = |y: i32| y.clamp(0, HEIGHT as i32) as usize;
        let drawn = row(top)..row(top + size as i32);
        let previous = std::mem::replace(&mut self.drawn, drawn.clone());
        let rows = if self.state != Some(state) {
            0..HEIGHT
        } else {
            drawn.start.min(previous.start)..drawn.end.max(previous.end)
        };
        let background = if state.night { &self.night } else { &self.day };
        let span = rows.start * WIDTH * 2..rows.end * WIDTH * 2;
        self.frame[span.clone()].copy_from_slice(&background[span]);
        if let Some((_, _, model)) = &mut self.model {
            let frame = &mut self.frame;
            let output = |y: usize, _: usize, tile: &[u16]| {
                for (index, &pixel) in tile.iter().enumerate() {
                    let x = left + (index % size) as i32;
                    let y = top + (y + index / size) as i32;
                    if pixel != COLOR_KEY && (Point { x, y }).inside_display() {
                        let offset = (y as usize * WIDTH + x as usize) * 2;
                        let color = if state.night {
                            night_color(pixel)
                        } else {
                            pixel
                        };
                        frame[offset..offset + 2].copy_from_slice(&color.to_le_bytes());
                    }
                }
            };
            match model {
                Model::Awake(milna) => milna.render(output)?,
                Model::Asleep(model) => model.render(dt_ms, output)?,
            }
        }
        self.state = Some(state);
        Ok(rows)
    }

    pub fn frame(&self) -> &[u8] {
        &self.frame
    }
}

fn night_color(color: u16) -> u16 {
    let r = (color >> 11) * 45 / 100;
    let g = ((color >> 5) & 63) * 51 / 100;
    let b = (color & 31) * 68 / 100;
    (r << 11) | (g << 5) | b
}
