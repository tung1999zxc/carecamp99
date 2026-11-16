/**
 * Content script chạy trong các trang Facebook (Ads Manager / business.facebook.com).
 * Nhiệm vụ: đánh dấu "sẵn sàng" để background script biết có thể inject script
 * quét token, và hỗ trợ ping/pong.
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "cc_ping") {
    sendResponse({ pong: true, url: location.href });
    return true;
  }
  return false;
});
