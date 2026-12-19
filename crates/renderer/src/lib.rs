use std::ffi::c_void;
use std::panic::{AssertUnwindSafe, catch_unwind, resume_unwind};
use std::ptr::NonNull;
use std::slice;

pub mod milna;
pub mod room;

pub const WIDTH: usize = 466;
pub const HEIGHT: usize = 466;
pub const TILE_ROWS: usize = 16;

#[repr(C, align(16))]
pub struct AlignedAsset<const N: usize>(pub [u8; N]);

static MILNA_HOME: AlignedAsset<{ include_bytes!("../../../assets/MilnaHome.a3d").len() }> =
    AlignedAsset(*include_bytes!("../../../assets/MilnaHome.a3d"));

type TileCallback = extern "C" fn(*mut c_void, *const u16, i32, i32);

unsafe extern "C" {
    fn renderer_create(model: *const u8, model_size: usize, viewport_size: i32) -> *mut c_void;
    fn renderer_render(
        handle: *mut c_void,
        dt_ms: f32,
        callback: TileCallback,
        user: *mut c_void,
    ) -> i32;
    fn renderer_select_clip(handle: *mut c_void, index: u32) -> i32;
    fn renderer_fade_to_clip(handle: *mut c_void, index: u32, fade_ms: u32) -> i32;
    fn renderer_patch_texture(
        handle: *mut c_void,
        x: usize,
        y: usize,
        width: usize,
        height: usize,
        pixels: *const u8,
    ) -> i32;
    fn renderer_orbit(handle: *mut c_void, yaw: f32, pitch: f32);
    fn renderer_turn_light(handle: *mut c_void, yaw: f32);
    fn renderer_zoom(handle: *mut c_void, ratio: f32);
    fn renderer_frame_model(handle: *mut c_void, margin: f32);
    fn renderer_set_background(handle: *mut c_void, rgb565: u16);
    fn renderer_destroy(handle: *mut c_void);
}

pub struct Renderer {
    handle: NonNull<c_void>,
    size: usize,
}

impl Renderer {
    pub fn milna_home() -> Result<Self, &'static str> {
        Self::milna_home_at_size(WIDTH)
    }

    fn milna_home_at_size(size: usize) -> Result<Self, &'static str> {
        let renderer = Self::at_size(&MILNA_HOME.0, size)?;
        renderer.frame_milna();
        Ok(renderer)
    }

    fn frame_milna(&self) {
        // Leave room for root motion in the walking clip on the circular display.
        unsafe { renderer_frame_model(self.handle.as_ptr(), 1.55) };
    }

    /// Opens an embedded A3D asset produced by the asset pipeline.
    /// The viewer borrows the asset bytes for its entire lifetime.
    pub fn new(model: &'static [u8]) -> Result<Self, &'static str> {
        Self::at_size(model, WIDTH)
    }

    fn at_size(model: &'static [u8], size: usize) -> Result<Self, &'static str> {
        if model.is_empty() || model.as_ptr().align_offset(16) != 0 {
            return Err("A3D asset must be nonempty and 16-byte aligned");
        }

        // The asset is static, aligned, and never written through this handle.
        unsafe { Self::open(model.as_ptr(), model.len(), size) }
    }

    /// The model must be 16-byte aligned and outlive the renderer.
    unsafe fn open(model: *const u8, len: usize, size: usize) -> Result<Self, &'static str> {
        let handle = unsafe { renderer_create(model, len, size as i32) };
        let handle = NonNull::new(handle).ok_or("Failed to open A3D asset")?;
        Ok(Self { handle, size })
    }

    /// Delivers full-width RGB565 rows in native byte order. A tile can only
    /// be borrowed until its callback returns. Tile callbacks are serialized
    /// and joined before this method returns, but can run on a render worker.
    pub fn render<F>(&mut self, dt_ms: f32, output: F) -> Result<(), &'static str>
    where
        F: FnMut(usize, usize, &[u16]) + Send,
    {
        struct Output<F> {
            draw: F,
            panic: Option<Box<dyn std::any::Any + Send>>,
            width: usize,
        }

        extern "C" fn tile<F>(user: *mut c_void, pixels: *const u16, y: i32, rows: i32)
        where
            F: FnMut(usize, usize, &[u16]) + Send,
        {
            // The bridge serializes access to the Send callback and checks
            // that each tile is non-null, full-width and in bounds.
            let output = unsafe { &mut *user.cast::<Output<F>>() };
            if output.panic.is_none() {
                let pixels = unsafe { slice::from_raw_parts(pixels, output.width * rows as usize) };
                output.panic = catch_unwind(AssertUnwindSafe(|| {
                    (output.draw)(y as usize, rows as usize, pixels);
                }))
                .err();
            }
        }

        let mut output = Output {
            draw: output,
            panic: None,
            width: self.size,
        };
        let result = unsafe {
            renderer_render(
                self.handle.as_ptr(),
                dt_ms,
                tile::<F>,
                (&mut output as *mut Output<F>).cast(),
            )
        };

        if let Some(panic) = output.panic {
            resume_unwind(panic);
        }
        if result == 0 {
            return Err("A3D returned an invalid tile");
        }
        Ok(())
    }

    pub fn select_clip(&mut self, index: u32) -> bool {
        unsafe { renderer_select_clip(self.handle.as_ptr(), index) != 0 }
    }

    pub fn orbit(&mut self, yaw: f32, pitch: f32) {
        unsafe { renderer_orbit(self.handle.as_ptr(), yaw, pitch) };
    }

    /// Keeps the light fixed to the view after orbiting by `yaw` in total.
    fn turn_light(&mut self, yaw: f32) {
        unsafe { renderer_turn_light(self.handle.as_ptr(), yaw) };
    }

    /// Multiplies the camera distance.
    fn zoom(&mut self, ratio: f32) {
        unsafe { renderer_zoom(self.handle.as_ptr(), ratio) };
    }

    pub fn set_background(&mut self, rgb565: u16) {
        unsafe { renderer_set_background(self.handle.as_ptr(), rgb565) };
    }
}

impl Drop for Renderer {
    fn drop(&mut self) {
        unsafe { renderer_destroy(self.handle.as_ptr()) };
    }
}
