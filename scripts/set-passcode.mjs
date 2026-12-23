import { randomBytes, scryptSync } from 'node:crypto';

const passcode = process.argv.slice(2).join(' ');
if (!passcode) {
  console.error('用法：npm run passcode -- "你的访问口令"');
  console.error('口令不会保存到仓库；只把哈希写进 .env.local 或部署环境变量。');
  process.exit(1);
}
if (passcode.length < 12) {
  console.error('口令至少 12 个字符。外置大脑里会有你的真实信息，请使用足够长的口令。');
  process.exit(1);
}
const salt = randomBytes(16).toString('hex');
const derived = scryptSync(passcode, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
console.log(`BRAIN_PASSCODE_HASH=scrypt$${salt}$${derived}`);
console.log('SESSION_SECRET=' + randomBytes(32).toString('base64url'));
