# Các chức năng từ bản lưu HTML Apero

## Phạm vi

Đối chiếu 16 bản lưu ngày 18/11/2026 trong thư mục workspace với các màn hình của app. Mốc giờ dưới đây là phần cuối của tên file Apero. Hai bản HTML standalone và entry point index dùng chung các module nghiệp vụ. Bản ở thư mục workspace giữ tiêu đề và thanh điều hướng Apero.

| Bản lưu | Luồng trong app |
| --- | --- |
| 20:31:31 | Intraday lọc đồng thời nhiều product, hiển thị theo dimension/metric, chọn tiền tệ, xuất bảng. |
| 20:33:55, 20:35:05, 20:35:24, 20:35:35 | Bốn tab Template có phân trang. Application mở link app. Page có lọc theo app, sửa, sao chép và xóa. |
| 20:36:08, 20:36:42, 20:36:56 | Form Campaign lưu lịch, ngôn ngữ, attribution và ROAS goal. Ads hỗ trợ nhiều primary text, headline, description. Page liên kết với App Template Facebook. |
| 20:38:24, 20:38:51 | Danh sách Tactic và Package có phân trang. Package cho sửa cấu hình, tạo bản sao và xóa khi không vướng dữ liệu tham chiếu. |
| 20:39:16 | Creative có bộ lọc tags, thị trường, ngôn ngữ, format, owner, ngày cập nhật. Chọn tất cả áp dụng cho trang hiện tại. Xem lịch sử launch và retry từ từng creative. |
| 20:41:43, 20:42:17, 20:43:06 | Cutoff, Cohort và Channel có lọc kỳ, quốc gia, kênh, đổi USD/VND, chọn cột và xuất bảng. Cutoff hỗ trợ DAU và first opens cấp ngày, paid installs và CPI. Cohort có day order và Channel có số liệu cohort theo kênh khi nguồn cung cấp chiều đó. |
| 20:43:40, 20:44:06 | Product và Compare Version hỗ trợ lọc loại user, nhóm số lần và phiên bản, chuỗi chỉ số theo ngày, Show Avg, D28, retention, churn, LTFE và tỷ lệ final event. |

Các màn Business, Monetization, Administration và Data Management xuất hiện trong app HTML. Business dùng bảng chốt Cutoff cùng chi phí hạ tầng. Monetization lưu snapshot Ads/IAP theo app/ngày. Administration quản lý thành viên, khóa cá nhân và quyền viewer/analyst/operator/admin. Form Cutoff ghi vào PostgreSQL theo khóa app/ngày/quốc gia/kênh.

## Thử với dữ liệu QA

### Đối chiếu lại riêng 16 bản chụp

- Intraday cho chọn nhiều campaign từ danh sách theo sản phẩm. Các cột ROAS, Spend, Revenue, Conversion, CPI, LTV và Last update sắp xếp trong từng cấp product, channel và campaign.
- Danh sách Template hiển thị ngôn ngữ campaign, objective và các biến thể nội dung Ads có thể mở rộng. Package hiển thị Ad Template, thời điểm tạo/cập nhật và cho tìm account trong form. Retry trên thẻ Creative mở các job lỗi liên quan.
- Cutoff có bảng theo ngày, quốc gia, kênh/ngày và quốc gia/ngày. Khi có số liệu người dùng riêng cho quốc gia, nhập `audienceByCountry` theo app/ngày để tránh đếm DAU hai lần qua các kênh. Khi cộng nhiều ngày, số này là tổng DAU-ngày.
- Cohort có sáu bảng như bản 20:42:17. ROAS tổng hợp theo ngày và quốc gia, LTV theo ngày, ROAS Ads, ROAS IAP, Gia Tốc. Mốc import gồm D35, D45, D60, D90 và D120. Day order lọc cohort đủ số ngày tuổi tính đến ngày quan sát. Tổng đến hiện tại lấy mốc quan sát mới nhất của từng cohort; hệ số Dn/D0 so LTV của các cohort có đủ cả hai mốc. Doanh thu Ads và IAP dùng số lũy kế nguồn gửi cho mỗi tuổi.
- Channel có năm bảng như bản 20:43:06. Ba bảng so sánh theo kênh, quốc gia và kênh/ngày. Hai bảng Product Metric theo kênh có LTV, LTI, retention và churn. LTI dùng số lượt hiển thị trên mỗi user của cohort. Có thể nhập riêng doanh thu và impressions cho Native, Banner, Reward và Inter. Giá trị 0 được phân biệt với thiếu nguồn.
- Compare Version hiển thị các mốc LTV, retention, churn và LTFE cho hai version trên các ngày cài chung tại mỗi tuổi. LTFE dùng tổng final events lũy kế chia cho số user; tỷ lệ user có final event là cột riêng. Bản HTML không cung cấp đặc tả công thức nội bộ của Apero.
- Bảng báo cáo hỗ trợ sắp xếp, chọn cột, đổi USD/VND và xuất riêng từng bảng. Chromium đã đi qua các màn đại diện cho 16 bản chụp trên index và bundle. QA đang phục vụ cùng cổng 4411, dùng lại schema QA đã có. Chỉ các dòng fixture khớp nguồn và số liệu mẫu mới được điền thêm thành phần doanh thu để thử.

Trong thư mục `apero-mktpro/backend`, `npm run demo:marketing` tạo schema riêng trên PostgreSQL cấu hình trong backend. Dùng `MARKETING_PREVIEW_PORT` để chọn cổng. Phiên QA của đợt này dùng `http://127.0.0.1:4411`. Chọn app AIP922 và kỳ 18–25/11/2026.

- Business hiển thị lợi nhuận sau hạ tầng 36.000 VND cho ngày 18/11. Monetization có doanh thu 140.000 VND. Nút Excel tạo workbook XML mở bằng Excel, gồm các cột đang hiển thị. Có thể sao chép bảng vào Google Sheets khi chưa cấu hình OAuth.
- Product nhận thêm các trường tùy chọn `country`, `channel`, `userType`, `orderBucket`, `sessions`, `nonAdSeconds`, `newUsers`, `finalSteps`, `finalUsers`, `finalSessions`. Cohort nhận bốn chiều phân đoạn tương tự cùng `installs` và `finalUsers`. Mỗi tổ hợp chiều nhập vào cần là một phân rã đầy đủ, các dòng cùng mức không chồng lặp người dùng. Khi cả tổng lẫn phân rã cùng tồn tại, API chọn một mức cho từng ngày/phiên bản/tuổi. Ô thiếu dữ liệu hiển thị dấu gạch.
- File Monetization thay toàn bộ các mạng và gói của một app/ngày trong một transaction. `subscribers` là số lượng vào ngày cuối có dữ liệu trong kỳ. ARPDAU dùng số user hoạt động theo ngày. Chi phí hạ tầng 0 cần nhập rõ nếu đã đối soát. P&L chỉ hiện lợi nhuận cuối khi có chi phí và nguồn xác nhận phạm vi Organic.
- Bản hiện tại dùng tài khoản MktPro và cookie phiên cho trình duyệt. Quản trị viên cấp hoặc đổi khóa API của thành viên trong Administration. Xem [hướng dẫn đăng nhập và phân quyền](../../../README.md#tài-khoản-và-đăng-nhập).

## Kiểm chứng

`npm run verify:marketing -- --local --browser` chạy API và Chromium trên schema riêng. Đã kiểm tra hai entry point của repo, tải workbook và đọc lại nội dung XML, nhập Cutoff từng dòng mà vẫn giữ các dòng khác, thu hồi quyền, lưu thêm headline, upload ảnh và đọc lại byte, lọc theo tag. Đã mở cả hai bản standalone bằng đường dẫn file và kiểm tra Business với backend QA được chỉ định cho phép thử. Bộ hồi quy Bulk Launch–Realtime và 4 test Tactic đã chạy đạt.

Mã chính nằm trong `backend/src/routes/reports.ts`, `backend/src/routes/team.ts`, `backend/src/services/reportAnalytics.ts`, `js/modules/liveReports.js`, `js/reportExport.js` và các module Template, Package, Creative, Intraday, Admin, Data Management. Migrations đi theo bước khởi động backend hiện có.

Không có deploy production trong đợt này. Số liệu nghiệm thu là fixture. Xuất thẳng lên Drive cần `GOOGLE_SHEETS_CLIENT_ID`, origin đã khai báo và người dùng đăng nhập Google cấp quyền. Việc tạo file trên Drive thật, các lệnh quảng cáo với credential thật và đối soát tài chính doanh nghiệp còn chờ tài khoản/dữ liệu nguồn.
