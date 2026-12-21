// mic-watch: in ra app nào đang dùng mic (bước 1 của "nhận diện cuộc họp", xem docs/design/meeting-detect.md).
// CoreAudio (macOS 14+) liệt kê process audio kèm cờ "đang thu từ input". Chỉ đọc trạng thái,
// không mở mic, không cần quyền Micro hay Accessibility.
//
//   mic-watch [--interval ms]   poll (mặc định 1000ms), in 1 dòng JSON mỗi khi tập process dùng mic đổi:
//     {"t":"mic","apps":[{"pid":123,"bundle":"com.microsoft.teams2"}]}
//   mic-watch --once            in 1 dòng rồi thoát
// Lỗi: {"t":"error","msg":"…"} rồi thoát mã 1. Thoát khi stdin đóng (process cha chết).

import CoreAudio
import Foundation

var args = Array(CommandLine.arguments.dropFirst())
func opt(_ name: String) -> String? {
  guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
  return args[i + 1]
}
let intervalMs = max(200, Int(opt("--interval") ?? "") ?? 1000)
let once = args.contains("--once")

func out(_ obj: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
  FileHandle.standardOutput.write(data + "\n".data(using: .utf8)!)
}
func fail(_ msg: String) -> Never {
  out(["t": "error", "msg": msg])
  exit(1)
}

func addr(_ sel: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}

func processObjects() -> [AudioObjectID]? {
  var a = addr(kAudioHardwarePropertyProcessObjectList)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &a, 0, nil, &size) == noErr else { return nil }
  var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &a, 0, nil, &size, &ids) == noErr else { return nil }
  return ids
}

func u32(_ obj: AudioObjectID, _ sel: AudioObjectPropertySelector) -> UInt32? {
  var a = addr(sel)
  var v: UInt32 = 0
  var size = UInt32(MemoryLayout<UInt32>.size)
  return AudioObjectGetPropertyData(obj, &a, 0, nil, &size, &v) == noErr ? v : nil
}

func i32(_ obj: AudioObjectID, _ sel: AudioObjectPropertySelector) -> Int32? {
  var a = addr(sel)
  var v: Int32 = 0
  var size = UInt32(MemoryLayout<Int32>.size)
  return AudioObjectGetPropertyData(obj, &a, 0, nil, &size, &v) == noErr ? v : nil
}

func string(_ obj: AudioObjectID, _ sel: AudioObjectPropertySelector) -> String? {
  var a = addr(sel)
  var v: Unmanaged<CFString>?
  var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
  guard AudioObjectGetPropertyData(obj, &a, 0, nil, &size, &v) == noErr, let s = v?.takeRetainedValue() else { return nil }
  return s as String
}

struct MicApp: Hashable { let pid: Int32; let bundle: String }

func micApps() -> [MicApp]? {
  guard let ids = processObjects() else { return nil }
  var apps: [MicApp] = []
  for id in ids where u32(id, kAudioProcessPropertyIsRunningInput) == 1 {
    apps.append(MicApp(pid: i32(id, kAudioProcessPropertyPID) ?? -1, bundle: string(id, kAudioProcessPropertyBundleID) ?? ""))
  }
  return apps.sorted { $0.pid < $1.pid }
}

func emit(_ apps: [MicApp]) {
  out(["t": "mic", "apps": apps.map { ["pid": Int($0.pid), "bundle": $0.bundle] }])
}

guard let first = micApps() else { fail("CoreAudio không cho đọc danh sách process (cần macOS 14+).") }
emit(first)
if once { exit(0) }

// stdin closed = parent gone: don't linger as an orphan.
DispatchQueue.global().async {
  while FileHandle.standardInput.availableData.count > 0 {}
  exit(0)
}

var last = first
let timer = DispatchSource.makeTimerSource(queue: .main)
timer.schedule(deadline: .now() + .milliseconds(intervalMs), repeating: .milliseconds(intervalMs))
timer.setEventHandler {
  guard let now = micApps() else { return }
  if now != last {
    last = now
    emit(now)
  }
}
timer.resume()
dispatchMain()
