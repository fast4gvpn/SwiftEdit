# Phân Tích Kỹ Thuật & Phương Án Thiết Kế Tab "Tiện Ích Dựng (Edit Toolkit)" — DowStream

Tài liệu này phân tích tính khả thi thực tế trên **Adobe Premiere Pro 2024 / 2026 (macOS)** dựa trên giới hạn thật của **Standard ExtendScript DOM**, **QE DOM (`app.enableQE()`)**, **Node.js + FFmpeg**, và **macOS Native Helper**, nhằm đảm bảo mọi tính năng đưa vào đều chạy ổn định, không hứa ảo các hàm mà Premiere chặn.

---

## 1. Phân Tích & Phương Án Chi Tiết Cho 7 Nhóm Yêu Cầu

### 1.1. Zoom In / Zoom Out & Xoay Video (Motion Keyframes)
- **Đánh giá tính khả thi**: **Khả thi 100%** qua ExtendScript chuẩn (`Motion > Scale`, `Position`, `Rotation` với `setTimeVarying(true)`, `addKey()`, `setValueAtKey()`).
- **Ý kiến & Phương án tối ưu**:
  - Không chỉ cho nhập `%` khô khan mà nên chia thành **Chế độ thời gian + Kiểu chuyển động**:
    1. **Phạm vi thời gian**:
       - `Toàn bộ clip` (Ken Burns mượt từ đầu đến cuối — rất hợp ảnh/cảnh toàn sân khấu).
       - `Đầu clip` (`0.5s`, `1s`, `2s`, `3s` đầu — tạo nhịp vào cảnh).
       - `Cuối clip` (`1s`–`3s` cuối — dẫn sang cảnh kế tiếp).
       - `Jump-cut tĩnh` (tăng ngay `Scale = 115%` hoặc `120%` không keyframe để che vết cắt phỏng vấn/MC).
    2. **Đơn vị & Kiểu kết hợp**:
       - Nhập biên độ `% Scale` (VD: `100% → 115%` cho Zoom In, `115% → 100%` cho Zoom Out — **tự động nhân hệ số theo Scale gốc hiện tại** nếu clip 4K đang để `50%` trên timeline 1080p thì sẽ zoom `50% → 57.5%`, tránh lỗi phóng vọt lên `100%`!).
       - Tùy chọn **Kết hợp Xoay (`Rotation`)**: VD `+2°`, `-2°`, `+5°` (hiệu ứng nghiêng nhẹ năng động cho MV/highlight).
       - Nội suy mượt (**Smooth Curve**): Do ExtendScript hạn chế kéo tay đòn Bezier sâu, script sẽ tự nội suy 4–5 điểm keyframe theo đường cong Ease-In-Out để chuyển động mượt tự nhiên thay vì khựng tuyến tính.
       - Kèm nút **`Reset Motion`** đưa toàn bộ clip đang chọn về gốc trong 1 chạm.

---

### 1.2. Chống Rung Hàng Loạt (Warp Stabilizer) & Bài Toán Clip Slow-motion
- **Đánh giá tính khả thi & Rào cản thực tế**:
  - QE DOM gắn được `Warp Stabilizer` lên nhiều clip cùng lúc (`qeClip.addVideoEffect(...)`) và chỉnh được thông số `Smoothness` (ví dụ hạ từ `50%` mặc định gây méo hình xuống `7%–10%` tự nhiên).
  - **2 điểm bạn lăn tăn hoàn toàn chính xác**:
    1. *Không phải clip nào trên timeline cũng cần chống rung* (cảnh chân máy/tripod mà chống rung sẽ bị nhão hình và nặng file).
    2. *Clip đã thay đổi tốc độ (`Speed != 100%`, slow-mo)* thì Premiere báo lỗi đỏ bắt buộc phải **Nest (Subsequence)** trước mới cho chạy Warp Stabilizer. Ngoài ra, ExtendScript không có hàm bấm nút `Analyze` hộ nếu Premiere yêu cầu phân tích lại trên một số Subsequence phức tạp.
- **Phương án giải quyết hợp lý nhất**:
  1. **Không quét mù cả Timeline — Chế độ `Smart Stabilize cho các clip đang chọn`**:
     - Khi bạn chọn 5–15 clip cầm tay cần chống rung và bấm **`Chống rung thông minh`** (cài sẵn `Smoothness = 8%`):
       - Nếu clip tốc độ `100%`: gắn thẳng `Warp Stabilizer` (Premiere tự chạy phân tích nền).
       - Nếu phát hiện clip đang **Slow-mo / Đổi tốc độ (`getSpeed() !== 1`)**: script **tự động tạo Subsequence (Auto-Nest)** đúng khoảng cắt của clip đó, đặt lại vào đúng vị trí & track cũ trên Timeline, rồi gắn `Warp Stabilizer` lên Subsequence vừa tạo!
  2. **Thêm công cụ `Rà Soát Chống Rung & Slow-mo (Timeline Inspector)`**:
     - Bấm 1 nút để liệt kê danh sách các clip trên Sequence (kèm trạng thái: *Đang Slow 50%*, *Đã có Warp*, *Chưa có Warp*). Bấm vào dòng nào trên panel là Playhead nhảy tới đúng clip đó trên Timeline để bạn nhìn 1 giây rồi quyết định bấm chống rung hay bỏ qua — tiết kiệm tối đa công rà timeline thủ công.

---

### 1.3. Đồng Bộ Màu Các Đoạn Cắt Rời Cùng File Gốc (Thay Cho Đi Tìm & Clone Màu)
- **Đánh giá tính khả thi**: **Khả thi 100% — đây sẽ là một trong những tính năng tiết kiệm thời gian nhất!**
- **Phân tích vấn đề của bạn**: Khi dựng nhiều góc máy (cưới, sự kiện, tiết mục văn nghệ, phỏng vấn), 1 file gốc `C0015.MP4` bị cắt thành 20 mảnh nằm rải rác từ đầu đến cuối bài. Mỗi lần tinh chỉnh lại màu góc máy đó lại phải lướt timeline tìm mảnh cũ để Copy → Paste Attributes rất dễ sót.
- **3 phương án kết hợp (đề xuất làm cả 3 trong 1 mục gọn gàng)**:
  1. **`Sync Màu Cùng File Gốc` (1 Click — Giải quyết trúng đích)**:
     - Bạn chỉnh `Lumetri Color` ưng ý trên **bất kỳ 1 mảnh nào** đang đứng ở Playhead.
     - Bấm **`Đồng bộ mọi mảnh cùng Source`**: Script đối chiếu `projectItem.nodeId`, tìm toàn bộ các mảnh cắt có cùng file gốc trên Sequence (có tùy chọn *Chỉ từ Playhead trở đi* hoặc *Toàn bộ Sequence*) và tự sao chép toàn bộ thông số `Lumetri Color` sang trong chưa tới 1 giây.
  2. **`Bảng Nhớ 4 Ô Màu Nhanh (Color Memory Slots)`**:
     - Lưu màu đang chỉnh vào 4 nút nhớ trên panel: `Cam Toàn`, `Cam Cận`, `Cam Sân Khấu`, `Ngoại Cảnh`. Chọn bất kỳ nhóm clip nào khác file gốc nhưng cùng góc đèn → bấm 1 nút là áp màu ngay.
  3. **`Auto-Label Theo File Gốc / Thư Mục Camera`**:
     - Tự tô màu nhãn (Label Color) giống nhau cho các đoạn cắt cùng file gốc trên Timeline để nhìn bằng mắt thường là phân biệt được ngay góc máy nào với góc máy nào.

---

### 1.4. Tự Ghép Khung Hình Chia Đều (`2x2`, `1x2`, `2x3`, `3x3`, `NxM` — Tự Cân Tỉ Lệ & Tự Crop)
- **Đánh giá tính khả thi**: **Khả thi 100% bằng toán học `Motion (Position + Scale)` + hiệu ứng `Crop`**.
- **Phương án thực hiện chuẩn xác (không méo hình, không lệch tâm)**:
  - **Cách thao tác của bạn**: Xếp chồng `N` clip lên các track `V1 → VN` tại cùng thời điểm và quét chọn chúng → bấm chọn sơ đồ lưới: `1x2` (2 cột dọc), `2x1` (2 hàng ngang), `2x2` (4 góc 50%), `2x3` (6 ô), `3x3` (9 ô), hoặc tự nhập `Số hàng x Số cột` + `Viền ngăn cách (Gap: 0px – 16px)`.
  - **Thuật toán xử lý tự động**:
    1. Đọc độ phân giải Sequence `(SeqW, SeqH)` và độ phân giải gốc của từng clip `(ClipW, ClipH)`.
    2. Chia khung hình thành các ô bằng nhau tuyệt đối `(CellW, CellH)` trừ đi phần viền `Gap`.
    3. Tính **`Scale` đồng nhất kiểu lấp đầy ô (`Cover`)**:
       $$\text{Scale} = \max\left(\frac{\text{CellW}}{\text{ClipW}}, \frac{\text{CellH}}{\text{ClipH}}\right) \times 100$$
       → Đảm bảo hình không bao giờ bị kéo dãn méo mặt dù clip gốc là 4K, 1080p hay video dọc!
    4. Nếu tỉ lệ ô khác tỉ lệ clip gốc (ví dụ lưới `1x2` chia đôi màn ngang thành 2 cột đứng `960x1080`), script tự động gắn hiệu ứng **`Crop`** lên từng clip và tính chính xác `% Left, Right, Top, Bottom` để cắt gọn phần thừa đúng biên giới ô đó.
    5. Đặt `Position` của từng clip vào đúng tâm ô tương ứng (theo thứ tự từ track dưới lên track trên hoặc trái qua phải, trên xuống dưới).

---

### 1.5. Blur 2 Bên & Giải Pháp Cho Mask Vùng (Blur / Màu) Trên Premiere 2026
- **Phân tích rạch ròi 2 trường hợp**:
  1. **Blur lấp nền 2 bên cho video dọc / ảnh 4:3 (`Blur Nền 2 Bên`)**:
     - **Không hề thừa — cực kỳ tiện!** Chỉ 1 click: Script tự đẩy clip chính lên 1 track, nhân bản 1 lớp lót ở track ngay dưới, phóng to lớp dưới lấp kín màn ngang (`Scale ~185%`), gắn `Gaussian Blur` (`Blurriness = 65`, bật `Repeat Edge Pixels`), giữ nguyên clip nét ở giữa. Tiết kiệm 5–6 thao tác lặp lại mỗi lần chèn clip dọc.
  2. **Blur 1 vùng hoặc Chỉnh màu 1 vùng (Vướng thao tác tạo & kéo Mask trên Premiere 2026)**:
     - **Giới hạn thật của Premiere API**: Adobe **không mở API ExtendScript để tạo Mask con bên trong Effect** và không cho nạp file `.prfpset` bằng code.
     - **2 đề xuất vượt rào cực gọn cho bản 2026**:
       - **Đề xuất A — Dùng bộ Template Adjustment Layer gắn sẵn Mask (`Pre-Masked Assets` — Khuyên dùng nhất!)**:
         - Ta đóng gói sẵn 1 file `dowstream_masks.prproj` siêu nhẹ (~30 KB) bên trong extension, chứa sẵn các Adjustment Layer đã tạo sẵn Mask tròn / Mask chữ nhật mềm biên cho **Gaussian Blur** và **Lumetri Color**.
         - Khi bạn bấm nút **`+ Vùng Blur Sẵn Mask`** hoặc **`+ Vùng Màu Sẵn Mask`** trên panel: Script tự nhập Adjustment Layer đã gắn sẵn Mask đó và đặt ngay lên trên Playhead! Bạn chỉ việc bấm vào hiệu ứng và cầm khung Mask kéo tới mặt/vật thể trên màn hình — **bỏ qua hoàn toàn bước tạo Mask và kéo thả Mask vào Effect rối rắm trên bản 2026!**
       - **Đề xuất B — Khoanh vùng nhanh bằng `Crop + Edge Feather`** trên lớp nhân bản (không dùng hệ thống Mask mới của 2026, rất nhẹ máy khi chỉ cần làm mờ hoặc dìm tối 4 góc / nửa trên / nửa dưới bầu trời).

---

### 1.6. Tự Tạo Beat Nhạc Lên Timeline (Giống BeatEdit Nhưng Gọn & Thông Minh Hơn)
- **Đánh giá tính khả thi**: **Khả thi 100%** (tận dụng trực tiếp `ffmpeg` + Node.js có sẵn trong DowStream).
- **Lý do BeatEdit hay gây khó chịu**: BeatEdit mặc định bắt toàn bộ các phách nhỏ (kể cả hi-hat/snare phụ) nên rải hàng trăm marker dày đặc trên timeline rất rối mắt khi dựng video thường.
- **Phương án thiết kế Beat Detector riêng cho DowStream**:
  1. Chọn clip nhạc ngay trên Timeline → bấm **`Đọc Nhạc Đang Chọn`**.
  2. `ffmpeg` trích xuất đúng đoạn nhạc từ `In → Out` trên Timeline ra dữ liệu sóng âm mono (`< 0.3s`), thuật toán DSP đo năng lượng dải trầm (Low-pass Kick/Bass) & Spectral Flux để tìm **BPM** và vị trí từng nhịp phách chuẩn xác.
  3. **Bộ lọc chống rối (điểm ăn tiền hơn BeatEdit)**:
     - Chọn mật độ trước khi chèn:
       - `Chỉ nhịp mạnh / Đầu khuông (1/4 - Thưa, cực hợp cắt cảnh cưới/vlog/MV chậm)`
       - `Vừa phải (1/2 - 2 phách 1 marker)`
       - `Đầy đủ từng nhịp (1/1 - Dựng giật beat nhanh / TikTok)`
       - `Chỉ bắt tiếng Trống mạnh / Điểm Drop (Sensitivity Slider)`
     - Hiện trước: *"Phát hiện ~124 BPM • Sẽ tạo 38 markers"* → ưng ý mới bấm **`Chèn Marker`**.
     - Gắn màu Marker riêng biệt (VD: màu Xanh ngọc cho nhịp thường, Đỏ cho điểm cao trào) kèm nút **`Xóa riêng Marker Beat`** (không xóa nhầm các marker ghi chú màu Vàng/Trắng của bạn!).

---

### 1.7. Phím Tắt Nhanh Kiểu Blink.io & Kiểm Tra Trùng Phím Tắt Premiere
- **Phân tích kỹ thuật thẳng thắn (cực kỳ quan trọng)**:
  - Trong Premiere Pro, khi chuột đang đặt ở **Timeline**, Premiere giữ quyền bàn phím nên một panel CEP thông thường sẽ **không nhận được phím `F2`** nếu không có bộ lắng nghe phím ở cấp hệ điều hành.
- **Phương án thực hiện hoàn chỉnh trên macOS**:
  1. **Native macOS Shortcut Listener siêu nhẹ (`dowstream-hotkey`, viết bằng Swift ~40 KB)**:
     - Chạy ngầm nhẹ nhàng chỉ kích hoạt khi cửa sổ đang mở phía trước là **Adobe Premiere Pro**.
     - Khi bạn bấm `F2` ngay lúc đang cắt trên Timeline → thực thi tức thì hành động bạn đã gán (thêm `Warp Stabilizer`, thêm `DeNoise`, gắn `Cross Dissolve`, `Zoom In`, `Sync Màu`...) mà **không cần click chuột sang panel DowStream**!
  2. **Gán được mọi Effect có sẵn trong Premiere + Tiện ích DowStream**:
     - Đọc danh sách toàn bộ Video Effects (`qe.project.getVideoEffectList()`) và Audio Effects (`qe.project.getAudioEffectList()`) có trên máy bạn (gồm cả plugin cài thêm) vào ô tìm kiếm để bạn chọn và gán phím tắt bất kỳ.
  3. **Kiểm tra trùng phím tắt thực tế với Premiere Pro (`Shortcut Conflict Checker`)**:
     - Đọc trực tiếp file cấu hình phím tắt `.kys` đang dùng của bạn tại `~/Documents/Adobe/Premiere Pro/<24.0|26.0>/Profile-*/Mac/*.kys` (kết hợp bảng phím mặc định của Premiere).
     - Ngay khi bạn nhấn thử phím muốn gán (VD: `C`, `V`, `Cmd+D`, `F2`...), giao diện báo ngay:
       - ❌ **Trùng**: *"`C` đang gán cho `Razor Tool` trong Premiere Pro"*
       - ✅ **An toàn**: *"`F2` chưa gán cho lệnh nào trong Premiere Pro"*

---

## 2. Đề Xuất Bổ Sung Các Tiện Ích Thực Chiến Giúp Giảm Lặp Lại Khi Edit

Ngoài 7 mục bạn nêu, dựa trên đúng gu dựng thực tế của bạn (ghép nhiều source cam, xử lý nhạc/beat, nhiều cắt ghép lặp lại), mình đề xuất thêm **5 nút tiện ích nhỏ nhưng cực "đắt"**:

1. **`Scale Chuẩn Hóa Khung Hình Hàng Loạt (Smart Fit / Fill Frame)`**:
   - Khi timeline 1080p trộn lẫn clip quay 4K, 2.7K và 1080p, tính năng *Set to Frame Size* mặc định nhiều lúc dễ nhầm với *Scale to Frame Size* (làm giảm nét khi zoom). Nút này tự tính `Scale` chuẩn xác (`50%` cho 4K trên 1080p) cho hàng loạt clip trước khi chạy hiệu ứng Zoom!
2. **`Xóa Mọi Khoảng Trống Trên Timeline (Close All Gaps)`**:
   - Sau khi lọc cảnh (cắt bỏ đoạn thừa) để lại hàng chục khoảng hở trên Timeline → 1 nút dồn khít toàn bộ mà không cần chọn từng khoảng trống bấm Delete.
3. **`Tạo Nhanh Adjustment Layer / Black Video Ngay Trên Playhead (1 Click)`**:
   - Tự tạo và đặt luôn Adjustment Layer dài đúng bằng khoảng `In–Out` hoặc phủ đúng lên trên các clip đang bôi đen — bỏ hẳn 5–6 bước tạo thủ công trong Project Bin.
4. **`Auto Ducking Nhạc Nền Dưới Giọng Nói / MC`**:
   - Chọn track lời thoại (`A1`) và track nhạc nền (`A2`) → tự đặt keyframe hạ nhẹ nhạc nền xuống `-16dB` ở những chỗ có tiếng nói và nâng lại `0dB` ở đoạn nghỉ nhạc!
5. **`Tự Cắt / Tự Trải Clip Theo Marker Beat (Cut / Sequence to Beat)`**:
   - Đi cặp với tính năng tạo Beat ở mục 1.6: có thể bấm tự cắt (Razor) một dải B-roll/Adjustment Layer đúng vào các vạch Beat vừa tạo!

---

## 3. Lộ Trình Triển Khai Đề Xuất (Chia Gọn Theo Độ Ưu Tiên Để Dễ Test)

Để tránh nhồi một lúc quá đồ sộ khó kiểm soát chất lượng, mình đề xuất dựng Tab thứ 3 **`Tiện Ích Edit`** theo 2 chặng liền mạch:

- **Chặng 1 (Cốt lõi Timeline & Hình ảnh/Âm thanh — chạy ngay trong CEP không cần quyền hệ thống phụ)**:
  1. **Zoom In / Out / Xoay** (đầu clip, cuối clip, toàn clip, jump-cut, tự nhân theo Scale gốc).
  2. **Ghép lưới khung hình tự động** (`1x2`, `2x1`, `2x2`, `2x3`, `3x3`, tùy chỉnh `NxM` + `Gap` + tự `Crop` cân đều).
  3. **Đồng bộ màu cùng File Gốc (`Sync by Source`) + 4 Ô Nhớ Màu + Auto-Label theo Source**.
  4. **Blur nền 2 bên + Chèn nhanh Vùng Blur / Vùng Màu gắn sẵn Mask** (vượt lỗi rườm rà Mask bản 2026).
  5. **Tạo Beat Nhạc thông minh lên Timeline** (lọc nhịp `1/4`, `1/2`, `1/1`, độ nhạy Bass, xóa nhanh Marker Beat).
  6. **Chống rung thông minh** (tự Auto-Nest nếu gặp clip Slow-mo + bảng rà soát clip trên Timeline) + các nút nhanh (`Close Gaps`, `Adjustment Layer 1 chạm`, `Smart Fit`).
- **Chặng 2 (Hệ thống Phím tắt Toàn cục + Check trùng `.kys`)**:
  7. Giao diện gán phím tắt cho mọi Effect / Transition / Tiện ích + Bộ đọc file `.kys` báo trùng phím Premiere + Native macOS Hotkey Helper (`F1–F12` / tổ hợp phím ăn ngay khi đang đứng ở Timeline).
