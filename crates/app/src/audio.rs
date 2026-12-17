//! マイクで録った音声の形式。実機と Mac で同じ上限と WAV を使う。

pub const SAMPLE_RATE: usize = 16_000;
pub const MAX_SECONDS: usize = 15;
pub const MAX_SAMPLES: usize = SAMPLE_RATE * MAX_SECONDS;
/// 画面の波形を1本進める間隔（100 ms）。
pub const LEVEL_SAMPLES: usize = SAMPLE_RATE / 10;
const HEADER: usize = 44;

/// 16 kHz・16 bit・モノラルの WAV。保存先はメモリーだけで、捨てるときに中身を消す。
pub struct Recording {
    wav: Vec<u8>,
}

impl Recording {
    /// 録音中に再確保しないよう、上限の長さを先に確保する。
    pub fn new() -> Option<Self> {
        let mut wav = Vec::new();
        wav.try_reserve_exact(HEADER + MAX_SAMPLES * 2).ok()?;
        wav.resize(HEADER, 0);
        Some(Self { wav })
    }

    pub fn samples(&self) -> usize {
        (self.wav.len() - HEADER) / 2
    }

    pub fn is_full(&self) -> bool {
        self.samples() >= MAX_SAMPLES
    }

    /// 上限を超えた分は捨てる。
    pub fn push(&mut self, samples: &[i16]) {
        let room = MAX_SAMPLES - self.samples();
        for sample in &samples[..samples.len().min(room)] {
            self.wav.extend_from_slice(&sample.to_le_bytes());
        }
    }

    pub fn wav(&mut self) -> &[u8] {
        let data = (self.wav.len() - HEADER) as u32;
        let rate = SAMPLE_RATE as u32;
        let header = &mut self.wav[..HEADER];
        header[..4].copy_from_slice(b"RIFF");
        header[4..8].copy_from_slice(&(data + HEADER as u32 - 8).to_le_bytes());
        header[8..16].copy_from_slice(b"WAVEfmt ");
        header[16..20].copy_from_slice(&16u32.to_le_bytes());
        header[20..22].copy_from_slice(&1u16.to_le_bytes());
        header[22..24].copy_from_slice(&1u16.to_le_bytes());
        header[24..28].copy_from_slice(&rate.to_le_bytes());
        header[28..32].copy_from_slice(&(rate * 2).to_le_bytes());
        header[32..34].copy_from_slice(&2u16.to_le_bytes());
        header[34..36].copy_from_slice(&16u16.to_le_bytes());
        header[36..40].copy_from_slice(b"data");
        header[40..44].copy_from_slice(&data.to_le_bytes());
        &self.wav
    }
}

impl Drop for Recording {
    fn drop(&mut self) {
        self.wav.fill(0);
        // 使われない書き込みとして最適化で消されないようにする。
        std::hint::black_box(&self.wav);
    }
}

/// 波形の高さに使う音量（0〜100）。-55 dBFS を0、-10 dBFS を100とする。
pub fn level(samples: &[i16]) -> u8 {
    if samples.is_empty() {
        return 0;
    }
    // マイクの直流成分を除いてから実効値を求める。
    let count = samples.len() as f32;
    let mean = samples.iter().map(|&s| f32::from(s)).sum::<f32>() / count;
    let power = samples
        .iter()
        .map(|&s| (f32::from(s) - mean).powi(2))
        .sum::<f32>()
        / count;
    let db = 10.0 * (power / (32768.0 * 32768.0)).max(1e-12).log10();
    ((db + 55.0) / 45.0 * 100.0).clamp(0.0, 100.0) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_recording_matches_the_upload_limit_and_drops_the_excess() {
        let mut recording = Recording::new().unwrap();
        recording.push(&vec![1; MAX_SAMPLES - 1]);
        assert!(!recording.is_full());
        recording.push(&[2, 3, 4]);
        assert!(recording.is_full());
        let wav = recording.wav();
        assert_eq!(wav.len(), 480_044);
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(wav[4..8], 480_036u32.to_le_bytes());
        assert_eq!(wav[24..28], 16_000u32.to_le_bytes());
        assert_eq!(wav[40..44], 480_000u32.to_le_bytes());
        assert_eq!(wav[480_042..], 2i16.to_le_bytes());
    }

    #[test]
    fn level_ignores_constant_offset_and_grows_with_volume() {
        let tone = |amplitude: i16| {
            (0..1600)
                .map(|i| 500 + if i % 2 == 0 { amplitude } else { -amplitude })
                .collect::<Vec<_>>()
        };
        assert_eq!(level(&[]), 0);
        assert_eq!(level(&[500; 1600]), 0);
        assert!(level(&tone(300)) < level(&tone(3000)));
        assert_eq!(level(&tone(20000)), 100);
    }
}
