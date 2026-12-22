// mic-watch for Windows: which processes are capturing from a microphone right now (meeting detection, step 1;
// docs/design/meeting-detect.md). Same protocol as ../main.swift (macOS), read by src/adapters/meeting-detect/watch.ts.
//
// WASAPI: every active capture endpoint → its audio sessions → those in AudioSessionStateActive → their process.
// Only reads state: it does not open the mic and needs no permission.
//
//   mic-watch [--interval ms]   poll (default 1000 ms), print one JSON line whenever the set of processes changes:
//     {"apps":[{"bundle":"MSTeams_8wekyb3d8bbwe","exe":"C:\\...\\ms-teams.exe","pid":123}],"t":"mic"}
//   mic-watch --once            print one line and exit
//   mic-watch --tabs chrome.exe the address of the tab in front in every window of that browser (meeting detection, step 3):
//     {"t":"tabs","urls":["meet.google.com/abc-defg-hij"]}
//
// "bundle" is what config meetingDetect.apps matches by prefix: the package family name of a packaged (MSIX) app,
// such as the new Teams, otherwise the executable's file name in lower case ("zoom.exe"). A WebView2 process
// (msedgewebview2.exe) is reported as the app that hosts it. "exe" (full path) is only for reading the output by hand.
// Errors: {"msg":"…","t":"error"} and exit code 1. Exits when stdin closes (the parent is gone).
//
// --tabs uses UI Automation: Windows has no way to list a browser's tabs (macOS asks the browser with AppleScript), so
// it reads the address bar, the first Edit control of the window's own UI (walked breadth-first, never into the web
// page: Document controls are skipped). Only the tab in front of each window; the address as the bar shows it, often
// without "https://". Needs no permission. src/adapters/meeting-detect/browser-windows.ts reads it.

#ifndef UNICODE
#define UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include <appmodel.h>
#include <audiopolicy.h>
#include <fcntl.h>
#include <io.h>
#include <mmdeviceapi.h>
#include <tlhelp32.h>
#include <uiautomation.h>
#include <wrl/client.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cwctype>
#include <map>
#include <set>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace {

std::string utf8(const std::wstring& w) {
  if (w.empty()) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
  std::string s(static_cast<size_t>(n), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w.data(), static_cast<int>(w.size()), s.data(), n, nullptr, nullptr);
  return s;
}

std::string json(const std::string& s) {
  std::string o = "\"";
  for (unsigned char c : s) {
    switch (c) {
      case '"': o += "\\\""; break;
      case '\\': o += "\\\\"; break;
      case '\n': o += "\\n"; break;
      case '\r': o += "\\r"; break;
      case '\t': o += "\\t"; break;
      default:
        if (c < 0x20) {
          char b[8];
          std::snprintf(b, sizeof b, "\\u%04x", c);
          o += b;
        } else {
          o += static_cast<char>(c);
        }
    }
  }
  return o + "\"";
}

void out(const std::string& line) {
  std::fwrite(line.data(), 1, line.size(), stdout);
  std::fputc('\n', stdout);
  std::fflush(stdout);
}

[[noreturn]] void fail(const std::string& msg) {
  out("{\"msg\":" + json(msg) + ",\"t\":\"error\"}");
  std::exit(1);
}

std::wstring lower(std::wstring s) {
  std::transform(s.begin(), s.end(), s.begin(), [](wchar_t c) { return static_cast<wchar_t>(std::towlower(c)); });
  return s;
}

std::wstring baseName(const std::wstring& p) {
  size_t i = p.find_last_of(L"\\/");
  return i == std::wstring::npos ? p : p.substr(i + 1);
}

/** Parent and executable file name (lower case) of every running process. */
struct Proc {
  DWORD parent;
  std::wstring exe;
};

std::map<DWORD, Proc> processes() {
  std::map<DWORD, Proc> m;
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return m;
  PROCESSENTRY32W e{};
  e.dwSize = sizeof e;
  for (BOOL ok = Process32FirstW(snap, &e); ok; ok = Process32NextW(snap, &e)) m[e.th32ProcessID] = {e.th32ParentProcessID, lower(e.szExeFile)};
  CloseHandle(snap);
  return m;
}

/** A WebView2 process on the mic stands for the app that hosts it (its first ancestor that is not WebView2). */
DWORD hostOf(DWORD pid, const std::map<DWORD, Proc>& procs) {
  DWORD cur = pid;
  for (int depth = 0; depth < 8; depth++) {
    auto it = procs.find(cur);
    if (it == procs.end() || it->second.exe != L"msedgewebview2.exe") return cur;
    if (procs.find(it->second.parent) == procs.end()) return cur;  // parent gone: report the WebView2 process itself
    cur = it->second.parent;
  }
  return cur;
}

/** Full image path and package family name ("" when not packaged) of a process. */
struct Identity {
  std::wstring path;
  std::wstring family;
};

Identity identity(DWORD pid) {
  Identity r;
  HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!h) return r;
  wchar_t buf[1024];
  DWORD n = ARRAYSIZE(buf);
  if (QueryFullProcessImageNameW(h, 0, buf, &n)) r.path.assign(buf, n);
  UINT32 len = 0;
  if (GetPackageFamilyName(h, &len, nullptr) == ERROR_INSUFFICIENT_BUFFER && len > 1) {
    std::wstring f(len, L'\0');
    if (GetPackageFamilyName(h, &len, f.data()) == ERROR_SUCCESS) {
      f.resize(len - 1);  // len counts the terminating null
      r.family = f;
    }
  }
  CloseHandle(h);
  return r;
}

struct MicApp {
  DWORD pid;
  std::string bundle;
  std::string exe;
  bool operator==(const MicApp& o) const { return pid == o.pid && bundle == o.bundle && exe == o.exe; }
  bool operator<(const MicApp& o) const { return pid < o.pid; }
};

/** Process ids of the active capture sessions on every active capture device; false if WASAPI refuses. */
bool capturingPids(IMMDeviceEnumerator* en, std::set<DWORD>& pids) {
  ComPtr<IMMDeviceCollection> devices;
  if (FAILED(en->EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE, &devices))) return false;
  UINT count = 0;
  if (FAILED(devices->GetCount(&count))) return false;
  for (UINT i = 0; i < count; i++) {
    // A fresh session manager every poll: an enumerator from an old one may miss sessions created since.
    ComPtr<IMMDevice> dev;
    ComPtr<IAudioSessionManager2> mgr;
    ComPtr<IAudioSessionEnumerator> sessions;
    if (FAILED(devices->Item(i, &dev)) ||
        FAILED(dev->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(mgr.GetAddressOf()))) ||
        FAILED(mgr->GetSessionEnumerator(&sessions)))
      continue;  // a device unplugged mid-poll
    int n = 0;
    if (FAILED(sessions->GetCount(&n))) continue;
    for (int j = 0; j < n; j++) {
      ComPtr<IAudioSessionControl> ctl;
      ComPtr<IAudioSessionControl2> ctl2;
      AudioSessionState state = AudioSessionStateInactive;
      if (FAILED(sessions->GetSession(j, &ctl)) || FAILED(ctl.As(&ctl2))) continue;
      if (ctl2->IsSystemSoundsSession() == S_OK) continue;
      if (FAILED(ctl2->GetState(&state)) || state != AudioSessionStateActive) continue;
      DWORD pid = 0;
      if (SUCCEEDED(ctl2->GetProcessId(&pid)) && pid != 0) pids.insert(pid);
    }
  }
  return true;
}

bool micApps(IMMDeviceEnumerator* en, std::vector<MicApp>& apps) {
  std::set<DWORD> pids;
  if (!capturingPids(en, pids)) return false;
  apps.clear();
  if (pids.empty()) return true;
  auto procs = processes();
  std::set<DWORD> seen;
  for (DWORD pid : pids) {
    DWORD host = hostOf(pid, procs);
    if (!seen.insert(host).second) continue;
    Identity id = identity(host);
    auto p = procs.find(host);
    std::wstring exe = !id.path.empty() ? id.path : (p != procs.end() ? p->second.exe : L"");
    std::wstring bundle = !id.family.empty() ? id.family : lower(baseName(exe));
    apps.push_back({host, utf8(bundle), utf8(exe)});
  }
  std::sort(apps.begin(), apps.end());
  return true;
}

void emit(const std::vector<MicApp>& apps) {
  std::string s = "{\"apps\":[";
  for (size_t i = 0; i < apps.size(); i++) {
    if (i) s += ",";
    s += "{\"bundle\":" + json(apps[i].bundle) + ",\"exe\":" + json(apps[i].exe) + ",\"pid\":" + std::to_string(apps[i].pid) + "}";
  }
  out(s + "],\"t\":\"mic\"}");
}

/** Top-level windows of processes whose executable is `exe` (lower case): visible, with a title, not owned. */
std::vector<HWND> browserWindows(const std::wstring& exe) {
  auto procs = processes();
  struct Ctx {
    const std::map<DWORD, Proc>* procs;
    const std::wstring* exe;
    std::vector<HWND> out;
  } ctx{&procs, &exe, {}};
  EnumWindows(
      [](HWND h, LPARAM p) -> BOOL {
        auto* c = reinterpret_cast<Ctx*>(p);
        if (!IsWindowVisible(h) || GetWindow(h, GW_OWNER) != nullptr || GetWindowTextLengthW(h) == 0) return TRUE;
        DWORD pid = 0;
        GetWindowThreadProcessId(h, &pid);
        auto it = c->procs->find(pid);
        if (it != c->procs->end() && it->second.exe == *c->exe) c->out.push_back(h);
        return TRUE;
      },
      reinterpret_cast<LPARAM>(&ctx));
  return ctx.out;
}

/** The address bar's text: the first Edit control of the window's own UI, breadth-first, web content skipped. */
std::wstring addressOf(IUIAutomation* uia, IUIAutomationTreeWalker* walker, HWND hwnd) {
  ComPtr<IUIAutomationElement> root;
  if (FAILED(uia->ElementFromHandle(hwnd, &root)) || !root) return L"";
  std::vector<ComPtr<IUIAutomationElement>> level{root};
  int visited = 0;
  for (int depth = 0; depth < 16 && !level.empty(); depth++) {
    std::vector<ComPtr<IUIAutomationElement>> next;
    for (auto& el : level) {
      ComPtr<IUIAutomationElement> child;
      walker->GetFirstChildElement(el.Get(), &child);
      while (child) {
        if (++visited > 2000) return L"";  // a browser UI is a few hundred elements; stop on anything stranger
        CONTROLTYPEID type = 0;
        child->get_CurrentControlType(&type);
        if (type == UIA_EditControlTypeId) {
          VARIANT v;
          VariantInit(&v);
          std::wstring text;
          if (SUCCEEDED(child->GetCurrentPropertyValue(UIA_ValueValuePropertyId, &v)) && v.vt == VT_BSTR && v.bstrVal)
            text.assign(v.bstrVal, SysStringLen(v.bstrVal));
          VariantClear(&v);
          if (!text.empty()) return text;
        } else if (type != UIA_DocumentControlTypeId) {
          next.push_back(child);
        }
        ComPtr<IUIAutomationElement> sibling;
        walker->GetNextSiblingElement(child.Get(), &sibling);
        child = sibling;
      }
    }
    level = std::move(next);
  }
  return L"";
}

[[noreturn]] void printTabs(const std::wstring& exe) {
  ComPtr<IUIAutomation> uia;
  if (FAILED(CoCreateInstance(__uuidof(CUIAutomation), nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&uia))))
    fail("Windows không cho dùng UI Automation.");
  ComPtr<IUIAutomationTreeWalker> walker;
  if (FAILED(uia->get_ControlViewWalker(&walker))) fail("Windows không cho dùng UI Automation.");
  std::string s = "{\"t\":\"tabs\",\"urls\":[";
  bool first = true;
  for (HWND h : browserWindows(lower(exe))) {
    std::wstring url = addressOf(uia.Get(), walker.Get(), h);
    if (url.empty()) continue;
    if (!first) s += ",";
    first = false;
    s += json(utf8(url));
  }
  out(s + "]}");
  std::exit(0);
}

/** stdin closed = parent gone: don't linger as an orphan. */
DWORD WINAPI watchStdin(LPVOID) {
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  char buf[256];
  DWORD n = 0;
  while (ReadFile(in, buf, sizeof buf, &n, nullptr) && n > 0) {
  }
  ExitProcess(0);
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  _setmode(_fileno(stdout), _O_BINARY);  // "\n", not "\r\n"
  int intervalMs = 1000;
  bool once = false;
  std::wstring tabs;
  for (int i = 1; i < argc; i++) {
    std::wstring a = argv[i];
    if (a == L"--tabs" && i + 1 < argc) {
      tabs = argv[++i];
    } else if (a == L"--once") {
      once = true;
    } else if (a == L"--interval" && i + 1 < argc) {
      int v = _wtoi(argv[++i]);
      if (v > 0) intervalMs = std::max(200, v);
    }
  }

  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) fail("Không khởi tạo được COM.");
  if (!tabs.empty()) printTabs(tabs);
  ComPtr<IMMDeviceEnumerator> en;
  if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&en))))
    fail("Windows không cho đọc danh sách thiết bị âm thanh (MMDeviceEnumerator).");

  std::vector<MicApp> last;
  if (!micApps(en.Get(), last)) fail("Windows không cho đọc danh sách phiên thu âm (WASAPI).");
  emit(last);
  if (once) return 0;

  CreateThread(nullptr, 0, watchStdin, nullptr, 0, nullptr);
  for (;;) {
    Sleep(static_cast<DWORD>(intervalMs));
    std::vector<MicApp> now;
    if (micApps(en.Get(), now) && now != last) {
      last = now;
      emit(now);
    }
  }
}
