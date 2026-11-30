# Hoàn thiện bốn chức năng Apero ngày 30/11/2026

- Tactic cho phép chọn nhiều điều kiện AND, sáu chỉ số, năm phép so sánh, cửa sổ giờ và tần suất cho từng rule. Nhật ký lưu mã rule để kiểm tra Daily qua nhiều lần chạy trong cùng ngày báo cáo. Rules v1 vẫn dùng được. Các điểm chính nằm trong `tacticSimulation.ts`, `campaignSimulation.ts`, `ingestService.ts`, `tacticWorker.ts` và `js/modules/tactics.js`.
- Bulk Launch Meta tải byte ảnh qua adimages, lưu hash theo tài khoản và SHA-256, dùng SINGLE_IMAGE khi tạo creative và tiếp tục tạo ad. Ảnh và video có thể ở cùng batch. Lịch sử thao tác và cache được dùng khi retry. Các điểm chính nằm trong `bulkLaunchAdapters.ts`, `batchPlanner.ts` và `bulkLaunchWorker.ts`.
- Upload và Re-check Creative đọc file qua `creativeReview.ts` và `review_media.py`. Cách cài môi trường và phạm vi đánh giá nằm trong [hướng dẫn kiểm tra nội dung](../../features/creatives/local-review.md).
- Báo cáo truy vấn các giá trị bộ lọc theo app trong PostgreSQL. Chọn nhiều mục trong một chiều dùng OR, các chiều kết hợp bằng AND. DAU theo quốc gia được cộng một lần cho mỗi quốc gia/ngày. Khi lọc theo kênh, DAU cấp app được để trống. Mã chính nằm trong `routes/reports.ts` và `js/modules/liveReports.js`.

## Kiểm chứng và phiên QA

TypeScript và năm bài test Tactic đạt. Trên hai schema PostgreSQL độc lập, verify:launch-report kiểm byte ảnh, hash, creative ảnh và video trong một batch, retry và sử dụng lại cache giữa hai job. verify:marketing kiểm tra nhật ký Daily, dữ liệu thiếu và số 0, tổng hợp nhiều thị trường và kênh, đối chiếu kết quả API và chạy Chromium trên index và standalone. Chromium đã lưu rule AND, chọn nhiều giá trị và đổi app, upload ảnh và tạo batch ảnh đến SUCCEEDED qua Meta giả lập. Ảnh có chữ CASINO và video ba khung hình cần rà soát. Ảnh sạch mang tên casino.png đạt và ảnh hỏng cần rà soát.

Đã build bundle, kiểm tra script và đồng bộ phần JavaScript của bản standalone ở thư mục cha. Phiên QA mới chạy tại http://127.0.0.1:4412 với schema thử riêng. Đã mở hai entry point trên phiên này và kiểm tra báo cáo AIP922, kỳ 18–25/11/2026. Lệnh khởi động lại phiên QA cũ ở 4411 bị cơ chế thực thi chặn. Tiến trình cũ vẫn hoạt động.

Chưa deploy production. Nghiệm thu sử dụng dữ liệu mẫu và phản hồi quảng cáo giả lập. Đối soát số liệu doanh nghiệp cần Cutoff và analytics thực. Kiểm chứng trạng thái do nền tảng quảng cáo trả về cần tài khoản thật.
