import { uiText } from '../ui-language.js';

// Display only. Never derive authority from the title or substitute these
// localized captions for the original Pi response values.
const reject = '拒绝 / Reject', inspect = '查看参数 / View arguments', once = '允许一次 / Allow once';
const remember = '本会话始终允许相同参数 / Always allow identical arguments this session';

export function approvalChoice(request) {
  if ((request.method || request.kind) !== 'select') return null;
  const values = request.optionValues || request.options;
  if (!values || values[0] !== reject) return null;
  const initial = values.length === 3 && values[1] === inspect && values[2] === once;
  const scoped = values.length === 3 && values[1] === once && values[2] === remember;
  const oneShotOnly = values.length === 2 && values[1] === once;
  if (!initial && !scoped && !oneShotOnly) return null;
  const match = /^(read|ls|find|grep|write|edit|bash) · (.+)$/s.exec(request.title);
  if (!match) return null;
  const [, tool, text] = match;
  const names = { read: ['读取文件','Read file'], ls: ['列出目录','List directory'],
    find: ['查找文件','Find files'], grep: ['搜索内容','Search contents'], write: ['写入文件','Write file'],
    edit: ['修改文件','Edit file'], bash: ['执行命令','Run command'] };
  const title = uiText(...names[tool]) + ' · ' + tool;
  let detail = text;
  if (initial) {
    const parts = text.split(' · ');
    if (tool === 'bash') {
      const [zh,en] = text.split(' / ');
      detail = uiText(zh, en || zh);
    } else {
      detail = parts.slice(1).map(part => part
        .replace('路径位于工作目录内 / inside working directory', uiText('工作目录内','Inside working directory'))
        .replace('路径指向工作目录外 / outside working directory', uiText('工作目录外','Outside working directory'))
        .replace('路径范围未知 / path unknown', uiText('路径范围未知','Path unknown'))
        .replace('（未核实链接 / links unchecked）', uiText('（未核实链接）',' (links unchecked)'))
        .replace('字节 / bytes', uiText('字节','bytes'))).join(' · ') || text;
    }
  } else {
    detail = text.replace(/ · 部分参数已隐藏 \/ Some fields hidden$/, uiText(' · 部分参数已隐藏',' · Some fields hidden'));
  }
  return {
    title, detail, initial, primaryIndex: values.indexOf(once),
    note: scoped ? uiText('始终允许仅对本会话中参数相同的调用生效。', 'Always allow applies only to identical arguments in this session.') : '',
    labels: values.map(value => value === reject ? uiText('拒绝','Reject') : value === inspect ? uiText('查看参数','View arguments')
      : value === once ? uiText('允许一次','Allow once') : uiText('本会话始终允许','Always allow this session')),
  };
}

export function appendChoiceDetails(row, choice) {
  if (!choice) return;
  const detail = document.createElement('p');
  detail.className = choice.initial ? 'approval-scope' : 'approval-arguments';
  detail.textContent = choice.detail;
  row.append(detail);
}
