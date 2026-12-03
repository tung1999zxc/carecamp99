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
| `FB_APP_ID` | ✅ | App ID từ Meta Developers (dùng cho nút "Lấy token tự động" — popup OAuth) |
| `FB_APP_SECRET` | ✅ | App Secret tương ứng |
| `TELEGRAM_BOT_TOKEN` | ⬜ | Token bot từ @BotFather — chỉ làm fallback chung |
| `TELEGRAM_CHAT_ID` | ⬜ | Chat ID fallback chung |
| `AUTH_SECRET` | ✅ | Chuỗi ngẫu nhiên bất kỳ (đăng ký/đăng nhập) |
| `CRON_SECRET` | ✅ | Chuỗi ngẫu nhiên (Vercel cron gọi `/api/care-camp/check`) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | ⬜ | Tài khoản admin tạo lần đầu |
| `NEXT_PUBLIC_APP_URL` | ✅ | `http://localhost:3000` khi dev, domain khi deploy |
| `META_WEBHOOK_VERIFY_TOKEN` | ⬜ | Token tự chọn cho webhook (xem mục 9) |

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
| ⚙️ Cấu Hình | `/settings` | **Access Token (popup OAuth)** + TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID **riêng cho từng user** (lưu DB) |
| ✂️ Tắt Camp Tự Động | `/care-camp` | 2 tab: **📊 Bảng Chỉ Số** (nav-dashboard) + **✂️ Tự Động Tắt Nhóm** (nav-autopause) |
| 📅 Báo Cáo Care Camp | `/care-camp/reports` | Admin đọc DB: tổng mỗi nhân viên, mở rộng chi tiết, modal chi tiết; tab "Nhân viên" |
| 💬 Chat Bot | `/chatbot` | Hộp thư gộp các Page (nav-inbox) + log nhóm đã tắt/nâng ngưỡng đã gửi Telegram |
| 👤 Tài Khoản | `/accounts` | Admin tạo/xoá/khoá tài khoản; nhân viên lấy token (popup OAuth) + sửa danh sách tài khoản QC + đổi mật khẩu |
| 💼 Tài Khoản QC | `/ad-accounts` | Sức khỏe tài khoản QC, nhóm, danh sách token đã lấy |

### Tab 📊 Bảng Chỉ Số
- Nhập danh sách ID tài khoản QC (token lấy qua popup OAuth ở mục Cấu Hình) → tải nhóm đang chạy kèm chỉ số hôm nay:
  tiêu, kết quả, giá/KQ, CPC, CPM, ngưỡng riêng từng nhóm.
- 6 thẻ tổng quan, tìm kiếm, cột **"Vượt ngưỡng"** cảnh báo đỏ (dòng nền đỏ).
- Nút **Tắt nhóm / Bật lại / Tắt cả chiến dịch**.

### Tab ✂️ Tự Động Tắt Nhóm
- 3 ngưỡng chung: **tiêu > X** VÀ **giá/KQ > Y** VÀ **CPM > Z** → tắt nhóm.
- Chế độ chỉ số: **CPR** / **CPL** (hội thoại inbox) / **CPC** (click link).
- Tự nâng ngưỡng tiêu: `maxSpend mới = maxSpend cũ + maxPrice × số KQ tăng`.
- Chọn nhóm → **"Lưu & bắt đầu giám sát"**, có nhật ký tự động tắt / nâng ngưỡng.

## 5. Luồng dữ liệu

**Nhân viên MKT** vào `/care-camp`, lấy token qua popup OAuth + nhập danh sách ID tài khoản QC (lưu riêng theo tên nhân viên trong `careCampEmployees`):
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

## 6. Cron tự động tắt (mỗi 1 phút)

`vercel.json` đã khai báo:

```json
{ "crons": [{ "path": "/api/care-camp/check", "schedule": "* * * * *" }] }
```

> ⚠️ **Cron mỗi phút (`* * * * *`) chỉ chạy được trên gói Vercel Pro.**
> Gói Hobby chỉ cho cron **1 lần/ngày**. Nếu dùng Hobby, đổi schedule thành
> `0 * * * *` (mỗi giờ) hoặc dùng cron ngoài (cron-job.org, EasyCron…).

Vercel tự gửi header `Authorization: Bearer <CRON_SECRET>`. Ngoài Vercel, dùng cron của hệ điều hành:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://your-domain.com/api/care-camp/check
```

### Deploy lên Vercel

```bash
npm i -g vercel
vercel login
vercel link          # chọn project
vercel env add MONGODB_URI production        # ... lặp lại cho các biến bên dưới
vercel --prod
```

**Biến môi trường BẮT BUỘC trên Vercel** (`.env` không được commit):

| Biến | Ghi chú |
|---|---|
| `MONGODB_URI` | MongoDB Atlas — dùng chung DB với local để không mất dữ liệu |
| `FB_APP_ID` / `FB_APP_SECRET` | Meta app |
| `AUTH_SECRET` | chuỗi ngẫu nhiên (không dùng `change-me-please`) |
| `CRON_SECRET` | chuỗi ngẫu nhiên — Vercel dùng để xác thực cron |
| `NEXT_PUBLIC_APP_URL` | domain Vercel, vd `https://carecamp.vercel.app` |
| `FB_REDIRECT_URI` | `https://<domain>/api/care-camp/facebook/callback` — phải đăng ký trong Meta Developers |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | fallback chung (khuyến nghị để trống, mỗi người tự cấu hình) |
| `META_GRAPH_VERSION` | mặc định `v20.0` |
| `META_WEBHOOK_VERIFY_TOKEN` | token tự chọn cho webhook — **bắt buộc** nếu dùng webhook |
| `WEBHOOK_CALLBACK_URL` | `https://<domain>` — URL callback webhook (dùng cho UI + đăng ký Meta) |

**Sau khi deploy:**

1. Trong **Meta Developers → Settings → Basic → Valid OAuth Redirect URIs**, thêm
   `https://<domain-cua-ban>/api/care-camp/facebook/callback`.
2. Mở trang **⚙️ Cấu Hình** trên domain mới, bấm **"Lấy token tự động (popup Facebook)"**
   để cấp quyền `ads_read, ads_management, business_management, pages_show_list, pages_messaging`.
3. Bật **giám sát** cho các nhóm cần theo dõi → cron sẽ tự quét mỗi phút.

> 🔐 **OAuth popup là luồng lấy token DUY NHẤT** của hệ thống.
> `state` được ký HMAC bằng `AUTH_SECRET` + nonce lưu trong cookie `httpOnly`
> → chống được CSRF / login-CSRF (token của kẻ tấn công không thể bị ghi
> nhầm vào tài khoản của nạn nhân).
> Bắt buộc set `AUTH_SECRET` thật khi deploy — nếu để trống, secret mặc
> định là `care-camp-default-secret` và attacker tự dựng được `state` hợp lệ.

### Đăng ký nhân viên

Nhân viên được admin tạo tại trang **👤 Tài Khoản**
(`/accounts`), sau đó tự đăng nhập web tại `/login`.

## 7. Collections trong MongoDB

| Collection | Vai trò |
|---|---|
| `users` | Tài khoản đăng nhập + cấu hình Telegram riêng từng người |
| `careCampEmployees` | Nhân viên MKT + accessToken + danh sách ID tài khoản QC |
| `camp_settings` | Ngưỡng chung & trạng thái giám sát (theo ownerKey) |
| `camp_adset_configs` | Ngưỡng riêng từng nhóm + số KQ lần trước |
| `camp_logs` | Nhật ký tự động tắt / nâng ngưỡng / thao tác tay |
| `camp_daily_stats` | Snapshot mỗi nhóm mỗi ngày (phục vụ Báo cáo) |
| `inbox_pages` | Page đã chọn + Page Access Token (theo ownerKey) |
| `inbox_conversations` | Hội thoại gộp + tin nhắn + tag (theo ownerKey) |
| `inbox_conversation_map` | Cache Page + PSID → conversationId (webhook) |
| `webhook_events` | Log event webhook đã xử lý (chống ghi trùng) |

## 8. Webhook — nhận tin nhắn trực tiếp (không cần bấm "Làm mới")

Ngoài cơ chế **pull** (bấm "LÀM MỚI HỘP THƯ" → gọi Graph API), hệ thống hỗ trợ
**push** qua webhook của Meta: khách nhắn tin → tin xuất hiện trên UI gần như tức thì.

### 8.1. Biến môi trường

```env
META_WEBHOOK_VERIFY_TOKEN=<chuỗi-tự-chọn>
WEBHOOK_CALLBACK_URL=https://<domain-của-bạn>
```

`FB_APP_SECRET` (đã có sẵn) được dùng để verify chữ ký `X-Hub-Signature-256`.

> ⚠️ **Bắt buộc thêm cả 2 biến trên vào Vercel env** rồi deploy lại.
> Thiếu `META_WEBHOOK_VERIFY_TOKEN` → Meta gọi `GET` bị **403** (webhook không
> bao giờ verify được). Thiếu `WEBHOOK_CALLBACK_URL` → UI hiển thị sai URL
> (có thể ra `localhost`) khiến bạn đăng ký sai trong Meta Developers.

### 8.2. Cần public HTTPS

Meta **không** gọi được `http://localhost:3001`. Dùng ngrok / Cloudflare Tunnel khi dev,
hoặc domain HTTPS khi deploy.

### 8.3. Đăng ký trong Meta Developers

**Meta Developers → App của bạn → Webhooks → Add Callback:**

| Ô | Điền |
|---|---|
| Callback URL | `https://<domain>/api/webhook/messenger` |
| Verify Token | giá trị `META_WEBHOOK_VERIFY_TOKEN` |
| Subscribe Fields | `messages`, `messaging_postbacks`, `message_reactions` |

### 8.4. Subscribe từng Page

Mỗi Page phải subscribe riêng (subscribe ở cấp app là chưa đủ). Vào trang
**💬 Chat Bot** → bấm **"🔌 BẬT WEBHOOK CHO CÁC PAGE ĐÃ CHỌN"**. Lệnh gọi thực tế:

```
POST /{PAGE_ID}/subscribed_apps?subscribed_fields=messages,messaging_postbacks,message_reactions
```

> App phải ở trạng thái **Live** để nhận webhook của các Page không thuộc app.

### 8.5. Kiến trúc

```
Meta → POST /api/webhook/messenger
     → verify X-Hub-Signature-256 (HMAC-SHA256 với FB_APP_SECRET)
     → tra ownerKey theo pageId (inbox_pages)
     → upsert inbox_conversations + $push messages
     → emit event → SSE /api/care-camp/inbox/stream → EventSource trong trình duyệt
```

Client dùng **2 tầng**: SSE (realtime) + polling 5s (dự phòng, vì Vercel serverless
mỗi instance là container riêng nên SSE có thể không nhận được event).

Nút **"LÀM MỚI HỘP THƯ"** vẫn giữ lại làm cơ chế đối soát (bù event bị mất).

## 9. Cấu trúc thư mục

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
│  │  └─ webhook/messenger/  # Nhận event push từ Meta
│  └─ login/
├─ components/SidebarMenu.js
└─ lib/                  # db, models, auth, meta, careService, telegram, utils
                         # + inboxService, inboxBus, webhookVerify
```

## 10. Script test webhook

```bash
node scripts/test-webhook.mjs        # test signature verify + dedupe + ghi DB
node scripts/test-sse.mjs            # test end-to-end: login → SSE → webhook → event
node scripts/seed-test-page.mjs      # tạo 1 Page giả để test
node scripts/check-webhook-summary.mjs # xem dữ liệu đã ghi
node scripts/cleanup-test-webhook.mjs  # xoá dữ liệu test
```
