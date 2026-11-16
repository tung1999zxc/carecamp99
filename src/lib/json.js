/**
 * Đọc JSON an toàn từ Response của fetch.
 *
 * Khi server trả về HTML (404, trang login, trang lỗi của proxy…) thì
 * `res.json()` ném lỗi:
 *   Unexpected token '<', "<!DOCTYPE "... is not valid JSON
 * — và lỗi này che mất thông báo thật, khiến rất khó debug.
 *
 * Hàm này đọc text trước, parse sau; nếu không phải JSON thì trả về
 * `{ error, __html: true }` để caller hiển thị thông báo dễ hiểu.
 */
export async function readJson(res) {
  let text = "";
  try {
    text = await res.text();
  } catch {
    return { error: `Không đọc được phản hồi từ server (HTTP ${res?.status ?? "?"}).` };
  }
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {
      error: `Server trả về HTML thay vì JSON (HTTP ${res.status}). Kiểm tra đường dẫn API hoặc đăng nhập lại.`,
      __html: true,
    };
  }
}

/** Đọc JSON từ response, ném lỗi với thông báo dễ hiểu nếu không phải JSON. */
export async function readJsonOrThrow(res, fallbackMessage = "Lỗi không xác định") {
  const json = await readJson(res);
  if (json.__html) throw new Error(json.error);
  if (!res.ok) {
    const err = new Error(json.error || `Lỗi ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json;
}
