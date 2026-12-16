#include "viewer/a3d_viewer.h"

#include <cstdint>
#include <cstddef>
#include <cstdio>
#include <new>

#ifdef ESP_PLATFORM
#include "backends/freertos/a3d_freertos_executor.h"
#include "esp_heap_caps.h"
#include "esp_timer.h"

#include <mutex>
#endif

namespace {

constexpr int TILE_ROWS = 16;

using TileCallback = void (*)(
    void* user,
    const uint16_t* pixels,
    int y,
    int rows
);

struct Renderer {
#ifdef ESP_PLATFORM
    a3d::FreeRtosExecutor executor{2, 8192, 5};
    std::mutex bus;
    uint32_t transfer_us = 0;
#endif
    a3d::Viewer viewer;
    int size = 0;

    TileCallback callback = nullptr;
    void* callback_user = nullptr;
    bool failed = false;
};

#ifdef ESP_PLATFORM

void* alloc_internal(size_t size) {
    return heap_caps_malloc(
        size,
        MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT
    );
}

void* alloc_psram(size_t size) {
    return heap_caps_malloc(
        size,
        MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT
    );
}

void release_memory(void* ptr) {
    heap_caps_free(ptr);
}

uint64_t now_us(void*) {
    return esp_timer_get_time();
}

void lock_bus(void* user) {
    static_cast<Renderer*>(user)->bus.lock();
}

void unlock_bus(void* user) {
    static_cast<Renderer*>(user)->bus.unlock();
}

#endif

void send_tile(
    void* user,
    const uint16_t* pixels,
    int x,
    int y,
    int w,
    int h
) {
    auto* renderer = static_cast<Renderer*>(user);

    if (!renderer->callback) {
        return;
    }

    if (!pixels || x != 0 || w != renderer->size ||
        y < 0 || h <= 0 || h > TILE_ROWS ||
        y > renderer->size - h) {
        renderer->failed = true;
        return;
    }

#ifdef ESP_PLATFORM
    const auto transfer_start = esp_timer_get_time();
#endif
    renderer->callback(
        renderer->callback_user,
        pixels,
        y,
        h
    );
#ifdef ESP_PLATFORM
    renderer->transfer_us += esp_timer_get_time() - transfer_start;
#endif
}

} // namespace

extern "C" {

void* renderer_create(
    const uint8_t* model,
    size_t model_size,
    int viewport_size
) {
    auto* renderer = new (std::nothrow) Renderer();

    if (!renderer) {
        return nullptr;
    }

#ifdef ESP_PLATFORM

    renderer->viewer.setExecutor(renderer->executor);
    renderer->viewer.setClock(now_us, nullptr);

    renderer->viewer.setAllocator(
        alloc_internal,
        release_memory
    );

    renderer->viewer.setLargeAllocator(
        alloc_psram,
        release_memory
    );

#endif

    a3d::Display display{};

    renderer->size = viewport_size;
    display.width = viewport_size;
    display.height = viewport_size;
    display.user = renderer;
    display.sendTile = send_tile;
    display.swapBytes = false;
#ifdef ESP_PLATFORM
    display.lockBus = lock_bus;
    display.unlockBus = unlock_bus;
#endif

    a3d::ViewerConfig config{};
    config.tileHeight = TILE_ROWS;

    if (!renderer->viewer.begin(display, config)) {
        std::fprintf(stderr, "a3d: begin failed\n");
        delete renderer;
        return nullptr;
    }

    if (!renderer->viewer.openAsset(
        model,
        model_size
    )) {
        const char* error = renderer->viewer.error();

        std::fprintf(
            stderr,
            "a3d: %s\n",
            error ? error : "openAsset failed"
        );

        delete renderer;
        return nullptr;
    }

    if (renderer->viewer.clipCount() > 0) {
        renderer->viewer.selectClip(0);
        renderer->viewer.setPlaying(true);
    }

    return renderer;
}

int renderer_render(
    void* handle,
    float dt_ms,
    TileCallback callback,
    void* user
) {
    auto* renderer = static_cast<Renderer*>(handle);

    renderer->callback = callback;
    renderer->callback_user = user;
    renderer->failed = false;
#ifdef ESP_PLATFORM
    renderer->transfer_us = 0;
#endif

    renderer->viewer.frame(dt_ms);

#ifdef ESP_PLATFORM
    const auto& stats = renderer->viewer.stats();
    if (stats.frames % 60 == 0) {
        ESP_LOGI("rauna-renderer",
                 "Frame %u us | pose %u | skin %u | bin %u | draw+blit %u | transfer %u",
                 static_cast<unsigned>(stats.frameUs), static_cast<unsigned>(stats.animUs),
                 static_cast<unsigned>(stats.skinUs), static_cast<unsigned>(stats.binUs),
                 static_cast<unsigned>(stats.drawUs), static_cast<unsigned>(renderer->transfer_us));
    }
#endif

    renderer->callback = nullptr;
    renderer->callback_user = nullptr;

    return renderer->failed ? 0 : 1;
}

int renderer_select_clip(
    void* handle,
    uint32_t index
) {
    auto* renderer = static_cast<Renderer*>(handle);

    return renderer->viewer.selectClip(index) ? 1 : 0;
}

void renderer_orbit(
    void* handle,
    float yaw,
    float pitch
) {
    auto* renderer = static_cast<Renderer*>(handle);

    renderer->viewer.orbit(yaw, pitch);
}

void renderer_frame_model(void* handle, float margin) {
    auto* renderer = static_cast<Renderer*>(handle);
    renderer->viewer.frameModel(margin);
}

void renderer_set_background(void* handle, uint16_t rgb565) {
    auto* renderer = static_cast<Renderer*>(handle);
    renderer->viewer.setBackground(rgb565);
}

void renderer_destroy(void* handle) {
    delete static_cast<Renderer*>(handle);
}

} // extern "C"
