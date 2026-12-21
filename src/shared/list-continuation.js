// List continuation planning: pure text/caret -> edit decision. No DOM access.

(function defineListContinuation(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;

  const BULLET_RE = /^( *)([-*+])([ \t　]+)(.*)$/;
  const TASK_BULLET_RE = /^( *)([-*+])([ \t　]+)\[( |x|X)\](?:[\u200b\u200c\u200d\u2060\ufeff]+[ \t　]*(.*)|[ \t　]+(.*))?$/;
  const NUMBER_RE = /^( *)(\d{1,9})([.)])([ \t　]+)(.*)$/;
  const TASK_NUMBER_RE = /^( *)(\d{1,9})([.)])([ \t　]+)\[( |x|X)\](?:[\u200b\u200c\u200d\u2060\ufeff]+[ \t　]*(.*)|[ \t　]+(.*))?$/;
  const ZERO_WIDTH_RE = /[\u200b\u200c\u200d\u2060\ufeff]/g;
  const MARKER_ONLY_RE = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t　]+)?(?:\[(?: |x|X)\](?:[ \t　]+)?)?$/;
  const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
  const HORIZONTAL_RE = /^([-*_])\1{2,}$/;

  function isInsideFence(lines, currentIndex) {
    let open = null;
    for (let i = 0; i < currentIndex; i += 1) {
      const match = FENCE_RE.exec(lines[i] || '');
      if (!match) continue;
      const marker = match[1];
      if (!open) {
        open = { ch: marker.charAt(0), len: marker.length };
      } else if (marker.charAt(0) === open.ch && marker.length >= open.len) {
        open = null;
      }
    }
    return open !== null;
  }

  function nextNumber(digits) {
    const width = digits.length;
    return String(parseInt(digits, 10) + 1).padStart(width, '0');
  }

  function parseListLine(line) {
    if (typeof line !== 'string') return null;
    const stripped = line.replace(/[ \t　]/g, '');
    if (HORIZONTAL_RE.test(stripped)) return null;
    let match = null;
    let kind = null;
    let body = '';
    let task = false;
    const taskBullet = TASK_BULLET_RE.exec(line);
    const taskNumber = taskBullet ? null : TASK_NUMBER_RE.exec(line);
    if (taskBullet) {
      match = taskBullet; kind = 'bullet'; task = true;
      body = match[5] !== undefined ? match[5] : (match[6] || '');
    } else if (taskNumber) {
      match = taskNumber; kind = 'number'; task = true;
      body = match[6] !== undefined ? match[6] : (match[7] || '');
    } else if ((match = NUMBER_RE.exec(line))) {
      kind = 'number'; body = match[5];
    } else if ((match = BULLET_RE.exec(line))) {
      kind = 'bullet'; body = match[4];
    } else {
      return null;
    }
    return {
      match,
      kind,
      task,
      indent: match[1],
      body,
      bodyStart: line.length - body.length
    };
  }

  function isMeaningfulBody(body) {
    const cleaned = String(body || '').replace(ZERO_WIDTH_RE, '').trim();
    if (!cleaned) return false;
    if (MARKER_ONLY_RE.test(cleaned)) return false;
    return true;
  }

  function isSameListWithBody(previousLine, current) {
    if (!current) return false;
    const previous = parseListLine(previousLine);
    if (!previous) return false;
    if (!isMeaningfulBody(previous.body)) return false;
    if (previous.kind !== current.kind) return false;
    if (previous.task !== current.task) return false;
    if (previous.indent !== current.indent) return false;
    if (current.kind === 'bullet' && previous.match[2] !== current.match[2]) return false;
    if (current.kind === 'number' && previous.match[3] !== current.match[3]) return false;
    return true;
  }

  function planListContinuation(text, caret) {
    try {
      if (typeof text !== 'string') return null;
      if (typeof caret !== 'number' || !Number.isInteger(caret) || caret < 0 || caret > text.length) return null;
      const lines = text.split('\n');
      let lineIndex = 0;
      let lineStart = 0;
      let remaining = caret;
      while (lineIndex < lines.length - 1 && remaining > lines[lineIndex].length) {
        remaining -= lines[lineIndex].length + 1;
        lineStart += lines[lineIndex].length + 1;
        lineIndex += 1;
      }
      const line = lines[lineIndex];
      const caretCol = caret - lineStart;
      if (isInsideFence(lines, lineIndex)) return null;

      const parsed = parseListLine(line);
      if (!parsed) return null;
      const { match, kind, task, body, bodyStart } = parsed;
      if (caretCol < bodyStart) return null;

      if (!isMeaningfulBody(body)) {
        if (caretCol !== line.length) return null;
        const previousLine = lineIndex > 0 ? lines[lineIndex - 1] : '';
        if (isSameListWithBody(previousLine, parsed)) {
          return { type: 'exit', deleteBefore: caretCol };
        }
        return { type: 'continue', insert: '\n' };
      }

      const indent = match[1];
      let nextMarker;
      if (kind === 'bullet') {
        nextMarker = task ? match[2] + ' [ ]' : match[2];
      } else {
        const digits = nextNumber(match[2]);
        nextMarker = task ? digits + match[3] + ' [ ]' : digits + match[3];
      }
      return { type: 'continue', insert: '\n' + indent + nextMarker + ' ' };
    } catch (err) {
      return null;
    }
  }

  Muse.listContinuation = { planListContinuation };
})(typeof globalThis !== 'undefined' ? globalThis : this);
