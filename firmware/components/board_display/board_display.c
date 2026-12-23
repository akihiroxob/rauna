
#include "driver/spi_master.h"
#include "esp_attr.h"
#include "esp_err.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_panel_vendor.h"
#include "esp_lcd_sh8601.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include <stdbool.h>
#include <stdint.h>

#define WIDTH 466
#define HEIGHT 466
#define ROWS 16

static esp_lcd_panel_handle_t panel;
static esp_lcd_panel_io_handle_t io;
static SemaphoreHandle_t transfer_done;

DMA_ATTR static uint16_t dma_buffer[WIDTH * ROWS];

static const sh8601_lcd_init_cmd_t init_cmds[] = {
    {0xFE, (uint8_t[]){0x00}, 1, 0},
    {0xC4, (uint8_t[]){0x80}, 1, 0},
    {0x3A, (uint8_t[]){0x55}, 1, 0},
    {0x35, (uint8_t[]){0x00}, 1, 0},
    {0x53, (uint8_t[]){0x20}, 1, 0},
    {0x51, (uint8_t[]){0xFF}, 1, 0},
    {0x63, (uint8_t[]){0xFF}, 1, 0},
    {0x2A, (uint8_t[]){0x00, 0x06, 0x01, 0xD7}, 4, 0},
    {0x2B, (uint8_t[]){0x00, 0x00, 0x01, 0xD1}, 4, 0},
    {0x11, NULL, 0, 100},
    {0x29, NULL, 0, 0},
};

static bool IRAM_ATTR on_transfer_done(
    esp_lcd_panel_io_handle_t panel_io,
    esp_lcd_panel_io_event_data_t *event,
    void *ctx
) {
    BaseType_t woken = pdFALSE;

    xSemaphoreGiveFromISR(transfer_done, &woken);

    return woken == pdTRUE;
}

void board_display_init(void) {
    transfer_done = xSemaphoreCreateBinary();

    ESP_ERROR_CHECK(
        transfer_done ? ESP_OK : ESP_ERR_NO_MEM
    );

    spi_bus_config_t bus = {
        .sclk_io_num = 11,
        .data0_io_num = 12,
        .data1_io_num = 13,
        .data2_io_num = 14,
        .data3_io_num = 15,
        .max_transfer_sz = WIDTH * ROWS * 2,
    };

    ESP_ERROR_CHECK(
        spi_bus_initialize(
            SPI2_HOST, &bus, SPI_DMA_CH_AUTO
        )
    );

    esp_lcd_panel_io_spi_config_t io_config = {
        .cs_gpio_num = 10,
        .dc_gpio_num = -1,
        .spi_mode = 0,
        .pclk_hz = 40 * 1000 * 1000,
        .trans_queue_depth = 1,
        .on_color_trans_done = on_transfer_done,
        .lcd_cmd_bits = 32,
        .lcd_param_bits = 8,
        .flags.quad_mode = true,
    };

    ESP_ERROR_CHECK(
        esp_lcd_new_panel_io_spi(
            (esp_lcd_spi_bus_handle_t)SPI2_HOST,
            &io_config,
            &io
        )
    );

    sh8601_vendor_config_t vendor = {
        .init_cmds = init_cmds,
        .init_cmds_size =
            sizeof(init_cmds) / sizeof(init_cmds[0]),
        .flags.use_qspi_interface = true,
    };

    esp_lcd_panel_dev_config_t config = {
        .reset_gpio_num = 8,
        .rgb_ele_order = LCD_RGB_ELEMENT_ORDER_RGB,
        .bits_per_pixel = 16,
        .vendor_config = &vendor,
    };

    ESP_ERROR_CHECK(
        esp_lcd_new_panel_sh8601(io, &config, &panel)
    );

    ESP_ERROR_CHECK(esp_lcd_panel_reset(panel));
    ESP_ERROR_CHECK(esp_lcd_panel_init(panel));

    uint8_t rotation = 0xC0;

    ESP_ERROR_CHECK(
        esp_lcd_panel_io_tx_param(
            io, 0x02003600, &rotation, 1
        )
    );
}

esp_err_t board_display_set_brightness(uint8_t percent) {
    // The Waveshare panel uses the one-byte WRDISBV command from its initialization table.
    const uint8_t level = (percent * 255 + 50) / 100;
    return esp_lcd_panel_io_tx_param(io, 0x02005100, &level, sizeof(level));
}

esp_err_t board_display_sleep(void) {
    esp_err_t error = esp_lcd_panel_io_tx_param(io, 0x02002800, NULL, 0);

    if (error == ESP_OK) {
        error = esp_lcd_panel_io_tx_param(io, 0x02001000, NULL, 0);
    }

    // The panel needs time to shut down its supplies after SLPIN.
    vTaskDelay(pdMS_TO_TICKS(120));

    return error;
}

// Draws screen rows rotated by a quarter turn. On the panel they become a
// strip of whole columns. Rotating straight into the DMA buffer avoids a second
// buffer in internal RAM, which the microphone and TLS also need.
void board_display_draw_rows(
    int y,
    int rows,
    const uint16_t *pixels,
    bool clockwise
) {
    ESP_ERROR_CHECK(
        (y >= 0 &&
         rows > 0 &&
         rows <= ROWS &&
         y + rows <= HEIGHT &&
         pixels != NULL)
        ? ESP_OK : ESP_ERR_INVALID_ARG
    );

    // Clockwise: screen (x, y) is panel (HEIGHT - 1 - y, x).
    // Counterclockwise: screen (x, y) is panel (y, WIDTH - 1 - x).
    const int x = clockwise ? HEIGHT - y - rows : y;

    // The SH8601 expects each RGB565 pixel high byte first over SPI.
    for (int row = 0; row < rows; ++row) {
        const uint16_t *line = pixels + row * WIDTH;
        const int column = clockwise ? rows - 1 - row : row;
        for (int i = 0; i < WIDTH; ++i) {
            const int panel_y = clockwise ? i : WIDTH - 1 - i;
            dma_buffer[panel_y * rows + column] = __builtin_bswap16(line[i]);
        }
    }

    ESP_ERROR_CHECK(
        esp_lcd_panel_draw_bitmap(
            panel,
            x + 6,
            0,
            x + rows + 6,
            HEIGHT,
            dma_buffer
        )
    );

    ESP_ERROR_CHECK(
        xSemaphoreTake(
            transfer_done,
            pdMS_TO_TICKS(1000)
        ) == pdTRUE
        ? ESP_OK : ESP_ERR_TIMEOUT
    );
}
