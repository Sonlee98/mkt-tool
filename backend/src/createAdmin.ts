import { randomUUID } from 'node:crypto';
import { ensureDatabaseReady, pool } from './db/pool.js';
import { hashPassword, validPassword, validUsername } from './auth.js';

try {
    const username = process.argv[2]?.toLowerCase();
    if (!validUsername(username)) throw Error('Tên đăng nhập gồm 3–64 chữ thường, số hoặc . _ -');
    let input = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) input += chunk;
    const password = input.replace(/[\r\n]+$/, '');
    if (!validPassword(password)) throw Error('Mật khẩu cần có 12–256 ký tự.');
    await ensureDatabaseReady();
    const result = await pool.query(
        `INSERT INTO marketers(id,full_name,username,password_hash,access_role,enabled)
        VALUES ($1,$2::text,$2::text,$3,'admin',true) ON CONFLICT(username) DO NOTHING RETURNING id`,
        [randomUUID(), username, await hashPassword(password)]
    );
    if (!result.rowCount) throw Error('Tên đăng nhập đã tồn tại.');
    console.log('Đã tạo tài khoản quản trị ' + username);
} catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
} finally {
    await pool.end();
}
