// 从富文本编辑器的 DOM 读出字段值和变量清单。
//
// 页面里的结构（见 .agent/research/FINDINGS.md）：
// - 编辑区是 .ql-editor，每一行是一个 <p>
// - 变量是 <span class="varItem" data-id="13778">…{{门店名称}}…</span>
// - 行内嵌入两侧的保护字符 U+FEFF 是 <p> 里的文本节点，属于字段值的一部分
// - 结束条件分支是 <span class="branchTag" data-branch-name="…">
//
// 只依赖最小节点接口（children / childNodes / nodeType / classList / getAttribute /
// textContent / tagName），所以 node 测试可以用假节点直接测。

(function (root) {
  'use strict';

  const ELEMENT_NODE = 1;
  const TEXT_NODE = 3;

  function chipName(node) {
    const text = String(node.textContent || '').replace(/\{\{|\}\}/g, '').trim();
    return text || String(node.getAttribute('data-id') || '');
  }

  function readBlock(block, vars, seen) {
    let out = '';
    const nodes = block.childNodes || [];
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node.nodeType === TEXT_NODE) {
        out += node.nodeValue !== undefined ? node.nodeValue : node.textContent || '';
        continue;
      }
      if (node.nodeType !== ELEMENT_NODE) continue;

      const classes = node.classList;
      if (classes && classes.contains('varItem')) {
        const id = String(node.getAttribute('data-id') || '');
        if (/^-?\d+$/.test(id)) {
          out += `\${${id}}`;
          if (!seen.has(id)) {
            seen.add(id);
            vars.push({ id, name: chipName(node) });
          }
        } else {
          out += node.textContent || '';
        }
        continue;
      }
      if (classes && classes.contains('branchTag')) {
        const name = node.getAttribute('data-branch-name');
        out += name ? `{结束条件分支:${name}}` : node.textContent || '';
        continue;
      }
      if (node.tagName === 'BR') continue;
      out += readBlock(node, vars, seen);
    }
    return out;
  }

  /**
   * @param root 编辑区元素（.ql-editor）
   * @returns {{ value: string, vars: Array<{id: string, name: string}> }}
   */
  function readEditorValue(root) {
    const vars = [];
    const seen = new Set();
    const lines = [];
    const blocks = root && root.children ? root.children : [];
    for (let i = 0; i < blocks.length; i += 1) {
      lines.push(readBlock(blocks[i], vars, seen));
    }
    let value = lines.join('\n');
    // 页面自己的规则：编辑器的值去掉结尾的一个换行，所以末尾的空段落不体现在值里。
    if (value.endsWith('\n')) value = value.slice(0, -1);
    return { value, vars };
  }

  const api = { readEditorValue };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PromptEditorDom = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
