use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering};
use std::thread::{self, JoinHandle};

use esp_idf_svc::sys::{ESP_ERR_NO_MEM, EspError, vTaskPrioritySet};
use rauna_app::audio::{self, LEVEL_SAMPLES, Recording, SAMPLE_RATE};

unsafe extern "C" {
    fn board_mic_open() -> i32;
    fn board_mic_read(samples: *mut i16, count: i32) -> i32;
    fn board_mic_close();
}

/// 1回に読む長さ（20 ms）。止める操作への反応もこの間隔になる。
const CHUNK: usize = SAMPLE_RATE / 50;
/// コーデックの立ち上がりで入る雑音を捨てる（200 ms）。
const SETTLE_CHUNKS: usize = 10;

#[derive(Default)]
struct Shared {
    stop: AtomicBool,
    samples: AtomicUsize,
    level: AtomicU8,
}

/// 録音中だけ存在する。破棄するとマイクを止め、渡していない音声も消す。
pub struct Mic {
    shared: Arc<Shared>,
    worker: Option<JoinHandle<Result<Recording, EspError>>>,
}

impl Mic {
    pub fn start() -> io::Result<Self> {
        let shared = Arc::new(Shared::default());
        let state = Arc::clone(&shared);
        // 受信箱と同じ理由で mpsc を使わず、録音はスレッドの戻り値で渡す。
        let worker = thread::Builder::new()
            .name("rauna-mic".into())
            .stack_size(8192)
            .spawn(move || {
                // 通信と違い、遅れると音が途切れる。
                unsafe { vTaskPrioritySet(std::ptr::null_mut(), 5) };
                record(&state)
            })?;
        Ok(Self {
            shared,
            worker: Some(worker),
        })
    }

    pub fn samples(&self) -> usize {
        self.shared.samples.load(Ordering::Acquire)
    }

    pub fn level(&self) -> u8 {
        self.shared.level.load(Ordering::Relaxed)
    }

    pub fn stop(&self) {
        self.shared.stop.store(true, Ordering::Relaxed);
    }

    /// 止めたとき、上限に達したとき、失敗したときに一度だけ結果を返す。
    pub fn poll(&mut self) -> Option<Result<Recording, EspError>> {
        if !self.worker.as_ref()?.is_finished() {
            return None;
        }
        let result = self.worker.take()?.join();
        Some(result.unwrap_or_else(|_| Err(EspError::from_infallible::<ESP_ERR_NO_MEM>())))
    }
}

impl Drop for Mic {
    fn drop(&mut self) {
        // 次の録音が I2S を開く前に、必ず閉じ終える。
        self.stop();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

struct Port;

impl Port {
    fn open() -> Result<Self, EspError> {
        EspError::convert(unsafe { board_mic_open() })?;
        Ok(Self)
    }

    fn read(&mut self, buffer: &mut [i16; CHUNK]) -> Result<(), EspError> {
        EspError::convert(unsafe { board_mic_read(buffer.as_mut_ptr(), CHUNK as i32) })
    }
}

impl Drop for Port {
    fn drop(&mut self) {
        unsafe { board_mic_close() };
    }
}

fn record(shared: &Shared) -> Result<Recording, EspError> {
    let mut recording = Recording::new().ok_or_else(EspError::from_infallible::<ESP_ERR_NO_MEM>)?;
    let mut buffer = Box::new([0; CHUNK]);
    let mut window = Vec::with_capacity(LEVEL_SAMPLES);
    let mut port = Port::open()?;
    for _ in 0..SETTLE_CHUNKS {
        if shared.stop.load(Ordering::Relaxed) {
            break;
        }
        port.read(&mut buffer)?;
    }
    while !recording.is_full() && !shared.stop.load(Ordering::Relaxed) {
        port.read(&mut buffer)?;
        recording.push(&*buffer);
        window.extend_from_slice(&*buffer);
        if window.len() >= LEVEL_SAMPLES {
            shared.level.store(audio::level(&window), Ordering::Relaxed);
            window.clear();
        }
        shared.samples.store(recording.samples(), Ordering::Release);
    }
    buffer.fill(0);
    window.fill(0);
    Ok(recording)
}
