# DowStream — Tài Liệu Khảo Sát, Ý Tưởng & Checklist Yêu Cầu

## 1. Kết Quả Khảo Sát Môi Trường & Công Nghệ

### Môi trường thực tế trên máy phát triển
- **Hệ điều hành**: macOS 26.3.1 (Apple Silicon `arm64`)
- **Adobe Premiere Pro đã cài**:
  - Adobe Premiere Pro 2024 (`PlugPlug.framework` v11.5.3.132 → **CEP 11 / CSXS 11**)
  - Adobe Premiere Pro 2026 (`PlugPlug.framework` v12.0.1.2 → **CEP 12 / CSXS 12**)
- **Thư mục cài CEP hệ thống**: `/Library/Application Support/Adobe/CEP/extensions/`
- **Công cụ build macOS sẵn có**: `node` (v24.10.0), `npm` (v11.6.0), `python3` (3.9.6), `pkgbuild`, `productbuild`, `hdiutil`, `codesign`, `brew`
- **Trạng thái `PlayerDebugMode`**: Chưa bật cho `CSXS.11` / `CSXS.12` (cần cấu hình trong `postinstall` của `.pkg` để Premiere nhận extension không cần ký Adobe Exchange).

### Kiến trúc kỹ thuật phù hợp
1. **Adobe CEP (Common Extensibility Platform) thay vì UXP**:
   - UXP trên Premiere Pro mới xuất hiện và hạn chế khả năng gọi trực tiếp binary local (`yt-dlp`, `ffmpeg`) hoặc dùng `com.adobe.cep.dnd.file.0`.
   - **CEP 11 (`RequiredRuntime CSXS 11.0`)** chạy ổn định trên cả **Premiere Pro 2024 lẫn 2026**, hỗ trợ `--enable-nodejs` + `--mixed-context` để gọi trực tiếp `child_process` (`yt-dlp`, `ffmpeg`), lưu cache/history local, và kéo-thả file ra Premiere (`com.adobe.cep.dnd.file.0`) hoặc chèn trực tiếp vào Timeline qua ExtendScript (`CSInterface.evalScript`).
2. **Engine tải & convert độc lập (Self-contained Binaries)**:
   - Tích hợp sẵn `yt-dlp` (tải audio/video, lấy metadata, tìm kiếm YouTube) và `ffmpeg` (chuyển đổi chuẩn **WAV 48kHz PCM** đồng bộ khung hình Premiere, MP3 320kbps, M4A, MP4 Constant Frame Rate).
   - Người dùng cuối cài `.pkg` xong dùng được ngay mà không phải tự cài Homebrew hay Python.

---

## 2. Ý Tưởng Sản Phẩm: **DowStream**

Một panel tích hợp trực tiếp trong Adobe Premiere Pro (`Window > Extensions > DowStream`), thay thế hoàn toàn việc alt-tab ra trình duyệt hoặc web convert:

- **Tab 1 — Tải từ URL / Tìm kiếm**:
  - Dán link YouTube / SoundCloud / TikTok / Instagram / URL media trực tiếp, hoặc nhập từ khóa để tìm kiếm ngay trong panel.
  - Xem trước thông tin video (thumbnail, tiêu đề, kênh, thời lượng, lượt xem) và nghe thử audio/video trước khi tải.
  - Chọn định dạng xuất: `WAV 48kHz (Premiere Pro)`, `MP3 320kbps`, `M4A (AAC)`, `MP4 1080p (CFR)`.
  - Tùy chọn: Chỉ tải về bin `DowStream Downloads`, hoặc tải xong tự động chèn ngay tại Playhead trên Timeline.
- **Tab 2 — Convert File Nhạc / Video Local**:
  - Kéo-thả hoặc chọn file local (`.mp4`, `.mov`, `.mkv`, `.webm`, `.m4a`, `.flac`, `.ogg`, `.mp3`, `.aac`) để tách nhạc sang `WAV 48kHz` / `MP3 320kbps` hoặc chuẩn hóa video sang `MP4 CFR` chống lệch tiếng.
- **Popup / Drawer — Recent Downloads**:
  - Hiển thị lịch sử file vừa tải/convert (ảnh thumbnail, nguồn, badge định dạng `WAV`/`MP3`/`MP4`, thời gian).
  - Hỗ trợ **kéo thả (`Drag to timeline / Project`)** bằng `com.adobe.cep.dnd.file.0` và nút bấm nhanh **+ Timeline** / **+ Bin** / **Mở thư mục**.
- **Cài đặt & Chẩn đoán**:
  - Chọn thư mục lưu mặc định (`~/Movies/DowStream Downloads` hoặc lưu cạnh file `.prproj` đang mở).
  - Kiểm tra trạng thái binary (`yt-dlp`, `ffmpeg`), xóa lịch sử, không giới hạn lượt tải mỗi ngày.

---

## 3. Checklist Yêu Cầu Kỹ Thuật

### A. Cấu trúc CEP Extension (`com.dowstream.premiere`)
- [ ] `CSXS/manifest.xml` chuẩn CEP 11 (`PPRO [22.0,99.9]`, `CSXS 11.0`, `--enable-nodejs`, `--mixed-context`, `--allow-file-access`)
- [ ] `lib/CSInterface.js` tương thích CEP 11/12 & đồng bộ giao diện tối Premiere Pro
- [ ] `jsx/host.jsx` ExtendScript:
  - [ ] Tạo/tìm bin `DowStream Downloads` trong Project Panel
  - [ ] `importFiles` an toàn (tránh import trùng lặp cùng đường dẫn)
  - [ ] Chèn clip vào Active Sequence tại Playhead (`getPlayerPosition`)
  - [ ] Lấy thư mục `.prproj` hiện tại (nếu project đã lưu)
- [ ] Giao diện HTML/CSS/JS dark-mode chuyên nghiệp (URL/Search, Preview Card, Convert Local, Recent Downloads, Settings)

### B. Media Engine (`yt-dlp` + `ffmpeg`)
- [ ] Tìm binary ưu tiên trong `binaries/` của extension → fallback `/opt/homebrew/bin`, `/usr/local/bin`
- [ ] Fetch metadata JSON & tìm kiếm `ytsearch` không cần API key
- [ ] Tải & convert chuẩn Premiere Pro (`WAV 48000Hz pcm_s16le`, `MP3 320k`, `M4A 256k`, `MP4 CFR`)
- [ ] Theo dõi tiến trình real-time (`%`, tốc độ, trạng thái converting) + nút Hủy tiến trình
- [ ] Convert file local (tách nhạc từ video, chuyển đổi định dạng audio, chuẩn hóa CFR)
- [ ] Lưu lịch sử downloads JSON vào `~/Library/Application Support/DowStream/history.json`

### C. Kiểm tra & Thử nghiệm
- [ ] Unit/Integration test cho `mediaEngine.js` (resolve binary, build ffmpeg args, parse yt-dlp progress, history persistence)
- [ ] Test chạy thử local Convert bằng `ffmpeg` thật (tạo file audio test → convert WAV 48kHz & MP3 320k → xác minh codec/sample rate bằng `ffprobe` hoặc `ffmpeg`)
- [ ] Test tải/fetch metadata thật từ internet qua `yt-dlp` (nếu có mạng)
- [ ] Kiểm tra cú pháp ExtendScript (`jsx/host.jsx`) và cấu trúc `CSXS/manifest.xml`
- [ ] Test giao diện & server xem trước panel (`preview-server.js`) trên trình duyệt

### D. Đóng gói bộ cài macOS (`.pkg` & `.dmg`)
- [ ] Chuẩn bị `binaries/` (`yt-dlp` + `ffmpeg` arm64 thực thi độc lập, `chmod +x`)
- [ ] Script `postinstall` cài vào `/Library/Application Support/Adobe/CEP/extensions/com.dowstream.premiere`, cấp quyền `755` và bật `PlayerDebugMode = 1` cho `CSXS.10`–`CSXS.13`
- [ ] Đóng gói `Install DowStream.pkg` bằng `pkgbuild` (và `productbuild` nếu cần giao diện installer đầy đủ)
- [ ] Tạo file `Read Me.txt` hướng dẫn cài đặt & sử dụng rõ ràng
- [ ] Đóng gói `dist/DowStream-1.0.0-Mac-Installer.dmg` bằng `hdiutil`
- [ ] Kiểm tra cấu trúc `.pkg` (`pkgutil --payload-files`) và mount thử `.dmg` xác nhận toàn vẹn
