// 从富文本编辑器 DOM 读值的单元测试。用最小假节点，不需要浏览器。

const test = require('node:test');
const assert = require('node:assert/strict');
const { readEditorValue } = require('../src/lib/editor-dom.js');
const { toDisplay, fromDisplay } = require('../src/lib/value-codec.js');

const G = '\uFEFF';

/** 文本节点。 */
const text = (value) => ({ nodeType: 3, nodeValue: value, textContent: value });

/** 元素节点。classes 是类名数组；attrs 是属性表；childNodes 是子节点。 */
function el(tagName, { classes = [], attrs = {}, childNodes = [] } = {}) {
  return {
    nodeType: 1,
    tagName,
    classList: { contains: (name) => classes.includes(name) },
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
    childNodes,
    children: childNodes.filter((node) => node.nodeType === 1),
    textContent: childNodes.map((node) => node.textContent || '').join(''),
  };
}

const p = (...childNodes) => el('P', { childNodes });
const editor = (...blocks) => el('DIV', { classes: ['ql-editor'], childNodes: blocks });

/** 变量标签：外层 varItem，里面是保护字符 + {{名称}} + 保护字符。 */
const chip = (id, name) =>
  el('SPAN', {
    classes: ['varItem'],
    attrs: { 'data-id': id, title: name },
    childNodes: [text(G), el('SPAN', { childNodes: [text(`{{${name}}}`)] }), text(G)],
  });

test('每一行一个 <p>，值用换行连接', () => {
  const root = editor(p(text('第一行')), p(text('第二行')), p(text('第三行')));
  assert.deepEqual(readEditorValue(root), {
    value: '第一行\n第二行\n第三行',
    vars: [],
  });
});

test('变量：在值里是保护字符 + ${id} + 保护字符，并收集 id 和名称', () => {
  const root = editor(p(text(`或 ${G}`), chip('13778', '门店名称'), text(`${G}已有值`)));
  assert.deepEqual(readEditorValue(root), {
    value: `或 ${G}\${13778}${G}已有值`,
    vars: [{ id: '13778', name: '门店名称' }],
  });
});

test('保护字符来自 <p> 的文本节点，不是自己加的', () => {
  // 文本节点里没有保护字符时，值里也没有
  const root = editor(p(text('或 '), chip('13778', '门店名称'), text(' 已有值')));
  assert.equal(readEditorValue(root).value, '或 \${13778} 已有值');
});

test('空行是 <p><br></p>', () => {
  const root = editor(p(text('甲')), p(el('BR')), p(text('乙')));
  assert.equal(readEditorValue(root).value, '甲\n\n乙');
});

test('末尾的空段落不体现在值里（与页面规则一致）', () => {
  const root = editor(p(text('甲')), p(el('BR')));
  assert.equal(readEditorValue(root).value, '甲');
});

test('同一变量出现多次只收集一次；不同变量按首次出现排序', () => {
  const root = editor(
    p(chip('5', '甲'), text('x'), chip('3', '乙')),
    p(chip('5', '甲'), text('y')),
  );
  const result = readEditorValue(root);
  assert.deepEqual(result.vars, [
    { id: '5', name: '甲' },
    { id: '3', name: '乙' },
  ]);
  assert.equal(result.value, '${5}x${3}\n${5}y');
});

test('标签里没有名称文本时，名称用 id 顶上', () => {
  const root = editor(p(el('SPAN', { classes: ['varItem'], attrs: { 'data-id': '7' }, childNodes: [text(G), text(G)] })));
  assert.deepEqual(readEditorValue(root).vars, [{ id: '7', name: '7' }]);
});

test('标签的 data-id 不是数字时当普通文本', () => {
  const root = editor(p(text('a'), el('SPAN', { classes: ['varItem'], attrs: { 'data-id': 'abc' }, childNodes: [text('{{甲}}')] }), text('b')));
  const result = readEditorValue(root);
  assert.equal(result.value, 'a{{甲}}b');
  assert.deepEqual(result.vars, []);
});

test('结束条件分支标签还原成 {结束条件分支:名称}', () => {
  const root = editor(p(text('结束：'), el('SPAN', { classes: ['branchTag'], attrs: { 'data-branch-name': '退改签' }, childNodes: [text('🔀结束条件分支:退改签✕')] })));
  assert.equal(readEditorValue(root).value, '结束：{结束条件分支:退改签}');
});

test('嵌套元素里的文本照常拼接，嵌套里的变量也能读到', () => {
  const root = editor(p(text('a'), el('STRONG', { childNodes: [text('加粗'), chip('9', '丙')] }), text('b')));
  const result = readEditorValue(root);
  assert.equal(result.value, 'a加粗${9}b');
  assert.deepEqual(result.vars, [{ id: '9', name: '丙' }]);
});

test('空编辑器得到空值', () => {
  assert.deepEqual(readEditorValue(editor()), { value: '', vars: [] });
  assert.deepEqual(readEditorValue(null), { value: '', vars: [] });
});

test('与 value-codec 联测：读出的值转成显示文本再转回去，完全一致', () => {
  const root = editor(
    p(text('### 步骤1')),
    p(text(`或 ${G}`), chip('13778', '门店名称'), text(`${G}已有值`)),
    p(el('BR')),
    p(text(G), chip('13778', '门店名称'), text(G), text(G), chip('99', '门店编号'), text(G), text('连续两个')),
  );
  const { value, vars } = readEditorValue(root);
  const display = toDisplay(value, vars);
  assert.equal(
    display,
    '### 步骤1\n或 {{门店名称}}已有值\n\n{{门店名称}}{{门店编号}}连续两个',
  );
  assert.deepEqual(fromDisplay(display, vars), { value, unknown: [] });
});
