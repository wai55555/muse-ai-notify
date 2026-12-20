// Dependency-free test harness: fake DOM, fake Chrome, and a VM loader for the shipped files.

'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

/* ------------------------------------------------------------------ */
/* DOM                                                                 */
/* ------------------------------------------------------------------ */

class FakeNode {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.nodeType = 1;
    this.ownerDocument = ownerDocument || null;
    this.attributes = new Map();
    this.children = [];
    this._allNodes = [];
    this.parentElement = null;
    this._text = '';
    this.hidden = false;
    this.listeners = {};
    this.id = '';
  }
  get className() { return this.getAttribute('class') || ''; }
  get options() { return this.tagName === 'SELECT' ? this.children.filter((child) => child.tagName === 'OPTION') : undefined; }
  get classList() {
    const node = this;
    const list = () => (node.getAttribute('class') || '').split(/\s+/).filter((item) => item.length > 0);
    const write = (items) => node.setAttribute('class', items.join(' '));
    return {
      add(...names) { const items = list(); for (const name of names) if (items.indexOf(name) === -1) items.push(name); write(items); },
      remove(...names) { write(list().filter((item) => names.indexOf(item) === -1)); },
      contains(name) { return list().indexOf(name) !== -1; },
      toggle(name, force) {
        const has = list().indexOf(name) !== -1;
        const next = force === undefined ? !has : !!force;
        if (next && !has) { const items = list(); items.push(name); write(items); }
        if (!next && has) write(list().filter((item) => item !== name));
        return next;
      }
    };
  }
  get value() { return this.getAttribute('value') === null ? '' : this.getAttribute('value'); }
  set value(next) { this.setAttribute('value', next); }
  set className(value) { this.setAttribute('class', value); }
  get firstChild() { return this.children.length > 0 ? this.children[0] : null; }
  get childNodes() { return (this._allNodes || this.children).slice(); }
  get textContent() {
    if (this.nodeType === 3) return this._text;
    let out = this._text;
    for (const child of (this._allNodes || this.children)) out += child.textContent;
    return out;
  }
  set textContent(value) {
    this.children = [];
    this._allNodes = [];
    this._text = String(value == null ? '' : value);
  }
  get innerText() {
    if (this.nodeType === 3) return this._text;
    const blockTags = ['DIV', 'P', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE'];
    const nodes = this._allNodes || this.children;
    let out = this._text || '';
    for (const child of nodes) {
      if (child.tagName === 'BR') { out += '\n'; continue; }
      const text = child.nodeType === 3 ? child._text : child.innerText;
      if (child.nodeType === 1 && blockTags.indexOf(child.tagName) !== -1) {
        if (out && out.charAt(out.length - 1) !== '\n') out += '\n';
        out += text;
      } else {
        out += text;
      }
    }
    return out;
  }
  set innerText(value) { this.textContent = value; }

  get nodeValue() { return this._text; }
  set nodeValue(value) { this._text = String(value == null ? '' : value); }
  setAttribute(name, value) {
    const key = String(name);
    this.attributes.set(key, String(value));
    if (key === 'id') this.id = String(value);
    if (key === 'hidden') this.hidden = true;
  }
  getAttribute(name) {
    if (name === 'class') return this.attributes.has('class') ? this.attributes.get('class') : null;
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'id') this.id = '';
    if (name === 'hidden') this.hidden = false;
  }
  hasAttribute(name) { return this.attributes.has(name); }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    this._allNodes.push(child);
    return child;
  }
  insertBefore(child, reference) {
    child.parentElement = this;
    const at = reference ? this._allNodes.indexOf(reference) : -1;
    if (at === -1) {
      this.children.push(child);
      this._allNodes.push(child);
    } else {
      this._allNodes.splice(at, 0, child);
      const elementAt = this.children.indexOf(reference);
      if (elementAt === -1) this.children.push(child);
      else this.children.splice(elementAt, 0, child);
    }
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    const allIndex = this._allNodes ? this._allNodes.indexOf(child) : -1;
    if (allIndex >= 0) this._allNodes.splice(allIndex, 1);
    child.parentElement = null;
    return child;
  }
  addEventListener(type, handler, capture) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push({ handler, capture: !!capture });
  }
  removeEventListener(type, handler, capture) {
    if (!this.listeners[type]) return;
    const wantedCapture = !!capture;
    this.listeners[type] = this.listeners[type].filter((item) => !(
      item.handler === handler && item.capture === wantedCapture
    ));
  }
  dispatchEvent(event) {
    const evt = event || {};
    evt.target = evt.target || this;
    let propagationStopped = false;
    const originalStop = typeof evt.stopPropagation === 'function' ? evt.stopPropagation : null;
    try {
      evt.stopPropagation = function stopPropagation() {
        propagationStopped = true;
        if (originalStop) originalStop.call(evt);
      };
    } catch (err) { /* ignore */ }
    const path = [];
    let node = this;
    while (node) {
      path.push(node);
      node = node.parentElement;
    }
    const invoke = (target, captureOnly, targetPhase) => {
      const handlers = (target.listeners[evt.type] || []).slice();
      let stopped = false;
      for (const entry of handlers) {
        if (!targetPhase && entry.capture !== captureOnly) continue;
        entry.handler.call(target, evt);
        if (propagationStopped) stopped = true;
      }
      return stopped;
    };
    for (let i = path.length - 1; i >= 1; i -= 1) {
      if (invoke(path[i], true, false)) return true;
    }
    if (invoke(path[0], false, true)) return true;
    for (let i = 1; i < path.length; i += 1) {
      if (invoke(path[i], false, false)) return true;
    }
    return true;
  }
  matches(selector) { return matchesSelector(this, selector); }
  closest(selector) {
    let node = this;
    while (node) {
      if (node.nodeType === 1 && matchesSelector(node, selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) { return querySelectorAll(this, selector); }
  querySelector(selector) { return querySelectorAll(this, selector)[0] || null; }
  getElementById(id) { return querySelectorAll(this, '#' + id)[0] || null; }
}

class FakeTextNode extends FakeNode {
  constructor(text) {
    super('#text');
    this.nodeType = 3;
    this._text = String(text);
  }
  get textContent() { return this._text; }
  set textContent(value) { this._text = String(value); }
}


function splitTopLevel(input, separator) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '[') depth += 1;
    if (ch === ']') depth -= 1;
    if (ch === separator && depth === 0) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

function parseCompound(source) {
  const compound = { tag: null, id: null, attrs: [] };
  let rest = source;
  const tagMatch = rest.match(/^([A-Za-z][\w-]*|\*)/);
  if (tagMatch) {
    compound.tag = tagMatch[1] === '*' ? null : tagMatch[1].toUpperCase();
    rest = rest.slice(tagMatch[0].length);
  }
  const idMatch = rest.match(/#([\w-]+)/);
  if (idMatch) { compound.id = idMatch[1]; rest = rest.replace(idMatch[0], ''); }
  const attrRe = /\[\s*([\w-]+)\s*(?:([~*^$]?=)\s*("([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]/g;
  let match;
  while ((match = attrRe.exec(rest)) !== null) {
    compound.attrs.push({
      name: match[1],
      op: match[2] || null,
      value: match[4] !== undefined ? match[4] : (match[5] !== undefined ? match[5] : match[6])
    });
  }
  return compound;
}

function parseSelector(selector) {
  return splitTopLevel(selector, ',').map((group) => {
    const tokens = splitTopLevel(group, ' ').map((part) => part.trim());
    const compounds = [];
    let currentPart = '';
    for (const token of tokens) {
      if (token === '>' || token === '+' || token === '~') {
        throw new Error('combinator not supported: ' + token);
      }
      currentPart += (currentPart ? ' ' : '') + token;
    }
    for (const token of currentPart.split(/\s+(?![^\[]*\])/)) {
      if (!token) continue;
      compounds.push(parseCompound(token));
    }
    return compounds;
  });
}

function matchesCompound(node, compound) {
  if (!node || node.nodeType !== 1) return false;
  if (compound.tag && node.tagName !== compound.tag) return false;
  if (compound.id && node.id !== compound.id) return false;
  for (const attr of compound.attrs) {
    const value = node.getAttribute(attr.name);
    if (value === null) return false;
    if (!attr.op) continue;
    const expected = attr.value === undefined ? '' : attr.value;
    if (attr.op === '=' && value !== expected) return false;
    if (attr.op === '~=' && value.split(/\s+/).indexOf(expected) === -1) return false;
    if (attr.op === '*=' && value.indexOf(expected) === -1) return false;
    if (attr.op === '^=' && value.indexOf(expected) !== 0) return false;
    if (attr.op === '$=' && value.slice(-expected.length) !== expected) return false;
  }
  return true;
}

function matchesComplex(node, compounds, index) {
  const i = typeof index === 'number' ? index : compounds.length - 1;
  if (!matchesCompound(node, compounds[i])) return false;
  if (i === 0) return true;
  let parent = node.parentElement;
  while (parent) {
    if (matchesComplex(parent, compounds, i - 1)) return true;
    parent = parent.parentElement;
  }
  return false;
}

function matchesSelector(node, selector) {
  for (const group of parseSelector(selector)) {
    if (matchesComplex(node, group)) return true;
  }
  return false;
}

function collectDescendants(root, out) {
  for (const child of root.children) {
    if (child.nodeType === 1) {
      out.push(child);
      collectDescendants(child, out);
    }
  }
  return out;
}

function querySelectorAll(root, selector) {
  const all = collectDescendants(root, []);
  const groups = parseSelector(selector);
  const out = [];
  for (const node of all) {
    for (const group of groups) {
      if (matchesComplex(node, group)) { out.push(node); break; }
    }
  }
  return out;
}

/* ---- fake document ---- */

function createDocument(options) {
  const opts = options || {};
  const doc = new FakeNode('#document');
  doc.nodeType = 9;
  doc.tagName = '#DOCUMENT';
  doc.head = new FakeNode('head', doc);
  doc.body = new FakeNode('body', doc);
  doc.documentElement = new FakeNode('html', doc);
  doc.appendChild(doc.documentElement);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  const title = new FakeTextNode(opts.title || 'muse.ai');
  const titleEl = new FakeNode('title', doc);
  titleEl.appendChild(title);
  doc.head.appendChild(titleEl);
  if (opts.faviconHref) {
    const link = new FakeNode('link', doc);
    link.setAttribute('rel', 'icon');
    link.setAttribute('href', opts.faviconHref);
    doc.head.appendChild(link);
  }
  doc.createTextNode = (text) => new FakeTextNode(text);
  doc.createElement = (tag) => new FakeNode(tag, doc);
  doc.location = { pathname: opts.pathname || '/' };
  doc.hidden = !!opts.hidden;
  doc.hasFocus = () => (opts.hasFocus === undefined ? !opts.hidden : !!opts.hasFocus);
  doc.listeners = {};
  doc.addListenerHooks = true;
  const originalAdd = doc.addEventListener.bind(doc);
  doc.addEventListener = (type, handler, capture) => originalAdd(type, handler, capture);
  doc.queryText = (selector) => (doc.querySelector(selector) ? doc.querySelector(selector).textContent : null);
  return doc;
}

const VOID_TAGS = new Set(['meta', 'link', 'input', 'br', 'img', 'hr']);

function parseHtml(html) {
  const doc = createDocument({});
  doc.head = new FakeNode('head', doc);
  doc.body = new FakeNode('body', doc);
  doc.documentElement = new FakeNode('html', doc);
  doc.appendChild(doc.documentElement);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  const stack = [doc.documentElement];
  let index = 0;
  const source = String(html);
  while (index < source.length) {
    const lt = source.indexOf('<', index);
    if (lt === -1) break;
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt);
      index = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith('<!', lt)) {
      const end = source.indexOf('>', lt);
      index = end === -1 ? source.length : end + 1;
      continue;
    }
    const text = source.slice(index, lt);
    if (text.trim()) {
      const parent = stack[stack.length - 1];
      parent.appendChild(new FakeTextNode(text.trim()));
    }
    const gt = source.indexOf('>', lt);
    if (gt === -1) break;
    const tag = source.slice(lt + 1, gt);
    index = gt + 1;
    if (tag.startsWith('/')) {
      const name = tag.slice(1).trim().toUpperCase();
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tagName === name) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const selfClosing = tag.endsWith('/');
    const body = selfClosing ? tag.slice(0, -1) : tag;
    const nameMatch = body.match(/^([A-Za-z][\w-]*)/);
    if (!nameMatch) continue;
    const node = new FakeNode(nameMatch[1], doc);
    const attrRe = /([\w:-]+)(?:\s*=\s*"([^"]*)")?/g;
    let match;
    const rest = body.slice(nameMatch[0].length);
    while ((match = attrRe.exec(rest)) !== null) {
      node.setAttribute(match[1], match[2] === undefined ? '' : match[2]);
    }
    const parent = stack[stack.length - 1];
    parent.appendChild(node);
    if (!selfClosing && !VOID_TAGS.has(nameMatch[1].toLowerCase())) stack.push(node);
    if (nameMatch[1].toLowerCase() === 'title') {
      const textEnd = source.indexOf('</title>', index);
      if (textEnd !== -1) {
        const textNode = new FakeTextNode(source.slice(index, textEnd).trim());
        node.appendChild(textNode);
        index = textEnd + '</title>'.length;
        stack.pop();
      }
    }
  }
  for (const child of doc.documentElement.children.slice()) {
    if (child === doc.head || child === doc.body) continue;
    const tag = child.tagName;
    if (tag === 'META' || tag === 'TITLE' || tag === 'LINK' || tag === 'STYLE') doc.head.appendChild(child);
    else {
      doc.documentElement.removeChild(child);
      doc.body.appendChild(child);
    }
  }
  return doc;
}

function h(tag, attrs, children) {
  const node = new FakeNode(tag);
  if (attrs) {
    for (const key of Object.keys(attrs)) node.setAttribute(key, attrs[key]);
  }
  for (const child of children || []) {
    if (typeof child === 'string') node.appendChild(new FakeTextNode(child));
    else node.appendChild(child);
  }
  return node;
}

/* ------------------------------------------------------------------ */
/* fake chrome                                                         */
/* ------------------------------------------------------------------ */

function clone(value) {
  return JSON.parse(JSON.stringify(value === undefined ? null : value));
}

function createStorageArea(initial) {
  let data = Object.assign({}, initial || {});
  return {
    _data: () => data,
    async get(keys) {
      if (keys === undefined || keys === null) return clone(data);
      if (typeof keys === 'string') {
        return data[keys] === undefined ? {} : { [keys]: clone(data[keys]) };
      }
      if (Array.isArray(keys)) {
        const out = {};
        for (const key of keys) if (data[key] !== undefined) out[key] = clone(data[key]);
        return out;
      }
      const out = {};
      for (const key of Object.keys(keys)) {
        out[key] = data[key] === undefined ? clone(keys[key]) : clone(data[key]);
      }
      return out;
    },
    async set(values) {
      for (const key of Object.keys(values)) data[key] = clone(values[key]);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) delete data[key];
    },
    async clear() { data = {}; }
  };
}

function createFakeChrome(options) {
  const opts = options || {};
  const listeners = {
    message: [],
    alarm: [],
    notificationClicked: [],
    notificationClosed: [],
    tabRemoved: [],
    command: [],
    installed: [],
    startup: [],
    updated: []
  };
  const created = { notifications: {}, badges: [], titles: [], offscreenDocs: [], injected: [] };
  const tabs = opts.tabs ? opts.tabs.map((tab) => Object.assign({ active: false, windowId: 1, lastAccessed: 0 }, tab)) : [];
  const windows = opts.windows || [{ id: 1, focused: true, state: 'normal' }];
  const storageListeners = [];
  const emitStorageChange = (changes, areaName) => {
    for (const fn of storageListeners.slice()) fn(changes, areaName);
  };
  const wrapStorage = (area, areaName) => {
    const originalSet = area.set;
    const originalRemove = area.remove;
    area.set = async (values) => {
      await originalSet(values);
      const changes = {};
      for (const key of Object.keys(values)) changes[key] = { newValue: clone(values[key]) };
      emitStorageChange(changes, areaName);
    };
    area.remove = async (keys) => {
      await originalRemove(keys);
      const list = Array.isArray(keys) ? keys : [keys];
      const changes = {};
      for (const key of list) changes[key] = { oldValue: undefined };
      emitStorageChange(changes, areaName);
    };
    return area;
  };
  const storage = {
    local: wrapStorage(createStorageArea(opts.local), 'local'),
    session: wrapStorage(createStorageArea(opts.session), 'session')
  };
  storage.onChanged = {
    addListener: (fn) => storageListeners.push(fn),
    removeListener: (fn) => {
      const idx = storageListeners.indexOf(fn);
      if (idx >= 0) storageListeners.splice(idx, 1);
    }
  };
  storage._emit = emitStorageChange;
  const scriptQueue = (opts.scriptResults || []).slice();

  const chrome = {
    runtime: {
      id: 'test-extension',
      lastError: null,
      getManifest: () => JSON.parse(JSON.stringify(MANIFEST)),
      getURL: (p) => 'chrome-extension://test/' + String(p).replace(/^\//, ''),
      getContexts: async (filter) => {
        void filter;
        return created.offscreenDocs.length > 0 ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : [];
      },
      sendMessage: (message, callback) => {
        const handler = opts.onRuntimeMessage;
        const respond = (response) => {
          if (typeof callback === 'function') callback(response);
        };
        if (handler) {
          Promise.resolve(handler(message)).then(respond, () => respond(undefined));
        } else {
          respond(undefined);
        }
        return undefined;
      },
      onMessage: {
        addListener: (fn) => listeners.message.push(fn),
        removeListener: (fn) => {
          const idx = listeners.message.indexOf(fn);
          if (idx >= 0) listeners.message.splice(idx, 1);
        }
      },
      onInstalled: { addListener: (fn) => listeners.installed.push(fn) },
      onStartup: { addListener: (fn) => listeners.startup.push(fn) },
      onConnect: { addListener: () => {} }
    },
    storage,
    tabs: {
      async query(query) {
        if (!query || !query.url) return tabs.map(clone);
        return tabs.filter((tab) => matchUrl(tab.url, query.url)).map(clone);
      },
      async get(tabId) {
        const tab = tabs.find((item) => item.id === tabId);
        if (!tab) throw new Error('tab-not-found');
        return clone(tab);
      },
      sendMessage(tabId, message, callback) {
        const handler = opts.onTabMessage;
        const respond = (response) => {
          if (typeof callback === 'function') callback(response);
        };
        if (!handler) { respond(undefined); return; }
        Promise.resolve(handler(tabId, message)).then(respond, () => respond(undefined));
      },
      async update(tabId, patch) {
        const tab = tabs.find((item) => item.id === tabId);
        if (!tab) throw new Error('tab-not-found');
        Object.assign(tab, patch);
        return clone(tab);
      },
      onRemoved: { addListener: (fn) => listeners.tabRemoved.push(fn) },
      onUpdated: { addListener: (fn) => listeners.updated.push(fn) }
    },
    windows: {
      async get(windowId) {
        const win = windows.find((item) => item.id === windowId);
        if (!win) throw new Error('window-not-found');
        return clone(win);
      },
      async update(windowId, patch) {
        const win = windows.find((item) => item.id === windowId);
        if (win) Object.assign(win, patch);
        created.lastWindowUpdate = { windowId, patch };
        return clone(win || {});
      }
    },
    alarms: {
      create(name, info) { created[name] = info; },
      async clear(name) { delete created[name]; return true; },
      get(name, callback) { callback(created[name] || null); },
      onAlarm: { addListener: (fn) => listeners.alarm.push(fn) }
    },
    notifications: {
      create(id, notificationOptions, callback) {
        if (opts.notificationError) {
          chrome.runtime.lastError = { message: opts.notificationError };
          if (callback) callback(undefined);
          chrome.runtime.lastError = null;
          return;
        }
        created.notifications[id] = notificationOptions;
        if (callback) callback(id);
      },
      clear(id, callback) {
        delete created.notifications[id];
        if (callback) callback(true);
      },
      onClicked: { addListener: (fn) => listeners.notificationClicked.push(fn) },
      onClosed: { addListener: (fn) => listeners.notificationClosed.push(fn) }
    },
    scripting: {
      async executeScript(injection) {
        created.injected.push(injection);
        if (Array.isArray(injection.files)) return [{ result: null }];
        if (scriptQueue.length === 0) return [{ result: { ok: false, code: 'no-result' } }];
        const next = scriptQueue.shift();
        const value = typeof next === 'function' ? next(injection) : next;
        return [{ result: value }];
      }
    },
    action: {
      async setBadgeText(details) { created.badges.push(details.text); },
      async setBadgeBackgroundColor(details) { created.badgeColors = created.badgeColors || []; created.badgeColors.push(details.color); },
      async setTitle(details) { created.titles.push(details.title); }
    },
    offscreen: {
      async createDocument(doc) {
        if (opts.offscreenFails) throw new Error('offscreen-failed');
        created.offscreenDocs.push(doc);
      }
    },
    commands: {
      onCommand: { addListener: (fn) => listeners.command.push(fn) }
    },
    permissions: {
      contains: async () => true,
      request: async () => true
    },
    i18n: {
      getUILanguage: () => opts.uiLanguage || 'ja'
    }
  };

  return {
    chrome,
    listeners,
    created,
    tabs,
    windows,
    storage,
    scriptQueue,
    emit(type, ...args) {
      for (const fn of listeners[type] || []) fn(...args);
    }
  };
}

function matchUrl(url, pattern) {
  if (!url) return false;
  if (pattern === '<all_urls>') return true;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + escaped + '$').test(url);
}

/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */

const SHARED_FILES = [
  'src/shared/namespace.js',
  'src/shared/constants.js',
  'src/shared/config.js',
  'src/shared/selectors.js',
  'src/shared/settings.js',
  'src/shared/i18n.js',
  'src/shared/masking.js',
  'src/shared/state-machine.js',
  'src/shared/list-continuation.js',
  'src/shared/dom-utils.js'
];

const BG_FILES = [
  'src/shared/namespace.js',
  'src/shared/constants.js',
  'src/shared/config.js',
  'src/shared/selectors.js',
  'src/shared/settings.js',
  'src/shared/i18n.js',
  'src/shared/masking.js',
  'src/shared/state-machine.js',
  'src/main-world/provider-rpc.js',
  'src/background/notifier.js',
  'src/background/badge.js',
  'src/background/audio.js',
  'src/background/core.js'
];

function createSandbox(options) {
  const opts = options || {};
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms, ...args) => {
      const handle = setInterval(fn, ms, ...args);
      if (handle && typeof handle.unref === 'function') handle.unref();
      return handle;
    },
    clearInterval,
    Promise,
    Date,
    Math,
    JSON,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TypeError,
    Intl,
    URL,
    Blob: opts.Blob || class Blob {
      constructor(parts, init) { this.parts = parts; this.size = 0; this.type = (init && init.type) || ''; }
    },
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
    navigator: { language: opts.lang || 'ja' },
    document: opts.document,
    window: opts.window,
    chrome: opts.chrome
  };
  if (opts.AudioContext) sandbox.AudioContext = opts.AudioContext;
  if (opts.window) {
    opts.window.MutationObserver = opts.MutationObserver || class MutationObserver {
      constructor(callback) { this.callback = callback; }
      observe() {}
      disconnect() {}
      trigger() { this.callback([]); }
    };
    opts.window.AudioContext = opts.AudioContext;
  }
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  const files = opts.files || SHARED_FILES;
  for (const file of files) {
    const full = path.isAbsolute(file) ? file : path.join(ROOT, file);
    const code = fs.readFileSync(full, 'utf8');
    vm.runInContext(code, sandbox, { filename: full });
  }
  return sandbox;
}

function deepCloneConfig(overrides) {
  const base = JSON.parse(JSON.stringify(EXPECTED_CONFIG()));
  return mergeDeep(base, overrides || {});
}

function mergeDeep(target, source) {
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      target[key] = mergeDeep(target[key] && typeof target[key] === 'object' ? target[key] : {}, value);
    } else {
      target[key] = value;
    }
  }
  return target;
}

function EXPECTED_CONFIG() {
  const sandbox = createSandbox({});
  return JSON.parse(JSON.stringify(sandbox.Muse.config));
}

module.exports = {
  ROOT,
  FakeNode,
  FakeTextNode,
  createDocument,
  parseHtml,
  h,
  matchesSelector,
  querySelectorAll,
  createFakeChrome,
  createSandbox,
  deepCloneConfig,
  SHARED_FILES,
  BG_FILES
};
