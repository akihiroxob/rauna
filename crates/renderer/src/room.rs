use std::ops::Range;

use rauna_app::{
    room::{self, Acting, Occupancy, RoomState},
    ui::Point,
};

use crate::{AlignedAsset, HEIGHT, Renderer, WIDTH, milna::Milna};

const COLOR_KEY: u16 = 0xf81f;
static MILNA_SLEEP: AlignedAsset<{ include_bytes!("../../../assets/room/MilnaSleep.a3d").len() }> =
    AlignedAsset(*include_bytes!("../../../assets/room/MilnaSleep.a3d"));

#[derive(Clone, Copy)]
struct Placement {
    x: usize,
    y: usize,
    size: usize,
}

const AWAKE: Placement = Placement {
    x: 135,
    y: 198,
    size: 234,
};
const ASLEEP: Placement = Placement {
    x: 19,
    y: 160,
    size: 138,
};

enum Model {
    Awake(Milna),
    Asleep(Renderer),
}

pub struct Room {
    day: Vec<u8>,
    night: Vec<u8>,
    frame: Vec<u8>,
    model: Option<(Occupancy, Model)>,
    state: Option<RoomState>,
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
        })
    }

    pub fn draw(
        &mut self,
        state: RoomState,
        acting: Acting,
        dt_ms: f32,
    ) -> Result<Range<usize>, &'static str> {
        let placement = match state.occupancy {
            Occupancy::Present => Some(AWAKE),
            Occupancy::Sleeping => Some(ASLEEP),
            Occupancy::Empty => None,
        };
        let changed = self.state != Some(state);
        let rows = if changed {
            0..HEIGHT
        } else if let Some(placement) = placement {
            placement.y..placement.y + placement.size
        } else {
            return Ok(0..0);
        };

        if self.model.as_ref().map(|(occupancy, _)| *occupancy)
            != placement.map(|_| state.occupancy)
        {
            // Each viewer owns tile buffers and ESP32 render workers.
            self.model = None;
            if let Some(placement) = placement {
                let model = if state.occupancy == Occupancy::Present {
                    Model::Awake(Milna::new(placement.size, COLOR_KEY)?)
                } else {
                    let mut model = Renderer::at_size(&MILNA_SLEEP.0, placement.size)?;
                    model.set_background(COLOR_KEY);
                    Model::Asleep(model)
                };
                self.model = Some((state.occupancy, model));
            }
        }
        let background = if state.night { &self.night } else { &self.day };
        let span = rows.start * WIDTH * 2..rows.end * WIDTH * 2;
        self.frame[span.clone()].copy_from_slice(&background[span]);
        if let (Some(placement), Some((_, model))) = (placement, self.model.as_mut()) {
            let frame = &mut self.frame;
            let output = |y: usize, _: usize, tile: &[u16]| {
                for (index, &pixel) in tile.iter().enumerate() {
                    let x = placement.x + index % placement.size;
                    let y = placement.y + y + index / placement.size;
                    if pixel != COLOR_KEY
                        && (Point {
                            x: x as i32,
                            y: y as i32,
                        })
                        .inside_display()
                    {
                        let offset = (y * WIDTH + x) * 2;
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
                Model::Awake(milna) => milna.render(acting, dt_ms, output)?,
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
