# 🎯 Care Camp — Hệ thống quản lý nhóm quảng cáo & tắt camp tự động

Next.js 14 (App Router) + React 18 + MongoDB (Mongoose) + Meta Marketing API + Telegram.

## 1. Cài đặt

```bash
npm install
```

## 2. Cấu hình `.env`

```bash
cp .env.example .env
```

Chỉ cần điền:

| Biến | Bắt buộc | Mô tả |
|---|---|---|
| `MONGODB_URI` | ✅ | Chuỗi kết nối MongoDB (Atlas/local) |
| `FB_APP_ID` | ✅ | App ID từ Meta Developers (dùng cho nút "Lấy token bằng Facebook") |
| `FB_APP_SECRET` | ✅ | App Secret tương ứng |
| `TELEGRAM_BOT_TOKEN` | ⬜ | Token bot từ @BotFather — chỉ làm fallback chung |
| `TELEGRAM_CHAT_ID` | ⬜ | Chat ID fallback chung |
| `AUTH_SECRET` | ✅ | Chuỗi ngẫu nhiên bất kỳ (đăng ký/đăng nhập) |
| `CRON_SECRET` | ✅ | Chuỗi ngẫu nhiên (Vercel cron gọi `/api/care-camp/check`) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | ⬜ | Tài khoản admin tạo lần đầu |
| `NEXT_PUBLIC_APP_URL` | ✅ | `http://localhost:3000` khi dev, domain khi deploy |

## 3. Tạo admin & chạy

```bash
npm run seed                   # tạo tài khoản admin trong DB (đọc .env tự động)
npm run dev                    # http://localhost:3000
```

Hoặc đăng ký tài khoản ngay trên màn hình `/login` (nút "Đăng ký").
Admin tạo tài khoản nhân viên tại trang **Tài Khoản**.

## 4. Menu & chức năng

| Menu | Đường dẫn | Nội dung |
|---|---|---|
| 🏠 Trang Chủ | `/` | Tổng quan, nút quét tự động tắt ngay, sự kiện gần nhất |
| ⚙️ Cấu Hình | `/settings` | TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID **riêng cho từng user** (lưu DB) |
| ✂️ Tắt Camp Tự Động | `/care-camp` | 2 tab: **📊 Bảng Chỉ Số** (nav-dashboard) + **✂️ Tự Động Tắt Nhóm** (nav-autopause) |
| 📅 Báo Cáo Care Camp | `/care-camp/reports` | Admin đọc DB: tổng mỗi nhân viên, mở rộng chi tiết, modal chi tiết; tab "Nhân viên" |
| 💬 Chat Bot | `/chatbot` | Hộp thư gộp các Page (nav-inbox) + log nhóm đã tắt/nâng ngưỡng đã gửi Telegram |
| 👤 Tài Khoản | `/accounts` | Admin tạo/xoá/khoá tài khoản; nhân viên xem & sửa token + đổi mật khẩu |

### Tab 📊 Bảng Chỉ Số
- Nhập Access Token + danh sách ID tài khoản QC → tải nhóm đang chạy kèm chỉ số hôm nay:
  tiêu, kết quả, giá/KQ, CPC, CPM, ngưỡng riêng từng nhóm.
- 6 thẻ tổng quan, tìm kiếm, cột **"Vượt ngưỡng"** cảnh báo đỏ (dòng nền đỏ).
- Nút **Tắt nhóm / Bật lại / Tắt cả chiến dịch**.

### Tab ✂️ Tự Động Tắt Nhóm
- 3 ngưỡng chung: **tiêu > X** VÀ **giá/KQ > Y** VÀ **CPM > Z** → tắt nhóm (giống extension).
- Chế độ chỉ số: **CPR** / **CPL** (hội thoại inbox) / **CPC** (click link).
- Tự nâng ngưỡng tiêu: `maxSpend mới = maxSpend cũ + maxPrice × số KQ tăng`.
- Chọn nhóm → **"Lưu & bắt đầu giám sát"**, có nhật ký tự động tắt / nâng ngưỡng.

## 5. Luồng dữ liệu

**Nhân viên MKT** vào `/care-camp`, nhập Token + ID tài khoản QC (lưu riêng theo tên nhân viên trong `careCampEmployees`):
- Mở trang → hệ thống tự gọi Meta API, ghi snapshot từng nhóm + lưu báo cáo ngày vào DB (chạy nền, không hiện thông báo làm phiền).
- Bấm "Tải nhóm quảng cáo" → cũng tự lưu lại.
- Bấm Tắt/Bật nhóm → ghi lại ngay (cập nhật thời gian nhóm ngừng chạy).
- Không có token riêng → fallback sang token chung của admin (`employeeKey = "global"`).

**Admin** chỉ đọc DB tại `/care-camp/reports`:
- Tab "Báo cáo": chọn ngày (hoặc "Tất cả ngày"), lọc theo nhân viên → bảng tổng mỗi nhân viên:
  tổng nhóm (đang chạy/tổng), tổng tiền chi tiêu, tổng kết quả, chi phí/KQ, tổng giờ chạy, số tài khoản QC.
- Mở rộng từng dòng → chi tiết từng nhóm: tên nhóm, chiến dịch, tài khoản, tiêu, KQ, chi phí/KQ, CPM, thời gian hoạt động (bắt đầu → kết thúc).
- Modal chi tiết: bảng tài khoản QC + danh sách tên nhóm đang chạy.
- Tab "Nhân viên": ai đã dùng Care Camp, số TK, số nhóm đang giám sát.

## 6. Cron tự động tắt (mỗi 10 phút)

`vercel.json` đã khai báo:

```json
{ "crons": [{ "path": "/api/care-camp/check", "schedule": "*/10 * * * *" }] }
```

Vercel tự gửi header `Authorization: Bearer <CRON_SECRET>`. Ngoài Vercel, dùng cron của hệ điều hành:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://your-domain.com/api/care-camp/check
```

## 7. Collections trong MongoDB

| Collection | Vai trò |
|---|---|
| `users` | Tài khoản đăng nhập + cấu hình Telegram riêng từng người |
| `careCampEmployees` | Nhân viên MKT + accessToken + danh sách ID tài khoản QC |
| `camp_settings` | Ngưỡng chung & trạng thái giám sát (theo ownerKey) |
| `camp_adset_configs` | Ngưỡng riêng từng nhóm + số KQ lần trước |
| `camp_logs` | Nhật ký tự động tắt / nâng ngưỡng / thao tác tay |
| `camp_daily_stats` | Snapshot mỗi nhóm mỗi ngày (phục vụ Báo cáo) |

## 8. Cấu trúc thư mục

```
src/
├─ app/
│  ├─ (main)/            # layout sidebar + các trang sau đăng nhập
│  │  ├─ page.js         # Trang chủ
│  │  ├─ care-camp/      # Tắt camp tự động (2 tab) + reports
│  │  ├─ chatbot/        # Hộp thư + thông báo tự động
│  │  ├─ settings/       # Cấu hình Telegram riêng
│  │  └─ accounts/       # Quản lý tài khoản
│  ├─ api/               # REST API (auth, care-camp/*, accounts)
│  └─ login/
├─ components/SidebarMenu.js
└─ lib/                  # db, models, auth, meta, careService, telegram, utils
```
