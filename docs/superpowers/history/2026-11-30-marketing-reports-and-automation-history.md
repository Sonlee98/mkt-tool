# Báo cáo marketing, lịch Tactic và lịch sử Creative

Ngày 30/11/2026. Bàn giao working tree local của PandaWind MktPro.

## Chạy thử khi chưa có API key

Đặt biến môi trường `MARKETING_PREVIEW_PASSWORD` cho phiên terminal chạy QA (12–256 ký tự). Trong thư mục `apero-mktpro/backend`, chạy `npm run demo:marketing` rồi mở `http://127.0.0.1:4410`. Cần PostgreSQL đang chạy và `DATABASE_URL` của backend hoặc `VERIFY_DATABASE_URL` trỏ tới một PostgreSQL cho phép tạo schema. Mỗi lần chạy tạo một schema QA riêng. Meta và Google trả lời qua bộ giả lập trong tiến trình. Nhấn Ctrl+C để đóng preview và thu hồi schema.

Đăng nhập preview bằng `qa-browser` và mật khẩu QA đã đặt. Preview mở Cutoff của app AIP922, kỳ 18–25/11/2026. Ngày 18/11 có bảng chốt mẫu, ngày 19/11 có thêm số intraday tạm tính. Để đối soát riêng ngày chốt, chọn cả hai đầu kỳ là 18/11 và nhấn **Xem báo cáo**.

| Thao tác | Kết quả cần thấy |
| --- | --- |
| Mở Cutoff ngày 18/11 | Spend 150.000 VND, revenue 200.000 VND, phí 2%, PL2 46.000 VND. Tổng theo quốc gia khớp tổng ngày. |
| Mở Channel cùng kỳ | Facebook, Google Ads và Organic. Organic có revenue 15.000 VND và spend bằng 0. ROAS của dòng đó hiển thị dấu gạch. |
| Mở Cohort, chọn kỳ 18–25/11, ngày quan sát 25/11 | Cohort 18/11 có D7. Cohort 23/11 hiển thị D7 chưa đủ ngày. Dữ liệu chưa nhập của một tuổi đã đến hạn có trạng thái riêng. |
| Mở Product và Compare App Version | Ngày 25/11 có DAU 200 và 230. Tại D7, phiên bản 1.0 có cỡ mẫu 100 và LTV 1.100 VND. Hai phiên bản được so trên cùng ngày cài và tuổi cohort. |
| Mở Tactics, chọn “QA · scheduled tactic”, Mô phỏng, Lịch thực thi Meta và nhật ký | Xem được lần đã xác nhận và lần bỏ qua do trần budget. Trong preview có thể bật lịch có trần budget và khoảng chờ để thử với Meta giả lập, rồi dừng từ cùng màn hình. |
| Mở Creatives, chọn Lịch sử launch của creative cr-61 | Thấy job, account, trạng thái, lỗi, kết quả đọc từ provider giả lập và thời điểm. Job thành công không có nút retry. Có thể retry riêng job sandbox lỗi rồi mở lại lịch sử để kiểm tra. |

## Dữ liệu và cách tính

- Cutoff và Channel cùng đọc một nguồn. Khi chưa chốt, báo cáo dùng số intraday tạm tính của campaign ngoài demo. Khi nhập bảng chốt, toàn bộ app/ngày chuyển sang bản chốt. Số intraday đến sau tiếp tục được lưu. Muốn sửa số đã chốt, nhập lại đầy đủ các dòng quốc gia/kênh của ngày đó. Tệp cần ghi nguồn, tỷ lệ phí và phạm vi Organic.
- PL2 bằng revenue nhân với (1 − tỷ lệ phí), trừ spend. %PL2 lấy PL2 chia cho revenue sau phí. ROAS lấy tổng revenue chia tổng spend. Bảng chốt giữ tỷ lệ phí ngay trong lần nhập. Công thức kế thừa Intraday và cần nghiệp vụ đối chiếu với một ngày thật.
- Cohort dùng ngày cài, phiên bản và tuổi D0/D1/D3/D7/D14/D21 làm khóa trong mỗi app. Revenue là lũy kế đến tuổi đó. Spend là chi phí mua cohort. LTV lấy revenue chia số user ban đầu. Retention và churn dùng số user do nguồn cung cấp. Product dùng DAU theo ngày/phiên bản và tổng thời lượng cùng lượt hiển thị quảng cáo toàn màn hình. Import lại cùng khóa thay thế giá trị.
- Các tệp JSON nhập từ ngay trong màn báo cáo. Mẫu kiểm thử nằm tại [Cutoff](../../../backend/test/fixtures/marketing/cutoff.json), [Cohort](../../../backend/test/fixtures/marketing/cohort.json) và [Product](../../../backend/test/fixtures/marketing/product.json). Dữ liệu mẫu ghi rõ nguồn Fixture QA.
- Lịch Tactic gắn một tactic đang hoạt động cho mỗi campaign Meta. Worker kiểm tra mỗi phút, kiểm tra budget hoặc trạng thái hiện tại từ Meta, áp trần ngân sách/cooldown và ghi mục tiêu tuyệt đối trước khi gửi. Cặp campaign/giờ có một bản ghi thực thi. Khi kết quả gửi chưa rõ, trạng thái VERIFY chặn lệnh mới và worker đọc lại Meta. Khi giá trị provider khớp đích, worker cập nhật campaign local và ghi CONFIRMED. Dừng lịch ngăn lệnh mới, việc đọc lại lệnh đang chờ vẫn tiếp tục.
- Ngoài preview, bật lịch thật cần admin key của backend và account Meta có quyền với campaign tương ứng. Adapter dùng `META_GRAPH_VERSION` hoặc phiên bản v21.0 đang dùng cho Bulk Launch. Creative đọc trực tiếp trạng thái ad của Meta hoặc trạng thái duyệt Google Ads. Đường đọc Google dùng `GOOGLE_ADS_API_VERSION` với phiên bản account đang hỗ trợ. Kết quả kiểm tra policy nội bộ được ghi nhãn riêng. TikTok hiện chỉ có kiểm tra nội bộ trong luồng Creative này.

## Kiểm chứng và phạm vi bàn giao

Trong thư mục backend, `npm run verify:marketing -- --local` chạy kiểm tra API với schema riêng. Thêm `--browser` để kiểm tra cả index và bundle bằng Python Playwright/Chromium đã cài trên máy. Có thể đặt `VERIFY_DATABASE_URL` để chọn PostgreSQL test riêng. `npm run verify:launch-report` dùng biến này cho bộ hồi quy Bulk Launch–Realtime.

Đã kiểm tra số học tài chính, dữ liệu về muộn, nhập lặp, rollback khi trùng khóa, ngày cohort chưa đủ tuổi, cỡ mẫu theo phiên bản, tương tranh giữa worker, mất phản hồi sau khi provider đã áp ngân sách, cooldown, trần budget, dừng lịch, ánh xạ creative tới ad trên hai account và retry job. Chromium đã đi qua năm màn báo cáo, nhập tệp, nhật ký Tactic và lịch sử Creative trên hai entry point. Bộ hồi quy Bulk Launch–Realtime và bốn test mô phỏng Tactic đã chạy đạt.

Mã chính nằm ở `backend/src/routes/reports.ts`, `backend/src/routes/creativeHistory.ts`, `backend/src/routes/tacticSchedules.ts`, `backend/src/workers/tacticWorker.ts`, `backend/src/db/schema_reports.sql` và `js/modules/liveReports.js`. Migrations chạy qua `ensureDatabaseReady` khi khởi động backend phiên bản mới.

Chưa triển khai hoặc bật lịch trên production. Nghiệm thu bên ngoài còn cần export attribution/analytics, bảng Cutoff doanh nghiệp đã chốt, và account test có quyền đọc ad hoặc đổi budget. Các phép thử ở trên dùng dữ liệu tổng hợp và provider giả lập.
