#!/usr/bin/env node
/**
 * import-transcripts.mjs
 * 把一批「按天命名」的 .docx 文字稿导入 data/diary.json。
 *
 * 用法：
 *   node scripts/import-transcripts.mjs <源目录> [--dry-run]
 *   node scripts/import-transcripts.mjs ../国王-文字稿
 *
 * 文件名规则：
 *   - DAY1.docx / day-1.docx / 第1天.docx / 01.docx  → 第 1 天
 *   - 同一天有多个文件（如 DAY4(1).docx 与 DAY4(2).docx）→ 按文件名排序拼接
 *   - 文件名里没有天数的，按脚本顶部 EXTRAS 的顺序接在正文之后（默认从第 22 天起）
 *
 * 合并写入：只覆盖本次解析到的天，其余天保持原样。
 */

import { readdir, readFile, writeFile, mkdir, stat, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'data', 'diary.json');
const META_FILE = path.join(ROOT, 'data', 'diary-articles.json');
const TOTAL_DAYS = 30;

/** 同一天多篇的先后顺序（按文件名里的集数 / 番外序号 / 设定序号） */
function orderFromName(name) {
  if (name.includes('飞奔向你3')) return 1;
  if (name.includes('飞奔向你4')) return 2;
  if (name.includes('番外1')) return 3;
  if (name.includes('番外2')) return 4;
  if (name.includes('设定2')) return 3;
  if (name.includes('设定')) return 2;
  if (/[（(]1[）)]/.test(name)) return 1;
  if (/[（(]2[）)]/.test(name)) return 2;
  return 0;
}

/** 文件名里的配对标注：【黄紫】【川野】【all】【RL】【LR】 */
function tagsFromName(name) {
  const m = name.match(/【(黄紫|川野|all|RL|LR)】/);
  return m ? [m[1]] : [];
}

/** 同一天的多篇之间用分隔线隔开（保持顺序，便于在一天里读多篇） */
const ARTICLE_SEP = '\n\n\n────────────\n\n\n';

/**
 * 没有天数标注的文件 → 目标天。
 * 按「番外 → 其他作品 → 设定」的阅读顺序排，接在正文（1–21 天）之后。
 * 想换位置，直接改这里的数字即可。
 */
const EXTRAS = [
  { file: '飞奔向你番外1.docx', day: 22 },
  { file: '飞奔向你番外2.docx', day: 23 },
  { file: '半次元外的爱恋1.docx', day: 24 },
  { file: 'RL设定.docx', day: 25 },
  { file: 'RL设定2.docx', day: 26 }
];

/** 明确要跳过的文件（内容与别的文件重复 / 只是目录） */
const SKIP = [
  '00-目录.docx',
  // 阅读器截图版，内容与「半次元外的爱恋1.docx」重复且更短
  'Image_1796350279656_97.docx'
];

const log = {
  info: (m) => console.log(m),
  ok: (m) => console.log('  ✓ ' + m),
  warn: (m) => console.warn('  ! ' + m),
  err: (m) => console.error('  ✗ ' + m)
};

function isValidDay(n) {
  return Number.isInteger(n) && n >= 1 && n <= TOTAL_DAYS;
}

function dayFromName(name) {
  const base = path.basename(name, path.extname(name));

  const zh = base.match(/第\s*(\d{1,3})\s*天/);
  if (zh && isValidDay(Number(zh[1]))) return Number(zh[1]);

  const en = base.match(/day[\s\-_]*(\d{1,3})/i);
  if (en && isValidDay(Number(en[1]))) return Number(en[1]);

  const leading = base.match(/^(\d{1,3})(?:[^\d]|$)/);
  if (leading && isValidDay(Number(leading[1]))) return Number(leading[1]);

  return null;
}

function normalizeText(raw) {
  return String(raw)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const srcArg = args.find((a) => !a.startsWith('--'));

  if (!srcArg) {
    log.err('请传入源目录，例如：node scripts/import-transcripts.mjs ../国王-文字稿');
    process.exitCode = 1;
    return;
  }

  const SRC = path.resolve(ROOT, srcArg);
  if (!(await exists(SRC))) {
    log.err('找不到目录：' + SRC);
    process.exitCode = 1;
    return;
  }

  let mammoth;
  try {
    mammoth = await import('mammoth');
  } catch {
    log.err('缺少 mammoth 依赖。请先执行：npm install');
    process.exitCode = 1;
    return;
  }

  log.info('源目录：' + SRC);
  log.info('目标文件：' + path.relative(ROOT, OUT_FILE) + (dryRun ? '（试运行，不写入）' : ''));

  const files = (await readdir(SRC)).filter((f) => /\.docx$/i.test(f)).sort();
  if (!files.length) {
    log.warn('目录里没有 .docx 文件');
    return;
  }

  // 1) 归类：按天分组，同一天的文件按文件名排序拼接
  const buckets = new Map();  // day -> [{file, text}]
  const extrasByDay = new Map(EXTRAS.map((e) => [e.file, e.day]));
  const skipped = [];

  for (const name of files) {
    if (SKIP.includes(name)) {
      skipped.push([name, '在跳过列表中']);
      continue;
    }

    let day = dayFromName(name);
    let reason = '';

    if (day === null && extrasByDay.has(name)) {
      day = extrasByDay.get(name);
      reason = '（无天数标注，按 EXTRAS 归入）';
    }

    if (day === null) {
      skipped.push([name, '文件名无法识别天数，且不在 EXTRAS 中']);
      continue;
    }

    let text = '';
    try {
      const buffer = await readFile(path.join(SRC, name));
      const result = await mammoth.extractRawText({ buffer });
      text = normalizeText(result && result.value ? result.value : '');
    } catch (err) {
      log.err('读取失败 ' + name + '：' + err.message);
      continue;
    }

    if (!text) {
      skipped.push([name, '文档没有可用文字']);
      continue;
    }

    if (!buckets.has(day)) buckets.set(day, []);
    const firstLine = (text.split('\n').find((l) => l.trim()) || '').trim();
    buckets.get(day).push({
      file: name,
      text,
      order: orderFromName(name),
      tags: tagsFromName(name),
      title: firstLine
    });
    log.ok(name + ' → 第 ' + day + ' 天（' + text.length + ' 字）' + reason);
  }

  if (!buckets.size) {
    log.warn('没有任何可用内容，json 未修改');
    return;
  }

  // 2) 组装：同一天的多个文件按「集数 / 番外序号 / 设定序号」排好，再用分隔线拼接
  const incoming = {};
  const incomingMeta = {};
  for (const [day, items] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    items.sort((a, b) => (a.order - b.order) || a.file.localeCompare(b.file, 'zh'));
    incoming[String(day)] = items.map((i) => i.text).join(ARTICLE_SEP);
    incomingMeta[String(day)] = items.map((i, idx) => ({
      order: idx + 1,
      title: i.title,
      tags: i.tags,
      file: i.file
    }));
    if (items.length > 1) {
      log.info('  第 ' + day + ' 天合并了 ' + items.length + ' 篇（按顺序）：' + items.map((i) => i.file).join('、'));
    }
  }

  // 3) 读取现有并合并
  let existing = {};
  try {
    const raw = await readFile(OUT_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
  } catch (err) {
    if (err.code !== 'ENOENT') log.warn('读取现有 json 失败（' + err.message + '），从空对象开始');
  }

  const merged = {};
  for (let day = 1; day <= TOTAL_DAYS; day += 1) {
    const key = String(day);
    const v = typeof existing[key] === 'string' ? existing[key] : '';
    merged[key] = v;
  }
  for (const key of Object.keys(incoming)) merged[key] = incoming[key];

  let existingMeta = {};
  try {
    const parsedMeta = JSON.parse(await readFile(META_FILE, 'utf8'));
    if (parsedMeta && typeof parsedMeta === 'object' && !Array.isArray(parsedMeta)) existingMeta = parsedMeta;
  } catch (err) {
    if (err.code !== 'ENOENT') log.warn('读取现有文章标注失败（' + err.message + '），从空对象开始');
  }
  for (const key of Object.keys(incomingMeta)) existingMeta[key] = incomingMeta[key];

  // 4) 汇总
  const days = Object.keys(incoming).map(Number).sort((a, b) => a - b);
  const totalChars = Object.values(incoming).reduce((s, t) => s + t.length, 0);

  log.info('');
  log.info('本次导入 ' + days.length + ' 天，共 ' + totalChars + ' 字：' + days.join(', '));
  if (skipped.length) {
    log.info('跳过 ' + skipped.length + ' 个：');
    skipped.forEach(([f, why]) => log.warn(f + '：' + why));
  }

  const json = JSON.stringify(merged, null, 2) + '\n';

  if (dryRun) {
    log.info('试运行结束，未写入。');
    return;
  }

  await mkdir(path.dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, json, 'utf8');
  await writeFile(META_FILE, JSON.stringify(existingMeta, null, 2) + '\n', 'utf8');
  log.info('已写入 ' + path.relative(ROOT, OUT_FILE) + '（' + json.length + ' 字节）');
  log.info('已写入 ' + path.relative(ROOT, META_FILE) + '（文章顺序与标注）');
}

main().catch((err) => {
  log.err('脚本异常：' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});
