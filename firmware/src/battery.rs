use std::time::{Duration, Instant};

use esp_idf_svc::hal::adc::oneshot::config::{AdcChannelConfig, Calibration};
use esp_idf_svc::hal::adc::oneshot::{AdcChannelDriver, AdcDriver};
use esp_idf_svc::hal::adc::{ADC1, ADCCH3, ADCU1, attenuation};
use esp_idf_svc::hal::gpio::Gpio4;
use esp_idf_svc::sys::EspError;

const SAMPLE_INTERVAL: Duration = Duration::from_millis(250);
const WINDOW: usize = 8;
/// 充電で電圧が上がっていくかを、シリアルログで追えるようにする。
const REPORT_INTERVAL: Duration = Duration::from_secs(30);

pub struct Battery {
    channel: AdcChannelDriver<'static, ADCCH3<ADCU1>, AdcDriver<'static, ADCU1>>,
    samples: [u16; WINDOW],
    next_sample: Instant,
    index: usize,
    percent: Option<u8>,
    next_report: Instant,
}

impl Battery {
    pub fn new(adc: ADC1<'static>, pin: Gpio4<'static>) -> Result<Self, EspError> {
        let channel = AdcChannelDriver::new(
            AdcDriver::new(adc)?,
            pin,
            &AdcChannelConfig {
                attenuation: attenuation::DB_12,
                calibration: Calibration::Curve,
                ..Default::default()
            },
        )?;
        Ok(Self {
            channel,
            samples: [0; WINDOW],
            next_sample: Instant::now(),
            index: 0,
            percent: None,
            next_report: Instant::now(),
        })
    }

    pub fn update(&mut self, now: Instant) -> Option<u8> {
        if now >= self.next_sample {
            self.next_sample = now + SAMPLE_INTERVAL;
            // The schematic uses a 1:1 voltage divider between VBAT and GPIO4.
            self.samples[self.index] = self.channel.read().map_or(0, |mv| mv * 2);
            self.index = (self.index + 1) % WINDOW;
            if self.index == 0 {
                self.percent = estimate(self.samples);
                if now >= self.next_report {
                    self.next_report = now + REPORT_INTERVAL;
                    let mut sorted = self.samples;
                    sorted.sort_unstable();
                    println!(
                        "Battery: {} mV (range {}..{}), estimate {:?}",
                        sorted[WINDOW / 2],
                        sorted[0],
                        sorted[WINDOW - 1],
                        self.percent
                    );
                }
            }
        }
        self.percent
    }
}

fn estimate(mut samples: [u16; WINDOW]) -> Option<u8> {
    samples.sort_unstable();
    if samples[0] < 3000 || samples[WINDOW - 1] > 4250 || samples[WINDOW - 1] - samples[0] > 100 {
        return None;
    }
    // Coarse voltage-based estimate. The cell chemistry and operating load
    // affect the voltage curve, so report only in 5% steps.
    let mv = samples[WINDOW / 2];
    let steps = (mv.saturating_sub(3300) + 22) / 45;
    Some((steps.min(20) * 5) as u8)
}
