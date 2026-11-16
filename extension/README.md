# Care Camp Connector — Extension (Power Editor 119211728144504)

Extension Chrome (Manifest V3) làm **cầu nối** giữa trình duyệt (nơi đang đăng nhập
Facebook) và web Care Camp (nơi lưu nhân viên + token vào MongoDB).

## Vì sao extension lấy được token?

Bản gốc (`dashboard.js`) chỉ làm đúng 1 việc:

```js
const response = await fetch(
  "https://adsmanager.facebook.com/adsmanager/manage/campaigns",
  { method: "GET", credentials: "include", headers: { Accept: "text/html" } }
);
const html = await response.text();
const match = html.match(/(EAAB[a-zA-Z0-9_]+)/);
```

Tức là: **tải HTML trang Ads Manager (có gửi kèm cookie đăng nhập) → quét regex
`EAAB...` → ra token.**

Điểm mấu chốt: `credentials: "include"` chỉ gửi cookie khi request chạy **trong ngữ
cảnh trang Facebook** (cùng origin `adsmanager.facebook.com`). Server Next.js không có
cookie phiên Facebook của người dùng nên web không thể tự quét được — extension chạy
trong trình duyệt thì làm được.

Extension này tái hiện **đúng** logic đó:

1. Mở tab `adsmanager.facebook.com/adsmanager/manage/campaigns`.
2. Inject script chạy **trong trang đó** → `fetch(..., { credentials: "include" })`.
3. Quét regex `/(EAABsbCS1iHgB[a-zA-Z0-9_]+)/` — **chỉ lấy token của app
   Power Editor** (`119211728144504`). Ads Manager nhúng rất nhiều token `EAAB...`
   của các app khác (app1 token), nếu match chung chung `EAAB` sẽ lấy nhầm token
   và Meta trả về `Invalid request`.
4. Fallback: quét `document.documentElement.outerHTML` của trang đang mở.
5. Gửi token về API web → lưu vào MongoDB.

## Token Power Editor

| Hằng số | Giá trị | Nơi dùng |
| --- | --- | --- |
| `POWER_EDITOR_APP_ID` | `119211728144504` | `extension/config.js`, `src/lib/powerEditorToken.js` |
| `POWER_EDITOR_TOKEN_PREFIX` | `EAABsbCS1iHgB` | token User của app Power Editor |
| `POWER_EDITOR_TOKEN_RE` | `/EAABsbCS1iHgB[a-zA-Z0-9_]+/g` | quét token trong HTML |

Ngoài lọc theo tiền tố, server còn gọi Meta `debug_token` để kiểm tra `app_id`
của token có đúng là `119211728144504` hay không (response trả kèm `appId`,
`matchedApp`).

## Cấu trúc thư mục

| File | Vai trò |
| --- | --- |
| `manifest.json` | Manifest V3, khai báo quyền (`storage`, `tabs`, `scripting`) + host permissions Facebook & web Care Camp |
| `config.js` | Cấu hình: App ID `119211728144504`, API base URL mặc định `http://localhost:3001` |
| `background.js` | Service worker: điều phối lấy token, gọi API web |
| `content.js` | Content script trên các trang Facebook (ping/pong sẵn sàng) |
| `popup.html` / `popup.js` | Giao diện: đăng ký / đăng nhập / nút kết nối Facebook / cấu hình |

## Cài đặt

### Cách 1 — Load unpacked (khuyến nghị khi dev)

1. Mở `chrome://extensions`.
2. Bật **Developer mode**.
3. Bấm **Load unpacked** → chọn thư mục `extension/` này (hoặc `public/extension/`).
4. Ghim extension để truy cập nhanh.

### Cách 2 — Tải file zip

- Tải `/extension.zip` từ web Care Camp → giải nén → **Load unpacked**.

## Cách dùng

1. **Tab “Tài khoản”** → điền Họ tên / Email / Mật khẩu → **Đăng ký & lưu vào MongoDB**.
   - Tạo bản ghi `users` (collection `users`), vai trò luôn là **MKT**.
   - Tạo bản ghi `carecampemployees` với `employeeKey = email` (collection `carecampemployees`).
   - Extension nhận 1 **Bearer token** để gọi API về sau.
   - ⚠️ Extension **không** tạo được tài khoản Admin (để tránh đụng ownerKey `global`).
     Muốn tạo Admin thì admin đăng nhập web → trang **Tài khoản**.
2. **Tab “Token Facebook”** → bấm **🔗 Kết nối Facebook & lấy token**.
   - Extension mở Ads Manager, quét token rồi `POST /api/extension/token`.
   - Server lưu vào:
     - `carecampemployees.accessToken` + `accountIds` (bản ghi của nhân viên),
     - `fb_tokens` (chi tiết token, đánh dấu token chính),
     - `adaccountprofiles` (snapshot tài khoản QC kéo được).
3. **Tab “Cấu hình”** → đổi API base URL nếu web chạy khác cổng `3001`.

> Lưu ý: trước khi bấm “Kết nối Facebook”, hãy **đăng nhập Facebook trong chính trình
> duyệt này** và mở thử `https://adsmanager.facebook.com/adsmanager/manage/campaigns`
> để chắc chắn trang tải được (không bị chặn đăng nhập / checkpoint).

## API dùng bởi extension

| Method | Endpoint | Công dụng |
| --- | --- | --- |
| `POST` | `/api/extension/auth/register` | Đăng ký nhân viên (role `mkt`) + tạo bản ghi trong MongoDB, trả Bearer token |
| `POST` | `/api/extension/auth/login` | Đăng nhập, trả Bearer token |
| `GET` | `/api/extension/me` | Thông tin user hiện tại |
| `POST` | `/api/extension/token` | Lưu token Facebook vào bản ghi nhân viên + đồng bộ tài khoản QC |

Xác thực: header `Authorization: Bearer <token>` (được cấp lúc đăng ký/đăng nhập).
Các route này đã bật CORS cho origin `chrome-extension://…`.
