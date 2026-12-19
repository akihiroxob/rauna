#include "driver/i2c_master.h"
#include "driver/i2s_std.h"
#include "esp_check.h"
#include "esp_codec_dev.h"
#include "esp_codec_dev_defaults.h"
#include <stdint.h>

// The onboard analog microphone feeds the ES8311, which shares I2C port 0 with the touch panel.
#define I2C_PORT 0
#define SAMPLE_RATE 16000
#define MIC_GAIN_DB 24.0f

static const char *TAG = "board_mic";

static i2s_chan_handle_t rx;
static const audio_codec_data_if_t *data_if;
static const audio_codec_ctrl_if_t *ctrl_if;
static const audio_codec_gpio_if_t *gpio_if;
static const audio_codec_if_t *codec_if;
static esp_codec_dev_handle_t device;

// Releases whatever was created, so it also cleans up after a partial open.
void board_mic_close(void) {
    if (device) {
        esp_codec_dev_close(device);
        esp_codec_dev_delete(device);
        device = NULL;
    }
    if (codec_if) {
        audio_codec_delete_codec_if(codec_if);
        codec_if = NULL;
    }
    if (ctrl_if) {
        audio_codec_delete_ctrl_if(ctrl_if);
        ctrl_if = NULL;
    }
    if (gpio_if) {
        audio_codec_delete_gpio_if(gpio_if);
        gpio_if = NULL;
    }
    if (data_if) {
        audio_codec_delete_data_if(data_if);
        data_if = NULL;
    }
    if (rx) {
        i2s_del_channel(rx);
        rx = NULL;
    }
}

static esp_err_t open_mic(void) {
    i2c_master_bus_handle_t bus = NULL;
    ESP_RETURN_ON_ERROR(i2c_master_get_bus_handle(I2C_PORT, &bus), TAG, "I2C bus is not ready");

    i2s_chan_config_t channel = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    ESP_RETURN_ON_ERROR(i2s_new_channel(&channel, NULL, &rx), TAG, "I2S channel failed");
    i2s_std_config_t config = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(SAMPLE_RATE),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO),
        .gpio_cfg = {
            .mclk = GPIO_NUM_38,
            .bclk = GPIO_NUM_39,
            .ws = GPIO_NUM_41,
            .dout = I2S_GPIO_UNUSED,
            .din = GPIO_NUM_40,
        },
    };
    ESP_RETURN_ON_ERROR(i2s_channel_init_std_mode(rx, &config), TAG, "I2S setup failed");

    audio_codec_i2s_cfg_t i2s = {.port = I2S_NUM_0, .rx_handle = rx};
    data_if = audio_codec_new_i2s_data(&i2s);
    audio_codec_i2c_cfg_t i2c = {
        .port = I2C_PORT,
        .addr = ES8311_CODEC_DEFAULT_ADDR,
        .bus_handle = bus,
    };
    ctrl_if = audio_codec_new_i2c_ctrl(&i2c);
    gpio_if = audio_codec_new_gpio();
    ESP_RETURN_ON_FALSE(data_if && ctrl_if && gpio_if, ESP_ERR_NO_MEM, TAG, "Codec interface failed");

    // The speaker amplifier stays off: its control pin is pulled down on the board.
    es8311_codec_cfg_t codec = {
        .ctrl_if = ctrl_if,
        .gpio_if = gpio_if,
        .codec_mode = ESP_CODEC_DEV_WORK_MODE_ADC,
        .pa_pin = -1,
        .use_mclk = true,
        .no_dac_ref = true,
    };
    codec_if = es8311_codec_new(&codec);
    ESP_RETURN_ON_FALSE(codec_if, ESP_ERR_NOT_FOUND, TAG, "ES8311 did not respond");
    esp_codec_dev_cfg_t dev = {
        .dev_type = ESP_CODEC_DEV_TYPE_IN,
        .codec_if = codec_if,
        .data_if = data_if,
    };
    device = esp_codec_dev_new(&dev);
    ESP_RETURN_ON_FALSE(device, ESP_ERR_NO_MEM, TAG, "Codec device failed");

    // esp_codec_dev receives only the left slot when one channel is requested.
    esp_codec_dev_sample_info_t format = {
        .bits_per_sample = 16,
        .channel = 1,
        .sample_rate = SAMPLE_RATE,
    };
    ESP_RETURN_ON_FALSE(
        esp_codec_dev_open(device, &format) == ESP_CODEC_DEV_OK, ESP_FAIL, TAG, "Codec open failed"
    );
    ESP_RETURN_ON_FALSE(
        esp_codec_dev_set_in_gain(device, MIC_GAIN_DB) == ESP_CODEC_DEV_OK, ESP_FAIL, TAG, "Gain failed"
    );
    return ESP_OK;
}

esp_err_t board_mic_open(void) {
    esp_err_t result = open_mic();
    if (result != ESP_OK) {
        board_mic_close();
    }
    return result;
}

// Blocks until `count` mono samples have been received.
esp_err_t board_mic_read(int16_t *samples, int count) {
    const int bytes = count * sizeof(int16_t);
    return esp_codec_dev_read(device, samples, bytes) == ESP_CODEC_DEV_OK ? ESP_OK : ESP_FAIL;
}
