idf_component_register(
    SRCS "board_display.c"
    INCLUDE_DIRS "."
    REQUIRES esp_lcd esp_driver_spi
)