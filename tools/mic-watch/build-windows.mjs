#!/usr/bin/env node
/** Build the Windows mic-watch (windows/main.cpp, C++ + WASAPI) into vendor/mic-watch.exe. macOS: build.sh. Flags --if-needed, --check: scripts/windows-helper.mjs. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWindowsHelper } from "../../scripts/windows-helper.mjs";

buildWindowsHelper("mic-watch", path.join(path.dirname(fileURLToPath(import.meta.url)), "windows"));
