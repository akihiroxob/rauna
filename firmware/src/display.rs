use esp_idf_svc::sys::EspError;
use rauna_app::inbox::bitmap::{ENVELOPE_COLUMNS, ENVELOPE_ROWS, envelope_pixel};
use rauna_app::talk::art::{MIC_COLUMNS, MIC_ROWS, mic_pixel};
use rauna_app::ui::DISPLAY_SIZE;
use rauna_renderer::{HEIGHT, TILE_ROWS, WIDTH};
use std::ops::Range;

unsafe extern "C" {
    fn board_display_init();
    fn board_display_set_brightness(percent: u8) -> i32;
    fn board_display_sleep() -> i32;
    fn board_display_draw_rows(y: i32, rows: i32, pixels: *const u16, clockwise: bool);
}

/// 筐体に組み込んだ向きに合わせて、画面を 90 度回して表示する。
/// `true` は時計回り、`false` は反時計回り。タッチ座標も同じ向きで戻す。
const ROTATE_CLOCKWISE: bool = true;

/// タッチパネルが返すパネル上の座標を、画面上の座標に戻す。
pub fn panel_to_screen(x: usize, y: usize) -> (usize, usize) {
    if ROTATE_CLOCKWISE {
        (y, HEIGHT - 1 - x)
    } else {
        (WIDTH - 1 - y, x)
    }
}

pub struct Display;

/// 部屋の描画に重ねるもの。
#[derive(Clone, Copy)]
pub enum Overlay<'a> {
    None,
    Room { unread: bool, mic: bool },
    Talk(&'a [u8]),
}

impl Display {
    pub fn new() -> Self {
        unsafe { board_display_init() };
        Self
    }

    pub fn set_brightness(&mut self, percent: u8) -> Result<(), EspError> {
        EspError::convert(unsafe { board_display_set_brightness(percent) })
    }

    /// 画面を消す。次に `new` で初期化するまで、何も描けない。
    pub fn sleep(&mut self) -> Result<(), EspError> {
        EspError::convert(unsafe { board_display_sleep() })
    }

    pub fn draw_preview_rows(&mut self, data: &[u8], rows: Range<usize>) {
        self.draw_room_rows(data, rows, Overlay::None);
    }

    pub fn draw_room_rows(&mut self, data: &[u8], rows: Range<usize>, overlay: Overlay) {
        let mut tile = vec![0; WIDTH * TILE_ROWS];
        let region = &data[rows.start * WIDTH * 2..rows.end * WIDTH * 2];
        let region_start = rows.start;
        for (index, bytes) in region.chunks(WIDTH * TILE_ROWS * 2).enumerate() {
            let rows = bytes.len() / (WIDTH * 2);
            let pixels = &mut tile[..WIDTH * rows];
            for (pixel, &raw) in pixels.iter_mut().zip(bytes.as_chunks::<2>().0) {
                *pixel = u16::from_le_bytes(raw);
            }
            let top = region_start + index * TILE_ROWS;
            let mut put = |columns: Range<usize>,
                           lines: Range<usize>,
                           color: &dyn Fn(usize, usize) -> Option<u16>| {
                for y in lines.start.max(top)..lines.end.min(top + rows) {
                    for x in columns.clone() {
                        if let Some(color) = color(x, y) {
                            pixels[(y - top) * WIDTH + x] = color;
                        }
                    }
                }
            };
            match overlay {
                Overlay::None => {}
                Overlay::Room { unread, mic } => {
                    if unread {
                        put(ENVELOPE_COLUMNS, ENVELOPE_ROWS, &envelope_pixel);
                    }
                    if mic {
                        put(MIC_COLUMNS, MIC_ROWS, &mic_pixel);
                    }
                }
                Overlay::Talk(frame) => put(0..WIDTH, 0..HEIGHT, &|x, y| {
                    rauna_app::talk::overlay_pixel(frame, x, y)
                }),
            }
            self.draw_rows(top, rows, pixels);
        }
    }

    pub fn draw_changed_rows(&mut self, previous: &[u8], next: &[u8]) {
        // The panel's even-aligned windows allow updating rows in pairs.
        const PAIR_BYTES: usize = WIDTH * 4;
        let mut start = None;
        for (pair, (old, new)) in previous
            .as_chunks::<PAIR_BYTES>()
            .0
            .iter()
            .zip(next.as_chunks::<PAIR_BYTES>().0)
            .enumerate()
        {
            if old != new {
                start.get_or_insert(pair * 2);
            } else if let Some(first) = start.take() {
                self.draw_preview_rows(next, first..pair * 2);
            }
        }
        if let Some(first) = start {
            self.draw_preview_rows(next, first..HEIGHT);
        }
    }

    pub fn draw_rows(&mut self, y: usize, rows: usize, pixels: &[u16]) {
        assert!(rows > 0 && rows <= TILE_ROWS);
        assert!(y <= HEIGHT - rows);
        assert_eq!(pixels.len(), WIDTH * rows);
        // 回転は C 側で、DMA 用の領域へ直接書きながら行う。
        unsafe {
            board_display_draw_rows(y as i32, rows as i32, pixels.as_ptr(), ROTATE_CLOCKWISE)
        };
    }
}

const _: () = assert!(WIDTH == DISPLAY_SIZE as usize && HEIGHT == DISPLAY_SIZE as usize);
