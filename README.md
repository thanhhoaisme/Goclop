# Lớp học hạnh phúc 4K (happy-class-4k)

MVP một trang web, hai giao diện:

- **Học sinh:** K1 Kết nối · K2 Sẻ chia · K3 Khích lệ (bảng tin khoảnh khắc + Ghép đội học tập) · K4 Kỷ luật tự giác.
- **GVCN:** Dashboard quản trị học sinh, lịch hẹn, hộp thư tâm sự kín, check-in cảm xúc, kiểm duyệt bảng tin và kiểm duyệt bài ghép đội.

Stack: Node.js 20+ · Express · HTML/CSS/JavaScript thuần · Supabase PostgreSQL · WebSocket (`ws`) cho cập nhật realtime · Gemini API (tùy chọn, luôn có fallback).

## 1. Cài đặt từ đầu

### Bước 1 — Chuẩn bị

Cài Node.js phiên bản 20 trở lên. Mở terminal trong thư mục `happy-class-4k`:

```bash
npm install
```

### Bước 2 — Tạo bảng trên Supabase

- Mở Supabase Dashboard của project.
- Chọn **SQL Editor → New query**.
- **Cài mới:** mở `schema.sql`, copy toàn bộ nội dung và chạy.
- Kiểm tra **Table Editor** có các bảng: students, appointments, emotional_checkins, checkin_answers, confessions, posts, post_reactions, post_comments, help_requests, student_notes, weekly_reflections, class_announcements, app_settings, study_groups, study_group_members, study_group_reports.

`schema.sql` bật RLS và không tạo quyền truy cập công khai cho anon/authenticated. Trình duyệt không kết nối database trực tiếp. Mọi query đi qua Express sau khi middleware xác thực vai trò.

### Bước 2b — Nâng cấp database đã có (migration)

Project không dùng công cụ migration; các file trong `migrations/` là SQL chạy tay trong SQL Editor, **chỉ dành cho database đã tạo từ bản schema cũ**. Không chạy lại toàn bộ `schema.sql` trên database đang dùng (các lệnh `create trigger` cũ sẽ báo trùng).

| File | Nội dung | Chạy khi |
|---|---|---|
| `migrations/001_study_groups.sql` | Tạo `study_groups`, `study_group_members`, `study_group_reports`, index, trigger, bật RLS | Database chưa có tính năng Ghép đội |

Database tạo trước khi bỏ nhãn bài đăng K3 cần chạy thêm lệnh sau (an toàn khi chạy lại):

```sql
alter table public.posts drop column if exists tag;
```

### Bước 3 — Tạo .env

Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

macOS/Linux:

```bash
cp .env.example .env
```

Mở `.env` và điền:

```env
PORT=3000
NODE_ENV=development
APP_ORIGIN=http://localhost:3000
SUPABASE_URL=https://wvskkgzsalkkitcwzdju.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_fvbCRjvggF6p3MdHwtRbBg_bgfUhPZF
SUPABASE_DB_PASSWORD=YOUR_DATABASE_PASSWORD
DATABASE_URL=postgresql://postgres:YOUR_DATABASE_PASSWORD@db.wvskkgzsalkkitcwzdju.supabase.co:5432/postgres
JWT_SECRET=PUT_A_RANDOM_SECRET_WITH_AT_LEAST_32_CHARACTERS_HERE
ADMIN_USERNAME=teacher
ADMIN_PASSWORD=PUT_A_STRONG_DEMO_PASSWORD_HERE
GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.8-flash
```

Lưu ý:

- `SUPABASE_DB_PASSWORD` là mật khẩu database; **không commit hoặc gửi `.env` cho người khác**.
- `DATABASE_URL` cần chứa mật khẩu thật, không giữ nguyên `YOUR_DATABASE_PASSWORD`. Nếu mật khẩu có ký tự đặc biệt trong URL, hãy URL-encode phần mật khẩu.
- `SUPABASE_PUBLISHABLE_KEY` là public/publishable key. Trong bản MVP này nó được giữ trong cấu hình để tiện mở rộng; code database hiện tại dùng `pg` kết nối thẳng PostgreSQL từ backend, không gọi Supabase Data API.
- Đổi `JWT_SECRET` thành chuỗi ngẫu nhiên riêng và đổi `ADMIN_PASSWORD` trước khi chia sẻ app.
- `GEMINI_API_KEY` có thể để trống. Khi trống, mất mạng, lỗi API hoặc hết quota, K2 tự dùng bộ câu hỏi mẫu.

### Bước 4 — Kiểm tra kết nối và chạy server

```bash
npm run check
npm test
npm run dev
```

Hoặc chạy:

```bash
npm start
```

Mở:

- Học sinh: http://localhost:3000
- Giáo viên: http://localhost:3000/admin.html
- Kiểm tra backend/database: http://localhost:3000/api/health

Tài khoản GVCN lấy từ `ADMIN_USERNAME` và `ADMIN_PASSWORD` trong `.env`. Tài khoản học sinh được tạo tại màn hình **Tạo tài khoản**.

### Kiểm thử tự động (`npm test`)

`npm test` chạy `test/study-groups.test.js` trên một PostgreSQL chạy trong bộ nhớ (PGlite, devDependency), dùng chính `schema.sql`. **Không kết nối Supabase và không ghi dữ liệu thật.** Bộ test khởi động app thật (Express + WebSocket) và kiểm tra: tạo bài, tự join bài của mình, join trùng, vượt capacity, join bài đã đóng/đủ người, chỉ chủ bài được duyệt, chặn truy cập ngoài lớp, ẩn/hiện liên hệ theo quyền, chuyển Đã ghép đủ, rời nhóm, đóng/xóa bài, báo cáo, kiểm duyệt của GVCN, escape HTML và sự kiện realtime (không chứa dữ liệu liên hệ).

## 2. Cấu hình Supabase và RLS

Ứng dụng dùng thư viện `pg` để kết nối PostgreSQL ở phía server. Các thông tin kết nối database không được đưa xuống HTML/JavaScript của trình duyệt.

Trong cấu hình mặc định, `DATABASE_URL` dùng database role `postgres`; role này có quyền quản trị và có thể bỏ qua RLS. Do đó, việc query từ Node.js không cần thêm Supabase Secret key. RLS vẫn được bật để các request đi qua Supabase Data API bằng anon/authenticated không vô tình đọc được dữ liệu riêng tư.

**Không thêm policy kiểu `USING (true)` cho bảng confessions, students, appointments, checkin_answers hoặc các bảng study_group\*.** Điều đó có thể làm lộ dữ liệu học sinh.

Nếu gặp lỗi kết nối:

- `ENETUNREACH`, `ECONNREFUSED` hoặc lỗi IPv6: mở Supabase Dashboard → **Connect** → chọn **Session pooler**, copy nguyên connection string và thay `DATABASE_URL`. Direct connection thường yêu cầu IPv6; Shared Session Pooler là lựa chọn phù hợp cho mạng IPv4.
- `password authentication failed`: kiểm tra/reset Database Password trong Supabase, sau đó cập nhật cả `SUPABASE_DB_PASSWORD` và `DATABASE_URL`.
- `relation does not exist`: chạy `schema.sql` (cài mới) hoặc file migration tương ứng (database cũ) trong đúng project.
- Lỗi quyền SQL khi dùng role khác: kiểm tra role/grants đang dùng. Không vội thêm Secret key vào frontend. Nếu chuyển sang Supabase Data API, cần thiết kế JWT/RLS policy cho từng bảng; Secret key chỉ dùng server-side, không bao giờ đưa vào browser.

**Lưu ý production:** dùng `postgres` trong `DATABASE_URL` là cách đơn giản để test MVP. Trước khi triển khai thật, nên tạo role database riêng với quyền tối thiểu, kiểm thử RLS/policy kỹ, bổ sung backup/retention và chuyển media sang Supabase Storage private bucket có policy phù hợp.

## 3. Kiểm thử từng phân hệ

### K1 — Kết nối

- Tạo một tài khoản học sinh với họ tên, lớp, email, SĐT/Zalo, biệt danh và mật khẩu.
- Mở **K1 · Kết nối**: hồ sơ, số ngày đếm ngược và thông báo sẽ hiển thị.
- Tại Admin → **Thông tin lớp**, cập nhật ngày thi, lịch ôn tập tuần và thông báo. Quay lại trang học sinh để kiểm tra.
- Gửi lịch hẹn bằng Zalo hoặc gặp trực tiếp. Admin → **Lịch hẹn 1-1** cập nhật trạng thái Mới / Đã liên hệ Zalo / Đã gặp trao đổi.

### K2 — Sẻ chia

- Chọn một trong năm mức pin cảm xúc.
- Khi có Gemini key, server gọi Gemini để tạo 2–3 câu hỏi JSON. Khi không có key hoặc API lỗi, bộ câu hỏi mẫu được dùng tự động.
- Trả lời câu hỏi rồi gửi; Admin → **Sẻ chia & cảm xúc** xem check-in và nội dung trả lời.
- Gửi một tâm sự kín. Kiểm tra nó chỉ xuất hiện trong Admin → **Hộp thư tâm sự kín**, không xuất hiện trên K3.
- Thử nhịp thở 4–4–6, bài tập 5–4–3–2–1 và Máy nghiền muộn phiền. Nội dung máy nghiền chỉ tồn tại trong DOM/trình duyệt và bị xóa tại chỗ.

### K3 — Khích lệ: bảng tin khoảnh khắc

- Đăng một khoảnh khắc gồm nội dung (có thể chèn icon) và ảnh không bắt buộc; thử chụp ảnh từ điện thoại hoặc chọn ảnh có sẵn. Bài đăng không có nhãn phân loại.
- Ảnh được resize/nén ở trình duyệt trước khi gửi; server giới hạn file sau nén tối đa 1,2 MB và lưu bytea trong PostgreSQL.
- Thử thả tim, bình luận và xóa bài viết của chính mình.
- Admin → **Bảng tin K3** có thể ẩn/hiện hoặc xóa bài đăng.
- Trang Admin chỉ hiển thị nội dung chữ và đánh dấu “Có ảnh”, không hiển thị ảnh. Bài **đã ẩn** không xuất hiện trên bảng tin K3 nên không xem được ảnh của bài đó; GVCN cần bấm **Hiện lại** (published) thì bài và ảnh mới xem lại được trên bảng tin.

### K3 — Ghép đội học tập

Chuẩn bị 3 tài khoản: **A** và **B** cùng lớp (ví dụ 9A1), **C** khác lớp (9A2). Bật “chia sẻ số Zalo” khi đăng ký cho A và B.

1. A mở **K3 → Tìm bạn học nhóm**, nhập môn học, mục tiêu, hình thức, thời gian, địa điểm chung (nếu offline) và số người (tính cả A, 2–10). Thử ghi “Số nhà 5 ngõ 12” → form báo lỗi địa chỉ chi tiết.
2. B thấy bài ngay (realtime); C không thấy. Thử bộ lọc **Tất cả / Online / Offline**.
3. B bấm **Xin tham gia** → trạng thái “Đang chờ duyệt”. A thấy số chờ duyệt trên nút **Thành viên**.
4. A mở **Thành viên** → **Duyệt** hoặc **Từ chối**. Khi B được duyệt và cả hai đã đồng ý chia sẻ, mỗi bên mới thấy SĐT/Zalo của bên kia.
5. Khi đủ số người, A bấm **Chuyển sang Đã ghép đủ** → B nhận thông báo; bài không nhận thêm yêu cầu. A có thể **Mở lại** nếu còn chỗ.
6. B có thể **Rời nhóm** (hoặc **Hủy yêu cầu** khi đang chờ). Bạn đã bị từ chối không thể gửi lại yêu cầu.
7. A có thể **Sửa**, **Đóng bài** hoặc **Xóa** (không xóa được khi bài đang có báo cáo chưa xử lý). B có thể **⚑ Báo cáo** bài.
8. Admin → **Ghép đội K3**: lọc theo lớp/trạng thái, xem báo cáo, **Ẩn bài** / **Đóng bài**, đánh dấu báo cáo đã xử lý. Dashboard có thẻ “Nhóm học đang hoạt động”.

Quy tắc liên hệ: SĐT chỉ được API trả về khi (1) thành viên đã được duyệt, (2) chủ bài bật “Cho bạn đã được duyệt xem số Zalo/SĐT” cho bài đó, (3) thành viên đã bật chia sẻ liên hệ trong hồ sơ, (4) cả hai cùng lớp. WebSocket chỉ gửi `{ groupId, action }`, không gửi dữ liệu liên hệ.

API (đều yêu cầu đăng nhập học sinh, chỉ trong lớp của mình):

| Method | Endpoint | Quyền |
|---|---|---|
| GET | `/api/student/study-groups?mode=all\|online\|offline` | Học sinh cùng lớp |
| POST | `/api/student/study-groups` | Học sinh |
| PATCH | `/api/student/study-groups/:id` | Chủ bài (sửa nội dung, `status: open\|full`) |
| DELETE | `/api/student/study-groups/:id` | Chủ bài |
| POST | `/api/student/study-groups/:id/join` | Học sinh cùng lớp, không phải chủ bài |
| DELETE | `/api/student/study-groups/:id/join` | Người đang chờ / đã được duyệt |
| GET | `/api/student/study-groups/:id/members` | Chủ bài |
| PATCH | `/api/student/study-groups/:id/members/:studentId` | Chủ bài (`status: approved\|rejected`) |
| POST | `/api/student/study-groups/:id/close` | Chủ bài |
| POST | `/api/student/study-groups/:id/report` | Học sinh cùng lớp, không phải chủ bài |
| GET | `/api/admin/study-groups?className=&status=` | GVCN |
| GET | `/api/admin/study-groups/reports` | GVCN |
| PATCH | `/api/admin/study-groups/:id` | GVCN (`status: closed` hoặc `isHidden`) |
| PATCH | `/api/admin/study-groups/reports/:id` | GVCN (`status: open\|reviewed`) |

### K4 — Kỷ luật tự giác

- Tạo vài thẻ Note với môn học và hạn mục tiêu.
- Bấm **Achieve** để hoàn thành; % được tính bằng số thẻ hoàn thành / tổng số thẻ.
- Chọn mức Tốt / Khá / Cần cố gắng cho từng tiêu chí K1–K4 và lưu phiếu tuần.
- Xác nhận cam kết liêm chính số. Admin có thể xem trạng thái cam kết trong danh sách học sinh.

### Realtime

- Mở trang học sinh và trang Admin cùng lúc. Khi có lịch hẹn, tâm sự, check-in, bài đăng, bình luận, thông báo hoặc thay đổi ở bài ghép đội, màn hình liên quan tự tải lại dữ liệu qua WebSocket (`/ws`) mà không cần refresh.

## 4. Cấu trúc thư mục

```text
happy-class-4k/
├── .env.example
├── .gitignore
├── package-lock.json
├── package.json
├── README.md
├── schema.sql
├── server.js
├── migrations/
│   └── 001_study_groups.sql
├── public/
│   ├── admin.html
│   ├── index.html
│   ├── css/
│   │   └── styles.css
│   └── js/
│       ├── admin.js
│       └── student.js
├── src/
│   ├── db.js
│   ├── realtime.js
│   ├── middleware/
│   │   └── auth.js
│   ├── routes/
│   │   ├── admin.js
│   │   ├── auth.js
│   │   ├── student.js
│   │   └── studyGroups.js
│   └── services/
│       └── gemini.js
└── test/
    ├── helpers/
    │   └── testServer.js
    └── study-groups.test.js
```

## 5. Giới hạn và lưu ý trước khi sử dụng với học sinh thật

- Đây là MVP phục vụ thử nghiệm nghiệp vụ, không phải hệ thống tư vấn tâm lý chuyên nghiệp. AI chỉ gợi mở câu hỏi, không chẩn đoán và không thay thế GVCN/người lớn đáng tin cậy.
- Mức “Quá tải” / “Báo động đỏ” được đưa lên ưu tiên trong Admin dựa trên check-in gần nhất. GVCN cần chủ động đọc và liên hệ phù hợp; không nên coi thông báo web là kênh hỗ trợ khẩn cấp.
- Máy nghiền muộn phiền không gửi nội dung lên server. Tâm sự kín và câu trả lời check-in là dữ liệu riêng tư, chỉ API Admin được phép đọc.
- Ảnh bài đăng lưu trong PostgreSQL bytea để giảm số bước thiết lập. Với dữ liệu/mức dùng lớn, chuyển ảnh sang Supabase Storage private bucket.
- Admin không xem được ảnh của bài đã ẩn; chỉ xem lại được sau khi bài được hiện lại (published).
- Ghép đội học tập: ứng dụng không tạo chat, group chat hay cuộc gọi; học sinh tự liên hệ sau khi được duyệt. Kiểm tra “địa chỉ chi tiết” chỉ là bộ lọc từ khóa đơn giản, GVCN vẫn cần kiểm duyệt. Mỗi học sinh có tối đa 3 bài ghép đội đang hoạt động. Học sinh chưa tự đổi được tùy chọn chia sẻ liên hệ trong hồ sơ (chỉ chọn khi đăng ký).
- Chưa có xác minh email, quên mật khẩu, phân quyền nhiều giáo viên, audit log, chống spam nâng cao, export dữ liệu hay quy trình đồng ý của phụ huynh/nhà trường. Cần bổ sung các phần này trước triển khai diện rộng.

## 6. Tinh thần sư phạm được giữ từ báo cáo SKKN

Ứng dụng giữ đúng nhịp vận hành tuần: Chủ nhật/Thứ Hai học sinh xem kế hoạch và tạo mục tiêu; các ngày trong tuần check-in cảm xúc, chia sẻ và Achieve; chiều Thứ Sáu tự đánh giá 4K; GVCN rà soát lịch hẹn/tâm sự, phản hồi và tổng hợp tín hiệu cần hỗ trợ. Giao diện ưu tiên thao tác nhẹ nhàng, không biến việc tự quản thành giám sát hay áp lực hành chính.
