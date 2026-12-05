#!/usr/bin/env node
/**
 * word-to-json.mjs
 * 把 word-files/ 里的 .docx 日记批量转成 data/diary.json
 *
 * 用法：
 *   1) npm install mammoth
 *   2) 把 .docx 放进 word-files/（01.docx、day-15.docx、第3天.docx 都可以）
 *   3) node scripts/word-to-json.mjs
 *
 * 说明：
 *   - 文件名里要能识别出天数（1–30），识别不到的文件会跳过并警告。
 *   - 合并写入：只覆盖本次成功解析的天，其他天保持原样。
 *   - 输出格式化 JSON（缩进 2 空格），保留中文不转义。
 */

import { readdir, readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------- 路径 ----------
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// scripts/ 的上一级就是项目根目录
const ROOT = path.resolve(__dirname, '..');
const WORD_DIR = path.join(ROOT, 'word-files');
const DATA_DIR = path.join(ROOT, 'data');
const OUT_FILE = path.join(DATA_DIR, 'diary.json');

// 与前端 calendar.html 的 totalDays 保持一致
const TOTAL_DAYS = 30;

// ---------- 日志 ----------
const log = {
  info: (msg) => console.log(msg),
  ok: (msg) => console.log('  ✓ ' + msg),
  warn: (msg) => console.warn('  ! ' + msg),
  err: (msg) => console.error('  ✗ ' + msg),
  title: (msg) => console.log('\n' + msg)
};

/**
 * 从文件名里提取天数。
 * 支持：01.docx / day-15.docx / day3.docx / 第3天.docx / 2024-01-05.docx(取最后一组数字)
 * 返回 1..TOTAL_DAYS 的整数，识别不到返回 null。
 */
function extractDay(filename) {
  const base = path.basename(filename, path.extname(filename));

  // 中文「第N天」优先
  const zh = base.match(/第\s*(\d{1,3})\s*天/);
  if (zh) {
    const day = Number(zh[1]);
    return isValidDay(day) ? day : null;
  }

  // day-15 / day_15 / day15 / DAY 15
  const en = base.match(/day[\s\-_]*(\d{1,3})/i);
  if (en) {
    const day = Number(en[1]);
    return isValidDay(day) ? day : null;
  }

  // 纯数字开头：01 / 01-xxx / 1_标题
  const leading = base.match(/^(\d{1,3})(?:[^\d]|$)/);
  if (leading) {
    const day = Number(leading[1]);
    if (isValidDay(day)) return day;
  }

  // 兜底：整串里最后一组独立数字（如 2024-01-05 → 5）
  const all = base.match(/\d{1,3}/g);
  if (all && all.length) {
    for (let i = all.length - 1; i >= 0; i -= 1) {
      const day = Number(all[i]);
      if (isValidDay(day)) return day;
    }
  }

  return null;
}

function isValidDay(day) {
  return Number.isInteger(day) && day >= 1 && day <= TOTAL_DAYS;
}

/** 清理纯文本：统一换行、压缩连续空行、去首尾空白 */
function normalizeText(raw) {
  return String(raw)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // 行内多余空白（保留换行结构）
    .replace(/[ \t]+$/gm, '')
    // 3 个以上连续换行压成 2 个
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 读取现有 diary.json；不存在或损坏则从空对象开始 */
async function loadExisting() {
  try {
    const text = await readFile(OUT_FILE, 'utf8');
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      log.warn('现有 diary.json 不是对象结构，将按空对象处理');
      return {};
    }
    return parsed;
  } catch (err) {
    if (err.code === 'ENOENT') {
      log.info('  现有 diary.json 不存在，将新建');
      return {};
    }
    log.warn('读取现有 diary.json 失败（' + err.message + '），将从空对象开始');
    return {};
  }
}

/** 保证 1..TOTAL_DAYS 全部存在，值为字符串 */
function normalizeRecord(record) {
  const out = {};
  for (let day = 1; day <= TOTAL_DAYS; day += 1) {
    const key = String(day);
    const v = record[key];
    out[key] = typeof v === 'string' ? v : '';
  }
  return out;
}

async function main() {
  log.title('Word → JSON 日记转换');

  // 1) 检查 mammoth
  let mammoth;
  try {
    mammoth = await import('mammoth');
  } catch (err) {
    log.err('找不到 mammoth 依赖。请先在项目根目录执行：npm install mammoth');
    process.exitCode = 1;
    return;
  }

  // 2) 检查 word-files/
  try {
    const st = await stat(WORD_DIR);
    if (!st.isDirectory()) throw new Error('不是目录');
  } catch (err) {
    log.err('找不到文件夹 ' + path.relative(ROOT, WORD_DIR) + '/');
    log.info('  请在项目根目录新建 word-files/，把 .docx 放进去后重试。');
    process.exitCode = 1;
    return;
  }

  const files = (await readdir(WORD_DIR)).filter((f) => /\.docx$/i.test(f)).sort();
  if (!files.length) {
    log.warn('word-files/ 里没有 .docx 文件，未做任何修改。');
    return;
  }

  log.info('  发现 ' + files.length + ' 个 .docx 文件');

  // 3) 逐个解析
  const parsed = new Map();   // day → text
  const duplicated = [];      // 重复天数的记录
  let skipped = 0;

  for (const name of files) {
    const day = extractDay(name);

    if (day === null) {
      log.warn('跳过 ' + name + '：文件名里识别不出 1–' + TOTAL_DAYS + ' 的天数');
      skipped += 1;
      continue;
    }

    try {
      const buffer = await readFile(path.join(WORD_DIR, name));
      const result = await mammoth.extractRawText({ buffer });
      const text = normalizeText(result && result.value ? result.value : '');

      if (!text) {
        log.warn('跳过 ' + name + '：文档没有可用文字（第 ' + day + ' 天）');
        skipped += 1;
        continue;
      }

      if (parsed.has(day)) {
        duplicated.push({ day, kept: name, ignored: parsed.get(day).file });
        // 保留先解析到的那个，后面的忽略并记录
        log.warn('第 ' + day + ' 天重复：已使用 ' + parsed.get(day).file + '，忽略 ' + name);
        continue;
      }

      parsed.set(day, { text, file: name });
      log.ok(name + ' → 第 ' + day + ' 天（' + text.length + ' 字）');

      if (result && Array.isArray(result.messages) && result.messages.length) {
        const important = result.messages.filter((m) => m.type === 'error');
        important.forEach((m) => log.warn('  mammoth: ' + m.message));
      }
    } catch (err) {
      log.err('读取失败 ' + name + '：' + err.message);
      skipped += 1;
    }
  }

  // 4) 合并写入
  if (!parsed.size) {
    log.warn('没有任何可用内容被解析，diary.json 未修改。');
    return;
  }

  const existing = await loadExisting();
  const merged = normalizeRecord(existing);

  for (const [day, item] of parsed.entries()) {
    merged[String(day)] = item.text;
  }

  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(OUT_FILE, JSON.stringify(merged, null, 2) + '\n', 'utf8');

  // 5) 汇总
  log.title('完成');
  log.info('  写入 ' + path.relative(ROOT, OUT_FILE));
  log.info('  本次更新 ' + parsed.size + ' 天：' + Array.from(parsed.keys()).sort((a, b) => a - b).join(', '));
  if (skipped) log.info('  跳过 ' + skipped + ' 个文件');
  if (duplicated.length) log.info('  天数重复 ' + duplicated.length + ' 处（已保留首个）');
  log.info('  其余天数内容保持不变');
}

main().catch((err) => {
  log.err('脚本异常：' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});
