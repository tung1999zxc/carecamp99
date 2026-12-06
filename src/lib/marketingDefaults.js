/**
 * Bộ câu tiếp thị mặc định (7 ngôn ngữ × 10 câu).
 *
 * Bê nguyên văn từ extension `INBOX_MARKETING_DEFAULTS` (dashboard.js:7942).
 *
 * ⚠️ File này CỐ TÌNH không import gì (thuần dữ liệu) để:
 *   - Có thể import từ script Node test (`node scripts/test-chatbot.mjs`).
 *   - Không tạo vòng import với `chatbotService.js`.
 */

/** @type {Record<string, string[]>} map mã ngôn ngữ -> danh sách câu */
export const MARKETING_DEFAULTS = {
  vi: [
    "Chào anh/chị, shop có chương trình ưu đãi mới dành cho bạn...",
    "Sản phẩm bạn quan tâm đang giảm giá 20% hôm nay thôi ạ!",
    "Cảm ơn anh/chị đã quan tâm, shop gửi bạn mã giảm giá FREESHIP nhé!",
    "Bạn còn cần tư vấn thêm về sản phẩm không ạ?",
    "Shop vừa về hàng mới, bạn xem qua nhé!",
    "Đơn hàng của bạn đang được chuẩn bị, shop báo lịch giao ạ!",
    "Bạn đã xem qua bộ sưu tạp mới của shop chưa ạ?",
    "Cảm ơn bạn đã theo dõi shop, có gì cứ hỏi shop tư vấn nha!",
    "Shop đang có combo quà tặng kèm, bạn tham khảo nhé!",
    "Bạn ơi, bạn còn cần hỗ trợ gì thêm không ạ?",
  ],
  ja: [
    "こんにちは！本日限定の特別割引クーポンをお届けいたします。",
    "気になっていた商品は本日20%OFFとなっております！ぜひご覧ください。",
    "お問い合わせいただきありがとうございます。送料無料クーポンをプレゼントいたします！",
    "商品についてご不明な点やお困りごとはございませんか？いつでもお気軽にご相談ください。",
    "新商品が入荷いたしました！ぜひチェックendations",
    "現在、お得なプレゼントキャンペーンを実施中です！",
    "最新コレクションはご覧いただけましたでしょうか？",
    "いつも当店をご利用いただきありがとうございます。何かご質問はございますか？",
    "本日限定のお得なセット商品をご用意しております！",
    "他にお手伝いできることはございますでしょうか？いつでもご連絡をお待ちしております。",
  ],
  en: [
    "Hello! We have a special discount coupon exclusively for you today.",
    "The item you were looking at is 20% OFF today only! Check it out now.",
    "Thank you for reaching out! Here is your FREE SHIPPING coupon code.",
    "Do you have any further questions about our products? We'd love to help!",
    "We just received new arrivals! Take a look at our latest items.",
    "We're currently running a special gift bundle promotion for you!",
    "Have you checked out our latest collection yet?",
    "Thank you for your interest! Feel free to ask if you need any assistance.",
    "Special combo sets are available today with extra gifts!",
    "Is there anything else we can assist you with today?",
  ],
  ko: [
    "안녕하세요! 오늘 고객님만을 위한 특별 할인 쿠폰을 드립니다.",
    "관심을 가지셨던 상품이 오늘 20% 할인 중입니다! 확인해보세요.",
    "문의해 주셔서 감사합니다. 무료 배송 쿠폰을 선물로 드립니다!",
    "상품에 대해 더 궁금하신 점이 있으신가요? 언제든 편하게 문의해 주세요.",
    "신상품이 입고되었습니다! 지금 바로 구경해보세요.",
    "현재 특별 사은품 증정 이벤트를 진행 중입니다!",
    "새로운 컬렉션을 확인해보셨나요?",
    "저희 샵을 찾아주셔서 감사합니다. 도움이 필요하시면 언제든 말씀해주세요.",
    "오늘만 특별한 선물 세트 상품이 준비되어 있습니다!",
    "더 도와드릴 부분이 있으신가요? 언제든 문의해 주세요.",
  ],
  th: [
    "สวัสดีค่ะ! วันนี้ทางร้านมีโค้ดส่วนลดพิเศษสุดคุ้มมอบให้คุณนะคะ",
    "สินค้าที่คุณสนใจ วันนี้ลดราคาพิเศษ 20% วันนี้วันเดียวเท่านั้นค่ะ!",
    "ขอบคุณที่ให้ความสนใจนะคะ ทางร้านมอบคูปองจัดส่งฟรีให้คุณค่ะ!",
    "ต้องการสอบถามข้อมูลสินค้าเพิ่มเติมไหมคะ ยินดีให้คำแนะนำตลอดเวลานะคะ",
    "สินค้าคอลเลกชันใหม่มาถึงแล้วค่ะ ลองเข้ามาเลือกดูได้เลยนะคะ",
    "ตอนนี้มีโปรโมชั่นซื้อคู่สุดคุ้ม พร้อมของแถมพิเศษนะคะ",
    "คุณได้ดูสินค้าใหม่ของทางร้านหรือยังคะ?",
    "ขอบคุณที่ติดตามร้านเรานะคะ มีข้อสงสัยสอบถามแอดมินได้ตลอดเลยค่ะ",
    "วันนี้มีเซ็ตคอมโบสุดพิเศษพร้อมของขวัญนะคะ ลองดูได้เลยค่ะ",
    "มีอะไรให้ทางร้านช่วยเหลือเพิ่มเติมไหมคะ ทักแชทได้ตลอดเลยนะคะ",
  ],
  id: [
    "Halo kak! Hari ini kami ada voucher diskon spesial khusus untuk kakak.",
    "Produk yang kakak minati lagi ada promo diskon 20% khusus hari ini lho!",
    "Terima kasih sudah mampir! Ini kode voucher GRATIS ONGKIR untuk kakak ya.",
    "Ada yang mau ditanyakan lagi tentang produknya kak? Kami siap bantu!",
    "Produk baru kami sudah ready stock nih kak, yuk dicek sekarang!",
    "Saat ini sedang ada promo paket hemat plus gratis hadiah spesial lho!",
    "Sudah lihat koleksi terbaru kami belum kak?",
    "Terima kasih sudah mengikuti toko kami, kalau butuh info jangan ragu chat ya kak!",
    "Hari ini ada paket bundle hemat spesial untuk kakak!",
    "Ada yang bisa kami bantu lagi kak? Silakan chat kami kapan saja ya!",
  ],
  ms: [
    "Salam sejahtera! Hari ini kami ada baucar diskaun istimewa khas untuk anda.",
    "Produk yang anda minati kini ada promosi diskaun 20% hari ini sahaja!",
    "Terima kasih kerana berminat! Ini kod baucar PENGHANTARAN PERCUMA untuk anda.",
    "Ada sebarang pertanyaan lanjut mengenai produk? Kami sedia membantu anda!",
    "Stok produk baharu kami sudah sampai! Jom tengok pilihan terkini.",
    "Sekarang kami ada promosi kombo istimewa berserta hadiah percuma!",
    "Sudahkah anda melihat koleksi terkini daripada kedai kami?",
    "Terima kasih kerana menyokong kami. Hubungi kami bila-bila masa jika perlukan bantuan!",
    "Hari ini ada set kombo eksklusif dengan hadiah tambahan untuk anda!",
    "Ada apa-apa lagi yang boleh kami bantu anda hari ini?",
  ],
};

/** Danh sách mã ngôn ngữ có bộ câu mặc định. */
export const MARKETING_LANGS = ["vi", "ja", "en", "ko", "th", "id", "ms"];
