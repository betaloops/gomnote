# mic-watch for Windows (main.cpp). Built by ../build-windows.mjs into vendor/mic-watch.exe.
cmake_minimum_required(VERSION 3.20)
project(mic_watch LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# Static C runtime: the exe needs no Visual C++ Redistributable on the user's PC.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

add_executable(mic-watch main.cpp)
# Windows 10+ (GetPackageFamilyName needs 8+). /utf-8: the Vietnamese error messages are UTF-8 in the source and in the output.
target_compile_definitions(mic-watch PRIVATE UNICODE _UNICODE _WIN32_WINNT=0x0A00 WINVER=0x0A00)
target_compile_options(mic-watch PRIVATE /utf-8 /W4 /permissive-)
target_link_libraries(mic-watch PRIVATE ole32 oleaut32)
