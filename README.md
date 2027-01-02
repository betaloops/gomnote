<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-for-dark-bg.svg">
    <img src="assets/logo-for-light-bg.svg" alt="Gomnote" width="320">
  </picture>
</h1>

**Gomnote — gom cuộc họp thành ghi chú, hiểu cả khi bạn nói tiếng Việt xen tiếng Anh** · [gomnote.app](https://gomnote.app)

**Tiếng Việt** · [English](README.en.md)

Ghi âm cuộc họp (Teams, Meet, Zoom), chuyển thành transcript và biên bản tóm tắt.
Làm cho cách người Việt nói khi họp: tiếng Việt chèn từ tiếng Anh —
*"deadline này gấp quá, mình review lại KPI rồi follow up với khách nhé"*.
Dùng được cho mọi người, mọi team, mọi ngành: thuật ngữ riêng của bạn thì bạn thêm vào kho thuật ngữ.

> Trạng thái: **bản chính thức**, có bản cài cho Mac và Windows. Tải ở [GitHub Releases](https://github.com/betaloops/gomnote/releases).

## Dữ liệu nằm trên máy của bạn

Mặc định **Gomnote không gửi gì ra ngoài**. Nhận dạng, hiệu đính và tóm tắt đều chạy trên máy bạn, và mọi thứ app tạo ra
cũng lưu ngay trên máy:

- **File ghi âm** (`me.opus`, `them.opus`)
- **Transcript**
- **Tóm tắt và việc cần làm** (mỗi cuộc họp một file `.md`)
- **"Ghi chú của tôi"**
- **Giọng đã lưu** (chỉ đặc trưng giọng, không lưu âm thanh)
- **Kho thuật ngữ và cài đặt**

Không cần tài khoản. Tất cả là file thường: bạn tự mở, sao chép, sao lưu hay xoá được.
Dữ liệu chỉ rời máy khi chính bạn bật một dịch vụ đám mây hoặc đồng bộ (xem [Quyền riêng tư](#quyền-riêng-tư)).

<img src="docs/screenshots/vi-meeting.webp" alt="Một cuộc họp trong Gomnote: tóm tắt AI và việc cần làm bên trái, transcript có tên người nói và thanh nghe lại bên phải" width="100%">

## Cách hoạt động

```
audio → Silero VAD → chunk 25–30s → whisper large-v3 (vi, chạy local, Metal)
      → phân biệt người nói (giọng đã đặt tên thì ghi tên)
      → sửa thuật ngữ theo bảng phiên âm → LLM hiệu đính thuật ngữ còn sót → tóm tắt → .md
```

- Nhận dạng giọng nói chạy **trên máy** (whisper.cpp). Hiệu đính và tóm tắt mặc định cũng chạy **trên máy**
  (Qwen3.5-9B qua llama.cpp): không gửi gì ra ngoài. Có API key thì đổi sang Anthropic hoặc OpenAI được (chọn được model),
  hoặc dùng dịch vụ bất kỳ tương thích OpenAI bằng base URL (OpenRouter, Ollama…).
- Người nói: phía mic là "Tôi". Họp trực tiếp, nhiều người chung một mic, thì phía mic cũng được tách theo giọng. Phía loa (hoặc file import) được tách theo giọng thành "Người mới 1", "Người mới 2"…
  Nghe thử rồi đặt tên trong app; các cuộc họp sau tự ghi tên người đó. Chỉ lưu đặc trưng giọng (dãy số), không lưu
  âm thanh, trên máy (`~/Library/Application Support/gomnote/data/voices.json`); xoá được trong Cài đặt.
- Một file markdown mỗi buổi: tiêu đề, các mục theo chủ đề (chốt gì, vấn đề, số chính, kèm mốc giờ), "Việc cần làm"
  dạng checklist, "Ghi chú của tôi" (nếu có), rồi transcript có mốc thời gian.
- Xuất cuộc họp ra PDF để gửi người khác: bản tóm tắt, kèm transcript và "Ghi chú của tôi" nếu bạn chọn.
- Trong lúc họp, transcript hiện dần, trễ khoảng 40–60 giây so với lời nói (near-live). Nếu máy không theo kịp
  (trễ quá 3 phút và còn tăng) hoặc không đủ RAM, app tạm ngừng phần này và báo trên cửa sổ. Phần bị bỏ qua
  được nhận dạng sau cuộc họp. Whisper và LLM local không bao giờ nằm trong RAM cùng lúc.

## Ảnh chụp màn hình

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/vi-live.webp" alt="Đang ghi: transcript hiện dần, trễ khoảng một phút; người đã lưu giọng được nhận ra ngay"><br><sub>Đang ghi: transcript hiện dần, trễ khoảng một phút; người đã lưu giọng được nhận ra ngay</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/vi-home.webp" alt="Trang chủ: cuộc họp theo ngày và thư mục, kèm số việc đã xong"><br><sub>Trang chủ: cuộc họp theo ngày và thư mục, kèm số việc đã xong</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/vi-speakers.webp" alt="Người nói: nghe thử và đặt tên một lần; các cuộc họp sau tự ghi tên người đó"><br><sub>Người nói: nghe thử và đặt tên một lần; các cuộc họp sau tự ghi tên người đó</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/vi-templates.webp" alt="Mẫu tóm tắt: sửa các mục theo cách bạn họp, xem trước bản tóm tắt"><br><sub>Mẫu tóm tắt: sửa các mục theo cách bạn họp, xem trước bản tóm tắt</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/screenshots/vi-terms.webp" alt="Kho thuật ngữ: từ chuyên môn của bạn, dùng để gợi ý khi nhận dạng và sửa từ nghe sai"><br><sub>Kho thuật ngữ: từ chuyên môn của bạn, dùng để gợi ý khi nhận dạng và sửa từ nghe sai</sub></td>
    <td width="50%" valign="top"><img src="docs/screenshots/vi-models.webp" alt="Model AI: chọn model nhận dạng giọng nói và tóm tắt; mặc định đều chạy trên máy"><br><sub>Model AI: chọn model nhận dạng giọng nói và tóm tắt; mặc định đều chạy trên máy</sub></td>
  </tr>
</table>

<img src="docs/screenshots/vi-prompt.webp" alt="Khi app nhận ra Teams, Zoom hay Meet giữ mic, popup này hỏi có ghi không" width="383"><br><sub>Khi app nhận ra Teams, Zoom hay Meet giữ mic, popup này hỏi có ghi không</sub>

<sub>Dữ liệu mẫu: các cuộc họp soạn sẵn, đọc bằng giọng đọc máy (TTS), chạy qua pipeline thật (whisper large-v3 + LLM local). Các cuộc họp khác trong danh sách ở Trang chủ là soạn tay.</sub>

## Yêu cầu

- **macOS**: macOS 14 trở lên, Apple Silicon (M1 trở lên), 16 GB RAM
- **Windows**: Windows 10 trở lên, bản 64-bit, 16 GB RAM
- **Linux**: sắp ra mắt
- Máy ít hơn 16 GB RAM: vẫn nhận dạng trên máy được, phần tóm tắt thì dùng dịch vụ đám mây
- Build từ source trên macOS: [Node.js](https://nodejs.org) ≥ 22, Xcode Command Line Tools (`xcode-select --install`), CMake (`brew install cmake`)

## Cài đặt

Tải file cho máy của bạn ở [GitHub Releases](https://github.com/betaloops/gomnote/releases):

- **macOS** (`.dmg`): mở file, kéo Gomnote vào Applications rồi mở app từ đó. Các bản sau app tự cập nhật.
- **Windows** (`.exe`): chạy bộ cài, không cần quyền admin. Bộ cài chưa có chữ ký số: nếu Windows hiện "Windows protected your PC", bấm **More info** → **Run anyway**.
  Có bản mới thì app báo để bạn tải về.

Lần mở đầu tiên, app hướng dẫn thiết lập và hỏi trước khi tải các model cần dùng (whisper `large-v3` và LLM local, khoảng 9 GB; chỉ whisper, khoảng 3 GB,
nếu dùng dịch vụ đám mây để tóm tắt hoặc máy có ít hơn 16 GB RAM).
Mặc định tóm tắt bằng LLM local; muốn dùng Anthropic hoặc OpenAI thì nhập API key trong Cài đặt (⌘,) → Model AI.

### Chạy từ source

```bash
git clone https://github.com/betaloops/gomnote.git
cd gomnote
npm run app
```

Lần `npm run app` đầu tiên cài các gói npm và build `whisper-server`, `llama-server` cùng helper nhận diện cuộc họp (vài phút);
các lần sau bỏ qua phần đã có, chỉ build lại khi phiên bản được ghim thay đổi.

## Dùng

App mở một cửa sổ: trang chủ là danh sách cuộc họp theo thư mục (tìm được theo tên). Mở một cuộc họp: tab
**Tóm tắt AI** cũng là menu, có **Ghi chú của tôi**, các mẫu tóm tắt hợp với cuộc họp và **Tóm tắt lại**. Nút **Transcript** mở transcript kèm thanh nghe lại ở bên phải.
Rê chuột vào mốc giờ trong tóm tắt để đọc hoặc nghe đoạn đó.
Giao diện mặc định tiếng Anh; đổi sang tiếng Việt ở Cài đặt (⌘,) → Interface language.

Bấm **Ghi âm mới** (⌘N): app bắt đầu ghi ngay, vào thư mục đang mở ở thanh bên. Khi app nhận ra Teams/Zoom/Google
Meet đang giữ mic, một popup nhỏ hỏi có ghi không (chỉ hỏi, không tự ghi). Trong lúc ghi, transcript hiện dần bên dưới (trễ khoảng một phút).
Bấm **■ Dừng** khi họp xong hoặc nghỉ giữa chừng. Sau đó app chờ bạn: **Ghi tiếp** để ghi thêm vào cùng cuộc họp (thời gian nghỉ không tính),
**Tạo tóm tắt** để có ghi chú (mũi tên bên cạnh để chọn mẫu hợp với cuộc họp); tóm tắt hiện trong app sau vài phút (kèm file `.md` trong `~/Library/Application Support/gomnote/notes/`).
Đóng cửa sổ thì app vẫn chạy (và vẫn ghi nếu đang ghi): biểu tượng `◎` / `● mm:ss` trên thanh menu
để mở lại hoặc dừng. Thoát hẳn bằng ⌘Q.

Lần đầu mở, app hướng dẫn cấp quyền **Micro** và **Ghi âm thanh hệ thống** (cho "Gomnote").
Nếu lỡ từ chối: Cài đặt hệ thống → Quyền riêng tư & Bảo mật → bật lại cho Gomnote, rồi mở lại app.

- Ghi 2 track riêng: `me.opus` (mic, nhãn **Tôi**) và `them.opus` (âm thanh máy, nhãn **Họ**),
  trong `~/Library/Application Support/gomnote/recordings/<ngày-giờ>/`.
- App bị tắt đột ngột thì mất tối đa 1 giây cuối. Lần mở sau app hỏi: xử lý phần đã ghi, hoặc ghi tiếp.
- Laptop **gập nắp** thì mic tích hợp bị tắt: dùng mic của tai nghe.
- Âm thanh máy gồm **mọi thứ** đang phát (thông báo, nhạc): tắt bớt khi họp.

## Quyền riêng tư

- **Mặc định không gửi gì về cuộc họp ra ngoài.** Ghi âm, nhận dạng (whisper.cpp), hiệu đính và tóm tắt
  (Qwen3.5-9B qua llama.cpp) đều chạy trên máy bạn.
- **Mọi thứ lưu trên máy bạn:**
  - file ghi âm và "Ghi chú của tôi": `~/Library/Application Support/gomnote/recordings/<ngày-giờ>/` (`me.opus`, `them.opus`, `notes.md`);
  - transcript + tóm tắt + việc cần làm: mỗi cuộc họp một file `.md` (kèm `.note.json`), trong `~/Library/Application Support/gomnote/notes/`;
  - giọng đã lưu (dãy số, không có âm thanh), kho thuật ngữ, cài đặt: `~/Library/Application Support/gomnote/data/` và `config.json`;
  - model đã tải: `~/Library/Application Support/gomnote/models/`;
  - API key (nếu có nhập): mã hoá bằng keychain của hệ thống.
- Dữ liệu chỉ rời máy **khi chính bạn chọn dịch vụ đám mây, đăng nhập hoặc gửi góp ý**:
  - LLM đám mây (Anthropic hoặc OpenAI bằng API key của bạn, Claude Code của bạn, hoặc dịch vụ bạn tự nhập base URL): gửi transcript và "Ghi chú của tôi" (không gửi audio) để hiệu đính, tóm tắt, và khi bạn nhờ AI kiểm hay viết gọn một dòng tóm tắt. Phần "Về bạn và công việc" được gửi kèm;
  - **ngay trong lúc họp**, từ phút thứ 4 đến phút 15, app gửi tối đa 5 lần phần transcript đã có, "Ghi chú của tôi", tên thư mục và phần "Về bạn và công việc" tới LLM đám mây để đoán cuộc họp nói về gì, nhờ đó nhận dạng đúng thuật ngữ hơn.
    Nếu bạn chọn LLM trên máy thì bước này không chạy và không gửi gì, kể cả khi có lưu API key.
    Tắt bằng `"live": { "autoContext": false }` trong `config.json`;
  - Gomnote AI (Pro, chỉ khi bạn chọn): nếu chọn làm Text model, cũng phần chữ đó được gửi tới server của chúng tôi; nếu chọn làm Speech model, **âm thanh** cuộc họp và thuật ngữ của nó được gửi. Server chuyển tiếp
    cho các dịch vụ AI bên ngoài, liệt kê ở [gomnote.app/privacy](https://gomnote.app/privacy). Phần này không mã hoá đầu cuối nên server đọc được, nhưng không lưu lại:
    chỉ giữ thời điểm, model, lượng chữ hoặc âm thanh, chi phí và lỗi (nếu có) của mỗi lần gọi, trong 400 ngày;
  - engine nhận dạng đám mây (Soniox, hoặc dịch vụ bạn tự nhập base URL): audio **được gửi** tới dịch vụ đó.
    Với Soniox, app xoá file và kết quả trên Soniox ngay sau khi lấy về.
  - tài khoản (không bắt buộc, đăng nhập bằng Google hoặc Microsoft): server của chúng tôi lưu email, mã tài khoản Google hoặc Microsoft, tên và phần "Về bạn và công việc".
    Không đăng nhập thì app chỉ hỏi server này xem có bản mới không, và gửi góp ý khi bạn tự viết.
  - góp ý (chỉ khi bạn bấm "Gửi góp ý…" trong menu hồ sơ rồi gửi): server của chúng tôi lưu nội dung bạn viết, email nếu bạn để lại, phiên bản app, hệ điều hành và ngôn ngữ của app, trong 400 ngày.
    Không kèm gì từ cuộc họp, file log hay tài khoản.
  - đồng bộ giữa các máy của bạn (Pro, chỉ chạy khi bạn bật): transcript, tóm tắt, "Ghi chú của tôi", thư mục, thuật ngữ, mẫu tóm tắt và danh bạ,
    kể cả đặc trưng giọng nói. "Ghi chú của tôi", thuật ngữ, mẫu tóm tắt và danh bạ có thể tắt riêng trong Cài đặt → Đồng bộ. API key chỉ đồng bộ khi bạn bật mục đó. Tất cả được **mã hoá trên máy bạn trước khi gửi**, chúng tôi không có khoá để đọc. File ghi âm không bao giờ được gửi.
    Server vẫn thấy tài khoản, số cuộc họp, dung lượng và thời điểm thay đổi. Nếu mất mã khôi phục và không còn máy nào đã bật đồng bộ,
    không ai mở lại được dữ liệu trên server.
  - Chúng tôi giữ gì, trong bao lâu và cách xoá: [gomnote.app/privacy](https://gomnote.app/privacy).
- Kết nối mạng khác, không mang theo gì về cuộc họp:
  - lần thiết lập đầu tải model (từ Hugging Face): chỉ tải về;
  - mỗi ngày một lần app hỏi server của chúng tôi (`https://notes.gomnote.app/v1/latest.json`) xem có bản mới không (chỉ gửi tên app + số phiên bản,
    không gửi tài khoản).
    Tắt bằng `"update": { "check": false }` trong `config.json`;
  - bản cài trên macOS sau đó tự tải bản mới (từ GitHub) và cài khi bạn thoát app. Chỉ muốn được báo: tắt "Tự động tải bản cập nhật" trong Cài đặt → Tuỳ chọn.
- Dataset (bản chép audio + transcript từng bước, để đo chất lượng) **tắt mặc định**. Bật bằng
  `"dataset": { "enabled": true }` trong `config.json`; khi bật, nó chỉ nằm trên máy bạn
  (`~/Library/Application Support/gomnote/dataset/`).
- **Hãy báo cho mọi người trong cuộc họp rằng bạn đang ghi âm.** Giọng nói là dữ liệu cá nhân
  (Luật Bảo vệ dữ liệu cá nhân, số 91/2025/QH15).
- Nên đeo tai nghe: không đeo thì mic thu cả tiếng loa. Khi tạo ghi chú, app lọc tiếng loa khỏi phần "Tôi" ngay trên máy; bản chép lúc đang ghi thì chưa lọc.

## Đóng góp

PR được chào đón: đọc [CONTRIBUTING.md](.github/CONTRIBUTING.md) trước. Tài liệu: [docs/](docs/README.md) (kiến trúc, thiết kế từng phần, viết bằng tiếng Anh);
quyết định đã chốt: [docs/decisions/](docs/decisions/). Trước PR đầu tiên bạn cần ký [CLA](.github/CLA.md) (bot sẽ hướng dẫn trong PR).
Quy tắc ứng xử: [CODE_OF_CONDUCT.md](.github/CODE_OF_CONDUCT.md).
Báo lỗ hổng bảo mật: [SECURITY.md](.github/SECURITY.md), đừng mở issue công khai.

## Thay đổi

[CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 betaloop. Phần mềm bên thứ ba: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
