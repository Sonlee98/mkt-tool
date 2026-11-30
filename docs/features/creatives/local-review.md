# Kiểm tra nội dung Creative trên máy chạy backend

Upload có bật kiểm tra tự động và nút Re-check AI Policy cùng đọc file trong thư mục media của backend. Cài các thành phần sau bằng tài khoản chạy backend. Đợt kiểm tra trên Windows dùng Python 3.11.

```powershell
cd backend
python -m pip install -r scripts/media-review-requirements.txt
python scripts/setup_media_review.py
```

Cài Tesseract với dữ liệu ngôn ngữ `eng`. Backend tìm executable qua PATH hoặc vị trí mặc định của Tesseract trên Windows. Có thể đặt `TESSERACT_CMD` thành đường dẫn đầy đủ. Dùng `MEDIA_REVIEW_PYTHON` để chọn Python của virtualenv. Script setup tải mô hình một lần, kiểm hash SHA-256 và lưu vào cache của người chạy. Có thể đặt cùng một `PANDAWIND_MODEL_DIR` cho bước setup và backend.

Bộ kiểm tra chạy cục bộ trên CPU, dùng mô hình `onnx-community/nsfw_image_detection-ONNX` và OCR tiếng Anh. Với ảnh PNG/JPEG/WebP, bộ kiểm tra đọc một khung hình. Với video MP4/MOV dài ít nhất một giây, nó lấy các khung hình ở đầu, 40% và 80% thời lượng. Video ngắn hơn dùng một khung hình. Trường lý do ghi số khung hình đã kiểm, điểm hình ảnh cao nhất và từ khóa OCR đã khớp.

Trạng thái nội bộ chuyển sang `Review` nếu điểm lớp NSFW đạt 0,70 hoặc OCR gặp một từ khóa trong danh sách kiểm tra. Ngưỡng này là lựa chọn của ứng dụng. File thiếu/hỏng, hết thời gian, thiếu mô hình/OCR hoặc hai tiến trình đang bận cũng trả `Review` kèm lý do. Phạm vi gồm hình ảnh và chữ trên các khung hình đã lấy. Phản hồi duyệt thực tế của nền tảng được đọc riêng trong lịch sử launch.
