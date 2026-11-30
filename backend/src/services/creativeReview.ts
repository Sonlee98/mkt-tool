import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { CREATIVES_UPLOAD_DIR } from './mediaProcessor.js';

const inspect = promisify(execFile);
const script = fileURLToPath(new URL('../../scripts/review_media.py', import.meta.url));
let running = 0;

function verdict(reason: string, passed = false) {
    return {
        tiktokPolicy: passed ? 'Passed' : 'Review', tiktokReason: reason,
        metaPolicy: passed ? 'Approved' : 'Review', metaReason: reason,
        googlePolicy: passed ? 'Approved' : 'Review'
    };
}

export async function reviewCreative(storagePath: string, mediaType: string) {
    if (!storagePath || storagePath.startsWith('seed://')) return verdict('Thiếu file gốc để kiểm tra nội dung.');
    if (running >= 2) return verdict('Bộ kiểm tra đang bận. Có thể chọn kiểm tra lại.');
    running++;
    try {
        const {stdout} = await inspect(process.env.MEDIA_REVIEW_PYTHON || 'python', [
            script, path.join(CREATIVES_UPLOAD_DIR,path.basename(storagePath)),mediaType
        ], {timeout: 55000, maxBuffer: 65536, windowsHide: true, env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'}});
        const result = JSON.parse(stdout);
        if (!result.complete || !result.frames || !Number.isFinite(result.score) || !Array.isArray(result.terms))
            return verdict('Cần rà soát thủ công. ' + (result.reason || 'Chưa đọc được nội dung.'));
        const passed = result.score < 0.70 && result.terms.length === 0;
        const reason = `Kiểm tra nội bộ · ${result.frames} khung hình · ONNX NSFW ${(result.score*100).toFixed(1)}% (ngưỡng 70%) · OCR tiếng Anh: ${result.terms.join(', ') || 'không thấy từ khóa rủi ro'}.`;
        return verdict(reason, passed);
    } catch {
        return verdict('Không chạy xong bộ kiểm tra nội dung cục bộ. Cần rà soát thủ công.');
    } finally {
        running--;
    }
}
