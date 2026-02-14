cmake_minimum_required(VERSION 3.16)
project(poly-trader-cpp VERSION 2.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# Find packages
find_package(Threads REQUIRED)
find_package(CURL REQUIRED)
find_package(OpenSSL REQUIRED)
find_package(Boost 1.70 REQUIRED)
find_package(PostgreSQL REQUIRED)

# Add nlohmann json as system include
include_directories(SYSTEM /usr/include)

# ════════════════════════════════════════════════════════════════════════════════════
# SHARED SOURCE FILES
# ════════════════════════════════════════════════════════════════════════════════════
set(SHARED_SOURCES
    src/api/api_server.cpp
    src/database/database.cpp
    src/database/async_writer.cpp
    src/engine/dump_detector.cpp
    src/engine/dca_manager.cpp
    src/network/polymarket_client.cpp
    src/network/native_order_executor.cpp
    src/network/websocket_client.cpp
    src/network/ws_server.cpp
    src/utils/logger.cpp
    src/utils/keccak.cpp
    src/utils/eip712.cpp
)

# ════════════════════════════════════════════════════════════════════════════════════
# LEGACY BOT (keep for backward compatibility)
# ════════════════════════════════════════════════════════════════════════════════════
set(LEGACY_SOURCES
    src/main.cpp
    src/engine/trading_engine.cpp
    ${SHARED_SOURCES}
)

add_executable(poly-trader-cpp ${LEGACY_SOURCES})

target_include_directories(poly-trader-cpp PRIVATE 
    ${CMAKE_SOURCE_DIR}/include
    ${CURL_INCLUDE_DIRS}
    ${PostgreSQL_INCLUDE_DIRS}
    ${Boost_INCLUDE_DIRS}
)

target_link_libraries(poly-trader-cpp PRIVATE
    Threads::Threads
    ${CURL_LIBRARIES}
    PostgreSQL::PostgreSQL
    ${Boost_LIBRARIES}
    OpenSSL::SSL
    OpenSSL::Crypto
)

target_compile_options(poly-trader-cpp PRIVATE -Wall -Wextra -O2)
target_compile_definitions(poly-trader-cpp PRIVATE NDEBUG)

# ════════════════════════════════════════════════════════════════════════════════════
# DIRECTIONAL HFT BOT v2.0 (NEW - corrected fee model, dynamic thresholds)
# ════════════════════════════════════════════════════════════════════════════════════
set(DIRECTIONAL_SOURCES
    src/main_directional.cpp
    src/engine/directional_engine_v2.cpp
    src/engine/trading_engine.cpp
    src/network/binance_ws.cpp
    ${SHARED_SOURCES}
)

add_executable(poly-trader-directional ${DIRECTIONAL_SOURCES})

target_include_directories(poly-trader-directional PRIVATE 
    ${CMAKE_SOURCE_DIR}/include
    ${CURL_INCLUDE_DIRS}
    ${PostgreSQL_INCLUDE_DIRS}
    ${Boost_INCLUDE_DIRS}
)

target_link_libraries(poly-trader-directional PRIVATE
    Threads::Threads
    ${CURL_LIBRARIES}
    PostgreSQL::PostgreSQL
    ${Boost_LIBRARIES}
    OpenSSL::SSL
    OpenSSL::Crypto
)

target_compile_options(poly-trader-directional PRIVATE -Wall -Wextra -O3)
target_compile_definitions(poly-trader-directional PRIVATE NDEBUG)
