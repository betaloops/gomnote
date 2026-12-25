#!/usr/bin/env node
/** Build the Windows audio-convert (main.cpp, C++ + Media Foundation) into vendor/audio-convert.exe. Not needed on macOS (`afconvert`). Flags --if-needed, --check: scripts/windows-helper.mjs. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWindowsHelper } from "../../scripts/windows-helper.mjs";

buildWindowsHelper("audio-convert", path.join(path.dirname(fileURLToPath(import.meta.url)), "."));
