# SwiftEdit — Trợ Lý Dựng Phim & Tải Nhạc DowStream cho Adobe Premiere Pro

**SwiftEdit** (tích hợp module tải nhạc **DowStream**) là CEP Extension dành cho **Adobe Premiere Pro (macOS & Windows)** giúp tải nhạc/video tốc độ cao, convert chuẩn dựng phim và tự động hóa các thao tác edit lặp lại ngay bên trong Premiere Pro.

---

## ✨ Tính Năng Chính

### 1. 🎵 DowStream • Tải Nhạc & Video (YouTube, Artlist, TikTok, FB, IG, SoundCloud)
- **Tìm kiếm YouTube trực tiếp** hoặc dán link bất kỳ (YouTube, TikTok, Facebook, Instagram, SoundCloud, link `.aac/.mp3/.mp4` trực tiếp).
- **Tích hợp Artlist 1-Click:** Kéo nút Bookmarklet `⬇️ Gửi Artlist → DowStream` lên Safari/Chrome; khi nghe bài nào trên `artlist.io`, bấm 1 click để gửi thẳng vào SwiftEdit trong Premiere Pro.
- **Xem trước & Cắt đoạn (Trim)** trực tiếp trên player trước khi tải, hỗ trợ hàng đợi tải nhiều file cùng lúc.
- **Xuất thẳng chuẩn dựng:** `WAV 48kHz PCM`, `MP3 320k`, `M4A AAC`, `FLAC`, `MP4 H.264 CFR (720p / 1080p / 2K / 4K)` và **Import vào Bin** hoặc **Chèn thẳng xuống Timeline**.

### 2. 🔄 Convert File Nội Bộ
- Kéo thả hoặc chọn file video/audio trên máy để chuyển nhanh sang `WAV 48kHz`, `MP3 320k`, `M4A`, `FLAC` hoặc ép chuẩn `MP4 CFR` (chống giật VFR từ điện thoại) bằng FFmpeg.

### 3. 🎬 Tiện Ích Edit (Premiere Pro Automation)
- **Hình & Khung:**
  - **Zoom In / Zoom Out & Xoay Mượt:** Đặt chuẩn 2 keyframe đầu – cuối theo đoạn cắt hoặc N giây đầu/cuối (tự tính theo Speed slow-mo), nút `↺` chỉ reset keyframe Zoom/Xoay mà giữ nguyên Position.
  - **Chia Khung Cân Đều (`1x2`, `2x2`, `2x3`, `3x3`, tùy chỉnh `NxM` + viền `px`):** Tự tính Crop + Scale + Position chuẩn cho nhiều video chồng lên nhau.
  - **Blur Nền 2 Bên & Vùng Phủ Nhanh:** Tạo nền mờ cho video dọc hoặc thả nhanh vùng Blur/Lumetri (hỗ trợ file `MaskMau.prproj` riêng).
  - **Chống Rung Thông Minh (Auto-Nest Slow-mo & Time Remapping):** Tự nhận diện clip thay đổi Speed hoặc Time Remapping để Nest riêng đúng clip Video (không dính Marker, không đè Audio) rồi gắn Warp Stabilizer (`50%`).
  - **Duyệt Clip & Soi Khung:** `◀ Clip Trước` / `Clip Sau ▶` / `🛡️ Chống Rung & Tiếp ▶`, `📐 Soi Hụt Khung` & `✨ Tự Sửa Khung` theo chuẩn **Fill Frame**, `📍 Tìm Clip Bin`, `🔊 Nhập Lại Audio Clip`, `🎬 Nhập Lại Video Clip`.
  - **Khung Chữ / Lower Third Nhanh:** Tạo sẵn 3 mẫu đồ họa `1920×1080` hoặc thả file `.mogrt` riêng ngay tại Playhead.
- **📈 EaseFlow (Làm Mượt Keyframe):**
  - Clone đầy đủ đồ thị Bezier & Spring (`Damping`, `Bounce`), kéo trực tiếp 2 tay cầm trên lưới, các preset `Default / Essentials / Apple` (`Smooth`, `Snappy`, `Spring`, `Bouncy`, `Boing`, `Overshoot`), chống đè khi Apply nhiều lần và có nút `↺ Reset` + `Undo`.
- **🎨 Đồng Bộ Màu (Lumetri Color):**
  - Copy & đồng bộ toàn bộ thông số Lumetri (gồm cả **Basic, Creative, Curves, Color Wheels, LUT**) sang mọi mảnh cắt cùng file gốc, kèm **6+ Ô Nhớ Màu Nhanh** (có nút `+ Thêm Ô`).
- **🎵 Beat & Âm Thanh:**
  - **Tự Tạo Beat Nhạc (DSP):** Dò BPM & tạo Beat Marker theo nhịp (giữ nguyên Marker của các bài nhạc trước), kèm nút cắt Razor trên V1 theo Beat.
  - **Giảm Nhạc Nền Theo Voice (Auto-Ducking):** Hỗ trợ chọn phạm vi (riêng clip đang chọn hoặc cả Track), chỉnh `Tăng dB`, `Hạ dB` (`-12 dB`), `Fade (s)` (`1s`), `Điểm neo` (`3–6`), căn mép Voice ở giữa điểm neo, và nút `↺ Hoàn Tác`.
  - **Cắt Khoảng Lặng & Lọc Gió/Thở/Sì Xèo:** Đặt ngưỡng `dB`, thời gian lặng tối thiểu, `Chừa biên (s)` và gắn `Highpass 90Hz + DeNoise`.
  - **Chuẩn Hóa Âm Lượng (Auto Loudness):** Đo sóng âm thực tế từng clip bằng FFmpeg `volumedetect` để cân đều Voice & Nhạc.
- **⌨️ Phím Tắt Nhanh (Global Hotkeys):**
  - Chạy nền native (**Swift Carbon** trên macOS / **Win32 RegisterHotKey** trên Windows), kiểm tra trùng phím trong file `.kys` của Premiere Pro trước khi gán.

---

## 📦 Cài Đặt (macOS & Windows)

Tải bộ cài mới nhất tại mục **[Releases](https://github.com/fast4gvpn/SwiftEdit/releases)**:

### 🍎 macOS (Apple Silicon / Intel)
1. Tải `SwiftEdit-1.8.0-Mac-Installer.dmg` (hoặc `Install SwiftEdit.pkg`).
2. Mở và chạy **`Install SwiftEdit.pkg`** (nhập mật khẩu máy để cài vào `/Library/Application Support/Adobe/CEP/extensions/` và tự bật `PlayerDebugMode`).
3. Khởi động lại **Adobe Premiere Pro** → vào menu **Window → Extensions → SwiftEdit**.

### 🪟 Windows (Windows 10 / 11 64-bit)
1. Tải `SwiftEdit-1.8.0-Win-Installer.zip` và giải nén toàn bộ thư mục.
2. Nhấp đúp file **`Install-SwiftEdit.bat`** (tự cài extension vào `%APPDATA%\Adobe\CEP\extensions\`, bật `PlayerDebugMode` Registry, biên dịch `dowstream-hotkey.exe` và tải sẵn `yt-dlp.exe` + `ffmpeg.exe`).
3. Khởi động lại **Adobe Premiere Pro** → vào menu **Window → Extensions → SwiftEdit**.

---

## 🧪 Phát Triển & Kiểm Thử

```bash
npm test
```
Chạy toàn bộ 13 unit & integration tests (cú pháp ES3/ASCII cho `host.jsx`, `easeCurves`, DSP beat detector, silence parser, `.kys` conflict checker, local FFmpeg & preview server).
