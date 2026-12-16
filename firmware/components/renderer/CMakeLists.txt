set(renderer_dir "${CMAKE_CURRENT_LIST_DIR}/../../../crates/renderer")

idf_component_register(
    SRCS "${renderer_dir}/native/bridge.cpp"
    PRIV_INCLUDE_DIRS "${renderer_dir}/vendor/a3d/src"
    PRIV_REQUIRES heap freertos esp_timer
)

target_compile_features(${COMPONENT_LIB} PRIVATE cxx_std_17)
