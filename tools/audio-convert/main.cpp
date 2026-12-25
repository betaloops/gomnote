// audio-convert: what `afconvert` does for the app on macOS, for Windows, with the codecs of Windows itself (Media Foundation; no
// ffmpeg: license policy). Called by src/adapters/audio/media-foundation.ts.
//
//   audio-convert decode <in> <out.wav>   m4a, mp3, wav, flac, wma… → mono 16-bit WAV at the rate the file has
//   audio-convert encode <in.wav> <out>   mono 16-bit WAV at 44.1 or 48 kHz → AAC in an .m4a
//
// Changing the sample rate is not done here (src/adapters/audio/resample.ts): whether the Source Reader resamples depends on the
// Windows version, and its AAC encoder takes 44.1 and 48 kHz only.
// Errors: one line on stderr and exit code 1.

#ifndef UNICODE
#define UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <wrl/client.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace {

// The lowest rate the encoder offers: 96 kbit/s.
constexpr UINT32 AAC_BYTES_PER_SEC = 12000;
constexpr DWORD AUDIO = static_cast<DWORD>(MF_SOURCE_READER_FIRST_AUDIO_STREAM);

[[noreturn]] void fail(const char* what, HRESULT hr = S_OK) {
  if (FAILED(hr))
    std::fprintf(stderr, "%s (0x%08lX)\n", what, static_cast<unsigned long>(hr));
  else
    std::fprintf(stderr, "%s\n", what);
  std::fflush(stderr);
  std::exit(1);
}

void check(HRESULT hr, const char* what) {
  if (FAILED(hr)) fail(what, hr);
}

void put32(uint8_t* p, uint32_t v) {
  for (int i = 0; i < 4; i++) p[i] = static_cast<uint8_t>(v >> (8 * i));
}
uint32_t get32(const uint8_t* p) { return p[0] | p[1] << 8 | p[2] << 16 | static_cast<uint32_t>(p[3]) << 24; }
uint16_t get16(const uint8_t* p) { return static_cast<uint16_t>(p[0] | p[1] << 8); }

/** Header of a mono 16-bit WAV. */
void writeHeader(FILE* f, uint32_t rate, uint64_t frames) {
  uint8_t h[44] = {};
  const uint32_t bytes = static_cast<uint32_t>(frames * 2);
  std::memcpy(h, "RIFF", 4);
  put32(h + 4, 36 + bytes);
  std::memcpy(h + 8, "WAVEfmt ", 8);
  put32(h + 16, 16);
  h[20] = 1;  // PCM
  h[22] = 1;  // mono
  put32(h + 24, rate);
  put32(h + 28, rate * 2);
  h[32] = 2;
  h[34] = 16;
  std::memcpy(h + 36, "data", 4);
  put32(h + 40, bytes);
  if (std::fwrite(h, 1, sizeof h, f) != sizeof h) fail("Cannot write the converted file: is the disk full?");
}

struct Format {
  UINT32 rate = 0;
  UINT32 channels = 0;
  UINT32 bytes = 0;  // per sample of one channel
  bool isFloat = false;
};

Format currentFormat(IMFSourceReader* reader) {
  ComPtr<IMFMediaType> type;
  check(reader->GetCurrentMediaType(AUDIO, &type), "Windows cannot decode this audio file");
  Format f;
  GUID sub = {};
  UINT32 align = 0;
  UINT32 bits = 0;
  type->GetGUID(MF_MT_SUBTYPE, &sub);
  type->GetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, &f.rate);
  type->GetUINT32(MF_MT_AUDIO_NUM_CHANNELS, &f.channels);
  type->GetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, &align);
  type->GetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, &bits);
  f.isFloat = sub == MFAudioFormat_Float;
  if (f.channels) f.bytes = align ? align / f.channels : bits / 8;
  if (!f.rate || !f.channels || f.bytes < 1 || f.bytes > 4 || (f.isFloat && f.bytes != 4))
    fail("Windows decodes this audio file to a format that is not supported");
  return f;
}

float sampleAt(const BYTE* p, const Format& f) {
  switch (f.bytes) {
    case 1: return (static_cast<int>(p[0]) - 128) / 128.0f;
    case 2: return static_cast<int16_t>(get16(p)) / 32768.0f;
    case 3: return static_cast<int32_t>(static_cast<uint32_t>(p[0]) << 8 | static_cast<uint32_t>(p[1]) << 16 | static_cast<uint32_t>(p[2]) << 24) / 2147483648.0f;
    default: {
      if (!f.isFloat) return static_cast<int32_t>(get32(p)) / 2147483648.0f;
      float v;
      std::memcpy(&v, p, 4);
      return v;
    }
  }
}

HRESULT openReader(const wchar_t* in, ComPtr<IMFSourceReader>& reader) {
  HRESULT hr = MFCreateSourceReaderFromURL(in, nullptr, &reader);
  if (SUCCEEDED(hr)) return hr;
  // A name that means something else as a URL (#, %): open the file itself.
  ComPtr<IMFByteStream> bytes;
  if (FAILED(MFCreateFile(MF_ACCESSMODE_READ, MF_OPENMODE_FAIL_IF_NOT_EXIST, MF_FILEFLAGS_NONE, in, &bytes))) return hr;
  return MFCreateSourceReaderFromByteStream(bytes.Get(), nullptr, &reader);
}

HRESULT askFor(IMFSourceReader* reader, const GUID& subtype) {
  ComPtr<IMFMediaType> type;
  check(MFCreateMediaType(&type), "Media Foundation");
  type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
  type->SetGUID(MF_MT_SUBTYPE, subtype);
  return reader->SetCurrentMediaType(AUDIO, nullptr, type.Get());
}

void decode(const wchar_t* in, const wchar_t* out) {
  ComPtr<IMFSourceReader> reader;
  HRESULT hr = openReader(in, reader);
  if (hr == MF_E_UNSUPPORTED_BYTESTREAM_TYPE) fail("Windows cannot read this kind of audio file");
  check(hr, "Windows cannot open this audio file");
  reader->SetStreamSelection(static_cast<DWORD>(MF_SOURCE_READER_ALL_STREAMS), FALSE);
  check(reader->SetStreamSelection(AUDIO, TRUE), "This file has no audio");
  // Float where the decoder has it; some only give integers.
  if (FAILED(askFor(reader.Get(), MFAudioFormat_Float)))
    check(askFor(reader.Get(), MFAudioFormat_PCM), "Windows has no decoder for this audio file");
  Format fmt = currentFormat(reader.Get());

  FILE* f = nullptr;
  if (_wfopen_s(&f, out, L"wb") || !f) fail("Cannot write the converted file");
  writeHeader(f, fmt.rate, 0);
  uint64_t frames = 0;
  std::vector<int16_t> mono;
  for (;;) {
    DWORD flags = 0;
    ComPtr<IMFSample> sample;
    check(reader->ReadSample(AUDIO, 0, nullptr, &flags, nullptr, &sample), "Windows could not decode the whole audio file");
    if (flags & MF_SOURCE_READERF_ERROR) fail("Windows could not decode the whole audio file");
    if (flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED) {
      // HE-AAC: the decoder finds out from the first frames that the real rate is twice the one in the header.
      const Format now = currentFormat(reader.Get());
      if (frames && now.rate != fmt.rate) fail("The sample rate changes in the middle of this audio file");
      fmt = now;
    }
    if (sample) {
      ComPtr<IMFMediaBuffer> buffer;
      BYTE* data = nullptr;
      DWORD size = 0;
      check(sample->ConvertToContiguousBuffer(&buffer), "Windows could not decode the whole audio file");
      check(buffer->Lock(&data, nullptr, &size), "Windows could not decode the whole audio file");
      const size_t step = static_cast<size_t>(fmt.bytes) * fmt.channels;
      mono.resize(size / step);
      for (size_t i = 0; i < mono.size(); i++) {
        float sum = 0;
        for (UINT32 c = 0; c < fmt.channels; c++) sum += sampleAt(data + i * step + static_cast<size_t>(c) * fmt.bytes, fmt);
        const float v = std::max(-1.0f, std::min(1.0f, sum / static_cast<float>(fmt.channels)));
        mono[i] = static_cast<int16_t>(std::lround(v * 32767.0f));
      }
      buffer->Unlock();
      if (std::fwrite(mono.data(), 2, mono.size(), f) != mono.size()) fail("Cannot write the converted file: is the disk full?");
      frames += mono.size();
      if (frames * 2 > 0xFFFFFF00ull) fail("This audio file is too long");
    }
    if (flags & MF_SOURCE_READERF_ENDOFSTREAM) break;
  }
  if (!frames) fail("This file has no audio");
  std::fseek(f, 0, SEEK_SET);
  writeHeader(f, fmt.rate, frames);
  if (std::fclose(f)) fail("Cannot write the converted file: is the disk full?");
}

void encode(const wchar_t* in, const wchar_t* out) {
  FILE* f = nullptr;
  if (_wfopen_s(&f, in, L"rb") || !f) fail("Cannot open the WAV file");
  uint8_t h[44];
  // Only what the app writes (export.ts): a 44-byte header, mono, 16 bits.
  if (std::fread(h, 1, sizeof h, f) != sizeof h || std::memcmp(h, "RIFF", 4) || std::memcmp(h + 36, "data", 4) || get16(h + 20) != 1 ||
      get16(h + 22) != 1 || get16(h + 34) != 16)
    fail("Not a mono 16-bit WAV file");
  const UINT32 rate = get32(h + 24);

  ComPtr<IMFAttributes> attrs;
  check(MFCreateAttributes(&attrs, 1), "Media Foundation");
  attrs->SetGUID(MF_TRANSCODE_CONTAINERTYPE, MFTranscodeContainerType_MPEG4);
  // A byte stream, not a URL: the name may hold # or %, and need not end in .m4a.
  ComPtr<IMFByteStream> file;
  check(MFCreateFile(MF_ACCESSMODE_READWRITE, MF_OPENMODE_DELETE_IF_EXIST, MF_FILEFLAGS_NONE, out, &file), "Cannot write the .m4a file");
  ComPtr<IMFSinkWriter> writer;
  check(MFCreateSinkWriterFromURL(nullptr, file.Get(), attrs.Get(), &writer), "Cannot write the .m4a file");

  ComPtr<IMFMediaType> aac;
  check(MFCreateMediaType(&aac), "Media Foundation");
  aac->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
  aac->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_AAC);
  aac->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
  aac->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, rate);
  aac->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, 1);
  aac->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, AAC_BYTES_PER_SEC);
  DWORD stream = 0;
  check(writer->AddStream(aac.Get(), &stream), "Windows cannot encode AAC");

  ComPtr<IMFMediaType> pcm;
  check(MFCreateMediaType(&pcm), "Media Foundation");
  pcm->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
  pcm->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
  pcm->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
  pcm->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, rate);
  pcm->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, 1);
  pcm->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, 2);
  pcm->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, rate * 2);
  pcm->SetUINT32(MF_MT_ALL_SAMPLES_INDEPENDENT, TRUE);
  check(writer->SetInputMediaType(stream, pcm.Get(), nullptr), "Windows cannot encode AAC");
  check(writer->BeginWriting(), "Cannot write the .m4a file");

  std::vector<uint8_t> block(static_cast<size_t>(rate) * 2);  // 1 second
  uint64_t frames = 0;
  const auto ticks = [rate](uint64_t n) { return static_cast<LONGLONG>(n * 10'000'000ull / rate); };
  for (;;) {
    const size_t n = std::fread(block.data(), 2, rate, f);
    if (!n) break;
    const DWORD size = static_cast<DWORD>(n * 2);
    ComPtr<IMFMediaBuffer> buffer;
    ComPtr<IMFSample> sample;
    BYTE* data = nullptr;
    check(MFCreateMemoryBuffer(size, &buffer), "Media Foundation");
    check(buffer->Lock(&data, nullptr, nullptr), "Media Foundation");
    std::memcpy(data, block.data(), size);
    buffer->Unlock();
    buffer->SetCurrentLength(size);
    check(MFCreateSample(&sample), "Media Foundation");
    check(sample->AddBuffer(buffer.Get()), "Media Foundation");
    sample->SetSampleTime(ticks(frames));
    sample->SetSampleDuration(ticks(frames + n) - ticks(frames));
    check(writer->WriteSample(stream, sample.Get()), "Cannot write the .m4a file");
    frames += n;
  }
  if (std::ferror(f)) fail("Cannot read the WAV file");
  std::fclose(f);
  if (!frames) fail("The recording is empty");
  check(writer->Finalize(), "Cannot write the .m4a file");
  writer.Reset();
  check(file->Close(), "Cannot write the .m4a file");
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  const std::wstring cmd = argc == 4 ? argv[1] : L"";
  if (cmd != L"decode" && cmd != L"encode") fail("usage: audio-convert decode <in> <out.wav> | encode <in.wav> <out.m4a>");
  check(CoInitializeEx(nullptr, COINIT_MULTITHREADED), "COM");
  check(MFStartup(MF_VERSION, MFSTARTUP_LITE), "Media Foundation");
  if (cmd == L"decode")
    decode(argv[2], argv[3]);
  else
    encode(argv[2], argv[3]);
  // Everything is released by now; leaving at once keeps a codec's shutdown from turning a finished file into an error.
  std::fflush(nullptr);
  ExitProcess(0);
}
