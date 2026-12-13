# -*- coding: utf-8 -*-
"""
从两份聊天记录 docx 提取数据：

  聊天记录HY.docx  ->  data/chat-hy.json        （日历页手机聊天记录）
  聊天记录YY.docx  ->  data/comments-yy.json    （博客页原文评论）

约定（来自原始文档）：
  #  开头  -> yin（尹师傅）
  *  开头  -> king（国王）
  文档里的 A / B / C / O 只是整理用的分段标记，解析时丢弃。
  （day 10&11）这种跨天标记会让两天共用同一批消息。

用法：
  python scripts/conversation-to-json.py <聊天记录HY.docx> <聊天记录YY.docx>

依赖：python-docx（pip install python-docx）
"""
import io
import os
import re
import json
import sys

DAY_RE = re.compile(r'^[（(]\s*day\s*([0-9]+(?:\s*[&＆]\s*[0-9]+)?)\s*[)）]', re.I)
MARK_RE = re.compile(r'^([ABCO])\s*(?:[（(][^）)]*[）)])?\s*[：:]?\s*$')
MARK2_RE = re.compile(r'^[ABCO]\s*[（(][^）)]*[）)]\s*$')

TOTAL_DAYS = 30


def read_docx(path):
    import docx
    d = docx.Document(path)
    return [p.text.rstrip() for p in d.paragraphs]


def parse(lines):
    blocks = []
    cur = None
    for raw in lines:
        st = raw.strip()
        if not st:
            continue
        m = DAY_RE.match(st)
        if m:
            nums = [int(x) for x in re.findall(r'\d+', m.group(1))]
            cur = {'days': nums, 'msgs': []}
            blocks.append(cur)
            continue
        if cur is None:
            continue
        # 丢弃纯分段标记（A / B / C / O，可能带括号备注）
        if MARK_RE.match(st) or MARK2_RE.match(st):
            continue
        if st.startswith('#'):
            who, text = 'yin', st[1:].strip()
        elif st.startswith('*'):
            who, text = 'king', st[1:].strip()
        else:
            # 续行：沿用上一条的说话人
            who = cur['msgs'][-1]['who'] if cur['msgs'] else 'yin'
            text = st
        text = text.strip()
        if text:
            cur['msgs'].append({'who': who, 'text': text})
    return blocks


def to_map(blocks, total=TOTAL_DAYS):
    out = {}
    for b in blocks:
        if not b['msgs']:
            continue
        for d in b['days']:
            if 1 <= d <= total:
                out[str(d)] = b['msgs']
    return out


def dump(obj, path):
    io.open(path, 'w', encoding='utf-8', newline='\n').write(
        json.dumps(obj, ensure_ascii=False, indent=1)
    )


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 1
    hy_path, yy_path = sys.argv[1], sys.argv[2]
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    data_dir = os.path.join(root, 'data')

    chat = to_map(parse(read_docx(hy_path)))
    blog = to_map(parse(read_docx(yy_path)))

    dump(chat, os.path.join(data_dir, 'chat-hy.json'))
    dump(blog, os.path.join(data_dir, 'comments-yy.json'))

    print('chat-hy.json     : %d 天, %d 条' % (len(chat), sum(len(v) for v in chat.values())))
    print('comments-yy.json : %d 天, %d 条' % (len(blog), sum(len(v) for v in blog.values())))
    return 0


if __name__ == '__main__':
    sys.exit(main())
