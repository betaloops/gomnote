# audio-convert for Windows (main.cpp). Built by build-windows.mjs into vendor/audio-convert.exe.
cmake_minimum_required(VERSION 3.20)
project(audio_convert LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# Static C runtime: the exe needs no Visual C++ Redistributable on the user's PC.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

add_executable(audio-convert main.cpp)
target_compile_definitions(audio-convert PRIVATE UNICODE _UNICODE _WIN32_WINNT=0x0A00 WINVER=0x0A00)
target_compile_options(audio-convert PRIVATE /utf-8 /W4 /permissive-)
target_link_libraries(audio-convert PRIVATE mfplat mfreadwrite mfuuid ole32)
