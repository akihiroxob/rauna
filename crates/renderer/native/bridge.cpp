#include "viewer/a3d_viewer.h"

#include <cmath>
#include <cstdint>
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <new>
#include <vector>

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

struct Pose {
    float translation[3];
    float rotation[4];
    float scale[3];
};

struct Renderer {
#ifdef ESP_PLATFORM
    a3d::FreeRtosExecutor executor{2, 8192, 5};
    std::mutex bus;
    uint32_t transfer_us = 0;
#else
    a3d::SerialExecutor executor;
#endif
    a3d::Viewer viewer;
    int size = 0;

    TileCallback callback = nullptr;
    void* callback_user = nullptr;
    bool failed = false;

    // The pose that was on screen when the clip changed.
    std::vector<Pose> fade_from;
    float fade_ms = 0.0f;
    float fade_elapsed = 0.0f;
};

// Poses the scene here instead of in Viewer::frame(), which has no point
// between applying a clip and skinning where the old pose could be mixed in.
void render_fade_pose(Renderer& renderer, float dt_ms) {
    auto& scene = renderer.viewer.scene();
    auto& player = renderer.viewer.player();
    player.advance(dt_ms);
    player.apply(scene);

    renderer.fade_elapsed += dt_ms;
    float amount = renderer.fade_elapsed / renderer.fade_ms;
    if (amount >= 1.0f) {
        renderer.fade_ms = 0.0f;
    } else {
        amount = amount * amount * (3.0f - 2.0f * amount);
        for (uint32_t node = 0; node < renderer.fade_from.size(); ++node) {
            const auto& from = renderer.fade_from[node];
            Pose to{};
            scene.nodeTRS(node, to.translation, to.rotation, to.scale);
            const bool appears = from.scale[0] == 0.0f;
            for (int axis = 0; axis < 3; ++axis) {
                to.scale[axis] = from.scale[axis]
                    + (to.scale[axis] - from.scale[axis]) * amount;
            }
            scene.setNodeScale(node, to.scale);
            // A hidden prop grows in the hand, not from where it was last held.
            if (appears) {
                continue;
            }
            for (int axis = 0; axis < 3; ++axis) {
                to.translation[axis] = from.translation[axis]
                    + (to.translation[axis] - from.translation[axis]) * amount;
            }
            float rotation[4];
            a3d::quatNlerp(from.rotation, to.rotation, amount, rotation);
            scene.setNodeTranslation(node, to.translation);
            scene.setNodeRotation(node, rotation);
        }
    }
    scene.updateWorldTransforms();
    scene.skinAll(renderer.executor);
}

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

    if (renderer->fade_ms > 0.0f && dt_ms > 0.0f) {
        render_fade_pose(*renderer, dt_ms);
        dt_ms = 0.0f;
    }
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

int renderer_fade_to_clip(void* handle, uint32_t index, uint32_t fade_ms) {
    auto* renderer = static_cast<Renderer*>(handle);
    const auto& scene = renderer->viewer.scene();
    renderer->fade_from.resize(scene.nodeCount());
    for (uint32_t node = 0; node < scene.nodeCount(); ++node) {
        auto& pose = renderer->fade_from[node];
        scene.nodeTRS(node, pose.translation, pose.rotation, pose.scale);
    }
    if (!renderer->viewer.selectClip(index)) {
        return 0;
    }
    renderer->fade_ms = static_cast<float>(fade_ms);
    renderer->fade_elapsed = 0.0f;
    return 1;
}

// The model passed to renderer_create must be writable memory.
int renderer_patch_texture(
    void* handle,
    size_t x,
    size_t y,
    size_t width,
    size_t height,
    const uint8_t* pixels
) {
    const auto& image = static_cast<Renderer*>(handle)->viewer.image();
    const auto* texture = image.textureCount() > 0 ? image.textures() : nullptr;
    if (!texture || texture->format != a3d::fmt::TEXEL_RGB565 ||
        x + width > texture->width || y + height > texture->height) {
        return 0;
    }
    const auto* source = image.at<uint8_t>(texture->pixels_off, texture->pixels_size);
    if (!source) {
        return 0;
    }
    auto* target = const_cast<uint8_t*>(source);
    for (size_t row = 0; row < height; ++row) {
        std::memcpy(
            target + ((y + row) * texture->width + x) * 2,
            pixels + row * width * 2,
            width * 2
        );
    }
    return 1;
}

void renderer_orbit(
    void* handle,
    float yaw,
    float pitch
) {
    auto* renderer = static_cast<Renderer*>(handle);

    renderer->viewer.orbit(yaw, pitch);
}

// Orbiting moves the camera around a lit scene, so a model that should look as
// if it turned on the spot needs the light to travel with the camera.
void renderer_turn_light(void* handle, float yaw) {
    constexpr float X = -0.4f, Y = -0.6f, Z = -1.0f;  // Viewer's default.
    const float sine = std::sin(yaw), cosine = std::cos(yaw);
    static_cast<Renderer*>(handle)->viewer.setLightDirection(
        X * cosine + Z * sine, Y, Z * cosine - X * sine
    );
}

void renderer_zoom(void* handle, float ratio) {
    static_cast<Renderer*>(handle)->viewer.zoom(ratio);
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
