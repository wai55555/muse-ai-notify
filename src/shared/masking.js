// Diagnostics masking: lengths and placeholders; dates, numbers, and codes kept.

(function defineMasking(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;

  const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const LONG_DIGITS_RE = /^\d{6,}$/;
  const SEMVER_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
  const CODE_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/;
  const KNOWN_CODES = new Set([
    'ok', 'idle', 'running', 'waiting', 'done-unread', 'pending', 'completed', 'failed',
    'errored', 'cancelled', 'canceled', 'unknown', 'rpc', 'bridge', 'dom', 'none',
    'reply', 'approval', 'background', 'failure', 'quota', 'refusal',
    'selector-missing', 'dead-shell', 'tab-gone', 'provider-unavailable',
    'delivery-unconfirmed', 'type-mismatch', 'cancelled-system', 'stalled',
    'discarded', 'textarea', 'contenteditable', 'input', 'viewport'
  ]);

  function maskString(value, options) {
    const opts = options || {};
    if (typeof value !== 'string') return value;
    const allowed = opts.allowedStrings || [];
    if (allowed.indexOf(value) !== -1) return value;
    if (ISO_DATE_RE.test(value)) return value;
    if (SEMVER_RE.test(value)) return value;
    if (opts.keepCodes && (KNOWN_CODES.has(value) || CODE_RE.test(value))) return value;
    if (UUID_RE.test(value)) return '<uuid>';
    if (LONG_DIGITS_RE.test(value)) return '<number>';
    return '<str:' + value.length + '>';
  }

  function maskValue(value, options, depth) {
    const opts = options || {};
    const level = typeof depth === 'number' ? depth : 0;
    if (level > 5) return '<depth>';
    if (value === null || value === undefined) return value;
    const type = typeof value;
    if (type === 'number' || type === 'boolean') {
      if (type === 'number' && Math.abs(value) > 1e15) return '<number>';
      return value;
    }
    if (type === 'string') return maskString(value, opts);
    if (Array.isArray(value)) {
      const limit = Math.min(value.length, opts.maxArray || 20);
      const out = [];
      for (let i = 0; i < limit; i += 1) out.push(maskValue(value[i], opts, level + 1));
      if (value.length > limit) out.push('<more:' + (value.length - limit) + '>');
      return out;
    }
    if (type === 'object') {
      const out = {};
      const keys = Object.keys(value);
      const limit = Math.min(keys.length, opts.maxKeys || 60);
      for (let i = 0; i < limit; i += 1) {
        out[keys[i]] = maskValue(value[keys[i]], opts, level + 1);
      }
      if (keys.length > limit) out['<more>'] = keys.length - limit;
      return out;
    }
    return '<' + type + '>';
  }

  function maskError(error) {
    if (!error) return null;
    return {
      name: typeof error.name === 'string' ? maskString(error.name, { keepCodes: true }) : 'Error',
      messageLength: typeof error.message === 'string' ? error.message.length : 0
    };
  }

  Muse.masking = { maskString, maskValue, maskError, ISO_DATE_RE, UUID_RE, CODE_RE, KNOWN_CODES, SEMVER_RE };
})(typeof globalThis !== 'undefined' ? globalThis : this);
