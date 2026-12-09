---
title: "Cẩm Nang Hướng Dẫn Sử Dụng & Quy Chế Nền Tảng TripGenie"
source_type: "platform_faq"
area_slug: "viet-nam"
category_tags: ["platform", "faq", "guide", "explore", "advisor", "trip-group", "permissions", "planner", "community", "collections"]
sources:
  - "https://tripgenie.vn/help"
last_updated: "2026-12-09"
language: "vi"
---

# Cẩm Nang Hướng Dẫn Sử Dụng & Quy Chế Nền Tảng TripGenie

TripGenie là nền tảng du lịch thông minh tích hợp AI và dữ liệu không gian địa lý (PostGIS), hỗ trợ du khách khám phá địa điểm thực tế tại Việt Nam trên bản đồ tương tác, trò chuyện cùng AI Travel Advisor, lập lịch trình tự động tối ưu đường đi và tổ chức chuyến đi nhóm.

---

## 1. Khám Phá Địa Điểm & Bản Đồ Tương Tác (`/explore` & `/places/:slug`)

### Tìm Kiếm Ngôn Ngữ Tự Nhiên, Đa Ý Định & Bán Kính Không Gian (`/explore`)
- Tại trang `/explore`, người dùng có thể gõ câu tự nhiên bằng tiếng Việt hoặc tiếng Anh, ví dụ: `"quán cafe và nhà hàng gần Cầu Rồng 2km"`, `"quán trà sữa mát mẻ gần Mỹ Khê"`, hoặc `"quán ăn gần đây"`.
- Hệ thống tự động tách đa ý định: nếu gộp được cùng khu vực (ví dụ cafe và nhà hàng cùng ở một điểm), kết quả sẽ hiển thị đồng thời cả hai danh mục; nếu có xung đột vùng (ví dụ `"cà phê gần đây; Hội An"`), hệ thống ưu tiên vế đầu và hiển thị các chip gợi ý để chuyển nhanh sang ý định còn lại.
- Thanh chọn bán kính **1 chạm** (`1km`, `3km`, `5km`, `10km`, `20km`) cho phép mở rộng hoặc thu hẹp vùng tìm kiếm tức thì quanh vị trí GPS hiện tại, quanh mốc địa danh (Landmark), hoặc quanh ghim thả tay trên bản đồ.
- Hỗ trợ lọc nhanh theo **12 danh mục chuẩn** (Điểm tham quan, Di tích lịch sử, Thiên nhiên & Biển, Nhà hàng, Cà phê, Ẩm thực đường phố, Vui chơi giải trí, Chợ & Mua sắm, Khách sạn, Homestay, Bar & Pub, Spa), mức giá, điểm đánh giá tối thiểu, và bộ lọc **Đang mở cửa (`openNow`)** tính theo múi giờ Việt Nam (UTC+7).

### Thả Ghim Bản Đồ, Chỉ Đường OSRM & Đóng Góp Cộng Đồng (`/places/:slug`)
- **Thả ghim tọa độ & tìm khung nhìn:** Nhấp vào bất kỳ vị trí trống trên bản đồ để thả ghim lấy địa chỉ, kéo ghim hoặc di chuyển bản đồ và bấm **"Tìm khu vực này"** để quét lại địa điểm trong vùng mới.
- **Chỉ đường đa phương tiện (OSRM):** Nhấn **"Chỉ đường"** trên thẻ hoặc trang chi tiết để vẽ tuyến đường thực tế và ước tính thời gian di chuyển theo xe máy, ô tô hoặc đi bộ.
- **Trang chi tiết địa điểm (`/places/:slug`):** Xem mô tả, giờ mở cửa từng ngày, số điện thoại, website, vị trí trên bản đồ, đọc hoặc viết bài **đánh giá (Review)** kèm chấm sao, và **đóng góp hình ảnh thực tế** cho cộng đồng (ảnh gửi lên được kiểm duyệt trước khi hiển thị công khai).

---

## 2. Trợ Lý AI Tư Vấn & Bộ Sưu Tập Cá Nhân (AI Travel Advisor & `/collections`)

### Trò Chuyện Với Cố Vấn Du Lịch AI (AI Travel Advisor)
- Nút **AI Travel Advisor** ở góc màn hình mở khung chat tư vấn du lịch Việt Nam theo thời gian thực.
- Cố vấn AI có khả năng tra cứu đồng thời **Cẩm nang thực chiến** (giá vé, quy định an toàn, phòng tránh lừa đảo, logistics), **Cơ sở dữ liệu địa điểm thật** (hỗ trợ tìm quanh mốc địa danh, đang mở cửa, theo phân khúc giá/rating và hiển thị thẻ địa điểm bấm xem ngay), và **Dự báo thời tiết theo ngày** cho điểm đến.
- Lịch sử trò chuyện được lưu theo từng phiên (Session) để người dùng xem lại, tiếp tục hỏi nối tiếp hoặc xóa phiên cũ khi cần.

### Quản Lý Bộ Sưu Tập Cá Nhân (`/collections` & `/collections/:id`)
- Người dùng bấm biểu tượng **Bookmark (Lưu)** trên thẻ địa điểm tại `/explore` hoặc `/places/:slug` để thêm vào bộ sưu tập.
- Tại trang `/collections`, người dùng có thể tạo nhiều bộ sưu tập theo chủ đề (ví dụ: *"Quán ăn Đà Nẵng"*, *"Cafe làm việc Hà Nội"*), đổi tên, hoặc vào `/collections/:id` để xem danh sách đã lưu và xóa bớt địa điểm.

---

## 3. Lập Lịch Trình AI & Chỉnh Sửa Chi Tiết (`/planner` & `/itineraries`)

### Quy Trình Tạo Chuyến Đi Mới (`/planner`)
- Người dùng truy cập `/planner` để khởi tạo lịch trình mới với các thông số: Điểm xuất phát, Điểm đến (các tỉnh/thành phố và vùng du lịch trọng điểm tại Việt Nam), Ngày khởi hành & ngày kết thúc, Ngân sách dự kiến (`LOW` - Bình dân, `MEDIUM` - Vừa phải, `HIGH` - Cao cấp, `LUXURY` - Nghỉ dưỡng sang trọng), Nhịp độ di chuyển (`RELAXED` - Thư giãn 2–3 điểm/ngày, `BALANCED` - Cân bằng 4–5 điểm/ngày, `PACKED` - Khám phá dày đặc 6–7 điểm/ngày) và Phương tiện di chuyển.
- Hệ thống tự động phân bổ hoạt động theo khung giờ sáng, trưa, chiều, tối kèm định tuyến địa lý chống đi lòng vòng (anti-zigzag routing), kiểm tra dự báo thời tiết theo ngày đi và ước tính chi phí tham quan, ăn uống, lưu trú, di chuyển.
- Sau khi khởi tạo, người dùng xem bản xem trước tại `/planner/:id` hoặc chỉnh sửa các thông số chuyến đi tại `/planner/:id/edit`.

### Quản Lý Chuyến Đi & Trợ Lý Biên Tập Genie Copilot (`/itineraries` & `/itineraries/:id`)
- Trang `/itineraries` lưu toàn bộ các chuyến đi cá nhân và chuyến đi nhóm bạn tham gia.
- Trong trang chi tiết `/itineraries/:id`, người dùng có thể kéo/sắp xếp thủ công lịch trình từng ngày hoặc mở ngăn kéo **Genie Copilot** để chỉnh sửa bằng ngôn ngữ tự nhiên:
  - Đổi một địa điểm sang quán ăn/điểm tham quan khác (`swap_activity`).
  - Thêm hoạt động mới vào ngày cụ thể (`add_activity`), xóa hoạt động (`remove_activity`).
  - Chuyển hoạt động sang ngày khác (`move_activity`), hoặc hoán đổi lịch trình giữa hai ngày (`swap_days`).

---

## 4. Quy Chế Du Lịch Nhóm, Phân Quyền & Lời Mời (`/trip-invitations/:id`)

### Mời Thành Viên & Nhận Lời Mời Chuyến Đi
- Tại trang chi tiết lịch trình `/itineraries/:id`, mở mục **Thành viên / Nhóm đồng hành** để tạo đường dẫn lời mời (`/trip-invitations/:id`) hoặc gửi mã mời tham gia cho bạn bè. Mặc định mỗi nhóm hỗ trợ tối đa **10 thành viên**.
- Người nhận mở link lời mời tại `/trip-invitations/:id` hoặc kiểm tra tại `/notifications` để bấm chấp nhận hoặc từ chối tham gia chuyến đi.

### Phân Quyền 3 Cấp Độ (Group Roles)
- **Owner (Chủ chuyến đi):** Người tạo lịch trình ban đầu. Có toàn quyền quản trị cao nhất: chỉnh sửa thông tin chuyến đi, duyệt hoặc từ chối đề xuất địa điểm, thay đổi quyền hạn thành viên, mời hoặc xóa thành viên, chuyển sang chế độ công khai cộng đồng, hoặc xóa toàn bộ lịch trình.
- **Editor (Biên tập viên):** Có quyền thêm, sửa, sắp xếp các điểm trong lịch trình, dùng Genie Copilot, gửi đề xuất địa điểm mới và tham gia bỏ phiếu (vote). **Lưu ý:** Editor **KHÔNG** có quyền xóa toàn bộ chuyến đi và **KHÔNG** có quyền xóa thành viên khác ra khỏi nhóm.
- **Viewer (Người xem):** Có quyền xem đầy đủ lịch trình, xem bản đồ di chuyển và tham gia bỏ phiếu (vote) cho các đề xuất; không thể tự ý thêm, sửa hoặc xóa lịch trình chính thức.

### Cơ Chế Đề Xuất & Bình Chọn Địa Điểm (Place Proposal & Voting)
- Thành viên trong nhóm có thể đề xuất thêm một quán ăn hoặc điểm tham quan vào danh sách chờ (`PENDING`).
- Các thành viên thực hiện bỏ phiếu (**Vote**). Chủ chuyến đi (`Owner`) hoặc biên tập viên (`Editor`) xem số phiếu bầu cao nhất để bấm duyệt (`APPROVED`), tự động đưa địa điểm đó vào lộ trình chính thức của nhóm.

---

## 5. Cộng Đồng Du Lịch & Tài Khoản Cá Nhân (`/community`, `/profile`, Auth)

### Chia Sẻ Cộng Đồng & Nhân Bản Lịch Trình (`/community` & `/community/profile/:id`)
- Tại `/community`, du khách có thể khám phá các lịch trình thực tế được chia sẻ công khai (`Public`), thả tim, bình luận trao đổi kinh nghiệm, hoặc xem trang hồ sơ tác giả tại `/community/profile/:id`.
- Người dùng có thể bấm **"Nhân bản lịch trình" (Clone)** để sao chép toàn bộ chuyến đi hay về mục `/itineraries` của riêng mình và chỉnh sửa lại theo ngày khởi hành mới.

### Đăng Nhập, Bảo Mật, Thông Báo & Đa Ngôn Ngữ
- **Đăng nhập & Xác thực:** Hỗ trợ đăng ký/đăng nhập bằng Email & mật khẩu, đăng nhập nhanh bằng **Google (OAuth)**, xác thực tài khoản qua email/mã OTP (`/verify-email`, `/verify-otp`), và khôi phục mật khẩu khi quên tại `/forgot-password` -> `/reset-password`.
- **Hồ sơ cá nhân (`/profile`) & Thông báo (`/notifications`):** Cập nhật tên hiển thị, ảnh đại diện, thông tin cá nhân tại `/profile`; theo dõi thông báo lời mời chuyến đi, bình luận cộng đồng và trạng thái kiểm duyệt đóng góp tại `/notifications`.
- **Đa ngôn ngữ (VI / EN):** TripGenie hỗ trợ chuyển đổi linh hoạt giữa **Tiếng Việt** và **Tiếng Anh** trên thanh điều hướng, đồng bộ ngôn ngữ hiển thị tên/mô tả địa điểm và ngôn ngữ trả lời của AI Travel Advisor.
