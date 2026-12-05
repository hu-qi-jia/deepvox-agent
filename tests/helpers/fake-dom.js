// 测试用的最小假 DOM。够用就好：只实现被测代码真正用到的那部分 DOM 接口。
//
// 约定：
// - 节点用 parent 向上找：普通节点走 parentNode，shadow root 走 host
// - 事件默认不冒泡，带 bubbles: true 才沿 parent 链向上派发
// - querySelector / closest / matches 只支持类选择器（.foo）

'use strict';

class FakeNode {
  constructor(doc, tagName) {
    this.ownerDocument = doc;
    this.tagName = tagName;
    this.parentNode = null;
    this.host = null; // 只有 shadow root 用
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.shadowRoot = null;
    this.activeElement = null; // 只有 shadow root 用
    this.rect = null;
    this.style = {};
    this.hidden = false;
    this.value = '';
    this._className = '';
    this._textContent = '';
  }

  get parent() {
    return this.parentNode || this.host || null;
  }

  get firstChild() {
    return this.children[0] || null;
  }

  get isConnected() {
    let node = this;
    while (node) {
      if (node === this.ownerDocument.body) return true;
      node = node.parent;
    }
    return false;
  }

  get className() {
    return this._className;
  }

  set className(value) {
    this._className = String(value);
  }

  get classList() {
    const names = () => this._className.split(/\s+/).filter(Boolean);
    return {
      add: (name) => {
        this._className = [...new Set([...names(), name])].join(' ');
      },
      remove: (name) => {
        this._className = names().filter((item) => item !== name).join(' ');
      },
      contains: (name) => names().includes(name),
      toggle: (name, force) => {
        const should = force === undefined ? !names().includes(name) : !!force;
        if (should) this.classList.add(name);
        else this.classList.remove(name);
        return should;
      },
    };
  }

  /** 有子节点时返回所有后代的文本；没有时返回自己的文本。 */
  get textContent() {
    if (this.children.length === 0) return this._textContent;
    return this.children.map((child) => child.textContent).join('');
  }

  set textContent(value) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this._textContent = String(value);
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child, ref) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    const index = ref ? this.children.indexOf(ref) : -1;
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }

  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) {
      this.children.splice(index, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  contains(other) {
    let node = other;
    while (node) {
      if (node === this) return true;
      node = node.parent;
    }
    return false;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
  }

  dispatchEvent(event) {
    if (!event.target) {
      try {
        Object.defineProperty(event, 'target', { value: this, configurable: true });
      } catch {
        // 真实 Event 的 target 是只读访问器，忽略
      }
    }
    let node = this;
    while (node) {
      for (const fn of [...(node.listeners.get(event.type) || [])]) fn(event);
      if (!event.bubbles || event.propagationStopped) break;
      node = node.parent;
    }
    return true;
  }

  attachShadow() {
    const shadow = new FakeNode(this.ownerDocument, '#shadow-root');
    shadow.host = this;
    this.shadowRoot = shadow;
    return shadow;
  }

  focus() {
    let node = this;
    while (node && node.tagName !== '#shadow-root') node = node.parent;
    if (node) {
      node.activeElement = this;
      this.ownerDocument.activeElement = node.host;
    } else {
      this.ownerDocument.activeElement = this;
    }
  }

  setSelectionRange() {}

  matches(selector) {
    return this.className.split(/\s+/).includes(selector.replace(/^\./, ''));
  }

  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parent;
    }
    return null;
  }

  getBoundingClientRect() {
    return this.rect || { width: 0, height: 0 };
  }
}

function createFakeDoc(href = 'https://b.163.com/deepvox/agentbot?id=10303') {
  const doc = {};
  doc.location = { href };
  doc.activeElement = null;
  doc.visibilityState = 'visible';
  doc.body = new FakeNode(doc, 'BODY');
  doc.createElement = (tag) => new FakeNode(doc, tag.toUpperCase());
  doc.createElementNS = (_ns, tag) => new FakeNode(doc, tag);
  doc.createTextNode = (text) => {
    const node = new FakeNode(doc, '#text');
    node._textContent = String(text);
    return node;
  };
  doc.getElementById = (id) => {
    const stack = [doc.body];
    while (stack.length) {
      const node = stack.pop();
      if (node.getAttribute('id') === id) return node;
      stack.push(...node.children);
    }
    return null;
  };

  // 假 window：只需要监听器的增删和一个手动触发（模拟捕获阶段）。
  const winListeners = new Map();
  doc.defaultView = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const index = list.indexOf(fn);
      if (index >= 0) list.splice(index, 1);
    },
    emit(type, event) {
      for (const fn of [...(winListeners.get(type) || [])]) fn(event);
    },
    listenerCount(type) {
      return (winListeners.get(type) || []).length;
    },
  };

  // 文档级监听（visibilitychange 等）。
  const docListeners = new Map();
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, []);
    docListeners.get(type).push(fn);
  };
  doc.removeEventListener = (type, fn) => {
    const list = docListeners.get(type);
    if (!list) return;
    const index = list.indexOf(fn);
    if (index >= 0) list.splice(index, 1);
  };
  doc.emit = (type, event) => {
    for (const fn of [...(docListeners.get(type) || [])]) fn(event);
  };
  doc.listenerCount = (type) => (docListeners.get(type) || []).length;

  return doc;
}

/** 构造一个事件对象；preventDefault / stopPropagation 记录是否被调用。 */
function createEvent(type, props = {}) {
  return {
    type,
    bubbles: false,
    defaultPrevented: false,
    propagationStopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.propagationStopped = true;
    },
    ...props,
  };
}

module.exports = { FakeNode, createFakeDoc, createEvent };
