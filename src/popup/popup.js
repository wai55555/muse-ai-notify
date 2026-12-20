// Popup UI: per-kind settings, mute, tests, onboarding, diagnostics, and
// automatic approval. The enable-time risk confirmation and last-event
// presentation are adapted from Tompes/muse-auto-approve (MIT, Copyright (c)
// 2026 Tompes, commit 3b43ba8). See THIRD_PARTY_NOTICES.md.
// The UI language follows the browser UI language: Japanese for `ja*`, English otherwise.

(function startPopup(globalScope) {
  'use strict';
  const Muse = globalScope.Muse;
  const { MSG, KIND, CONFIG_KINDS } = Muse.constants;

  const lang = Muse.i18n.detectLanguage(globalScope);
  const tr = (key, params) => Muse.i18n.t('ui.' + key, params, lang);
  const KIND_LABEL_KEYS = {
    [KIND.REPLY]: 'kind.reply',
    [KIND.APPROVAL]: 'kind.approval',
    [KIND.BACKGROUND]: 'kind.background',
    [KIND.FAILURE]: 'kind.failure'
  };
  const PRESET_KEYS = {
    'preset:soft-chime': 'presetSoftChime',
    'preset:bright-bell': 'presetBrightBell',
    'preset:low-pulse': 'presetLowPulse',
    'preset:alert': 'presetAlert'
  };

  let state = null;
  let activeKind = KIND.REPLY;
  let saveTimer = null;

  function $(id) { return document.getElementById(id); }

  function kindLabel(kind) {
    const key = KIND_LABEL_KEYS[kind];
    return key ? tr(key) : String(kind || '');
  }

  function presetLabel(soundId) {
    const key = PRESET_KEYS[soundId];
    return key ? tr(key) : tr('presetUnknown', { id: String(soundId || '') });
  }

  function reasonLabel(code) {
    return Muse.i18n.t('reason.' + code, null, lang);
  }

  function formatTime(at) {
    try {
      return new Date(at).toLocaleTimeString(lang === 'ja' ? 'ja-JP' : 'en-US');
    } catch (err) {
      return '';
    }
  }

  function autoTypeLabel(type) {
    const key = 'autoApprove.type_' + String(type || 'unknown');
    return tr(key) === key ? tr('autoApprove.type_unknown') : tr(key);
  }

  function autoCodeLabel(code) {
    if (!code) return '';
    const key = 'autoApprove.code_' + String(code);
    return tr(key) === key ? String(code) : tr(key);
  }

  function autoDecisionLabel(decision) {
    if (!decision) return '';
    const key = 'autoApprove.decision_' + String(decision);
    return tr(key) === key ? String(decision) : tr(key);
  }

  function autoScopeLabel(scope) {
    return tr(scope === 'all' ? 'autoApprove.scopeAll' : 'autoApprove.scopeNetwork');
  }

  function describeAutoEvent(event) {
    if (!event) return tr('autoApprove.lastNone');
    const time = event.at ? formatTime(event.at) : '';
    if (event.status === 'approved') {
      return tr('autoApprove.lastApproved', {
        time,
        type: autoTypeLabel(event.type),
        decision: autoDecisionLabel(event.decision)
      });
    }
    if (event.status === 'connected') return tr('autoApprove.lastConnected', { time });
    if (event.status === 'waiting') {
      return tr('autoApprove.lastWaiting', { time, code: autoCodeLabel(event.code) });
    }
    return tr('autoApprove.lastFailed', { time, code: autoCodeLabel(event.code) });
  }

  function send(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) {
            resolve({ ok: false, error: 'runtime' });
            return;
          }
          resolve(response || { ok: false });
        });
      } catch (err) {
        resolve({ ok: false, error: 'send-failed' });
      }
    });
  }

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        if (key === 'text') node.textContent = attrs[key];
        else if (key === 'className') node.className = attrs[key];
        else if (key === 'on') node.addEventListener(attrs[key].type, attrs[key].handler);
        else node.setAttribute(key, attrs[key]);
      }
    }
    if (children) for (const child of children) node.appendChild(child);
    return node;
  }

  function applyStaticTranslations() {
    document.documentElement.lang = lang;
    document.title = tr('appTitle');
    const nodes = document.querySelectorAll('[data-i18n]');
    for (const node of nodes) {
      node.textContent = tr(node.getAttribute('data-i18n').replace(/^ui\./, ''));
    }
  }

  async function refresh() {
    const response = await send({ type: MSG.POPUP_GET_STATE });
    const usable = response && (response.ok === true || (response.settings && response.tabs));
    if (!usable) {
      const reason = response && response.error ? ' (' + response.error + ')' : '';
      $('status-line').textContent = (lang === 'ja'
        ? '状態を取得できませんでした。拡張を再読み込みしてください（chrome://extensions → 更新）。'
        : 'Could not read the extension state. Reload the extension (chrome://extensions → Reload).') + reason;
      return;
    }
    state = response;
    render();
  }

  function render() {
    if (!state) return;
    renderHeader();
    renderOnboarding();
    renderAutoApprove();
    renderPromptHistory();
    renderListContinuation();
    renderTabs();
    renderPanel();
    renderCustomSounds();
    renderHealth();
    renderDiagnostics();
  }

  function renderHeader() {
    const mute = state.mute || { active: false, all: false, remainingMs: 0 };
    $('enabled-all').checked = !!(state.settings.global && state.settings.global.enabled);
    $('mute-all').checked = !!mute.all;
    const minutes = Math.ceil((mute.remainingMs || 0) / 60000);
    $('mute-remaining').textContent = mute.active
      ? (mute.all ? tr('muteAllActive') : tr('muteTempActive', { minutes }))
      : tr('muteNone');
    const tabs = state.tabs || [];
    const issues = (state.healthSummary || []).filter((entry) => entry.code !== 'ok');
    const counts = (state.sessions || []).reduce((acc, session) => {
      acc[session.state] = (acc[session.state] || 0) + 1;
      return acc;
    }, {});
    const parts = [];
    parts.push(tr('statusTabs', { n: tabs.length }));
    parts.push(tr('statusCounts', {
      running: counts.running || 0,
      waiting: counts.waiting || 0,
      unread: counts['done-unread'] || 0
    }));
    if (issues.length > 0) parts.push(tr('statusIssues', { n: issues.length }));
    $('status-line').textContent = parts.join(lang === 'ja' ? '　' : ' · ');
    $('version').textContent = 'v' + (chrome.runtime.getManifest ? chrome.runtime.getManifest().version : '');
  }

  function renderOnboarding() {
    const panel = $('onboarding');
    if (state.onboarded) {
      panel.classList.add('hidden');
      return;
    }
    panel.classList.remove('hidden');
    const select = $('onboarding-sound');
    if (select.options.length === 0) {
      for (const preset of state.presets || []) {
        select.appendChild(el('option', { value: preset, text: presetLabel(preset) }));
      }
      const wanted = state.settings.types.reply.soundId;
      const hasWanted = Array.from(select.options).some((option) => option.value === wanted);
      select.value = hasWanted ? wanted : (state.presets || [])[0] || '';
    }
  }

  function renderAutoApprove() {
    const auto = (state.settings.global && state.settings.global.autoApprove)
      || { enabled: false, scope: 'network' };
    $('auto-approve-enabled').checked = auto.enabled === true;
    $('auto-approve-scope').value = auto.scope === 'all' ? 'all' : 'network';
    $('auto-approve-warning').classList.toggle('hidden', auto.scope !== 'all');
    const autoState = state.autoApproveState || {};
    $('auto-approve-total').textContent = String(autoState.approvedTotal || 0);
    $('auto-approve-last').textContent = describeAutoEvent(autoState.lastEvent || null);
    const banner = $('auto-approve-banner');
    if (auto.enabled === true) {
      banner.textContent = tr('autoApprove.banner', { scope: autoScopeLabel(auto.scope) });
      banner.classList.remove('hidden');
    } else {
      banner.textContent = '';
      banner.classList.add('hidden');
    }
    $('auto-approve-confirm').classList.add('hidden');
  }

  function renderPromptHistory() {
    const promptHistory = (state.settings.global && state.settings.global.promptHistory)
      || { enabled: false };
    $('prompt-history-enabled').checked = promptHistory.enabled === true;
  }

  function renderListContinuation() {
    const listContinuation = (state.settings.global && state.settings.global.listContinuation)
      || { enabled: true };
    $('list-continuation-enabled').checked = listContinuation.enabled === true;
  }

  function renderTabs() {
    const nav = $('type-tabs');
    nav.textContent = '';
    for (const kind of CONFIG_KINDS) {
      const button = el('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': kind === activeKind ? 'true' : 'false',
        text: kindLabel(kind),
        on: { type: 'click', handler: () => { activeKind = kind; renderTabs(); renderPanel(); } }
      });
      nav.appendChild(button);
    }
  }

  function soundOptions() {
    const options = [];
    for (const preset of state.presets || []) {
      options.push({ value: preset, label: presetLabel(preset) });
    }
    const custom = state.customSounds || {};
    for (const id of Object.keys(custom)) {
      options.push({ value: 'custom:' + id, label: tr('customOption', { name: custom[id].name }) });
    }
    return options;
  }

  function renderPanel() {
    const panel = $('type-panel');
    panel.textContent = '';
    const kind = activeKind;
    const typeCfg = state.settings.types[kind];
    const isFailure = kind === KIND.FAILURE;

    panel.appendChild(el('h2', { text: tr('panelTitle', { kind: kindLabel(kind) }) }));
    if (isFailure) {
      panel.appendChild(el('p', { className: 'small muted', text: tr('failureNote') }));
    }

    panel.appendChild(toggleRow(tr('fieldSound'), typeCfg.soundEnabled,
      (checked) => updateType(kind, { soundEnabled: checked })));

    const select = el('select', {});
    for (const option of soundOptions(kind)) {
      select.appendChild(el('option', { value: option.value, text: option.label }));
    }
    select.value = typeCfg.soundId;
    select.addEventListener('change', () => updateType(kind, { soundId: select.value }));
    panel.appendChild(fieldRow(tr('fieldSource'), select));

    const volume = el('input', {
      type: 'range', min: '0', max: '1', step: '0.05', value: String(typeCfg.volume)
    });
    const volumeLabel = el('span', { text: Math.round(typeCfg.volume * 100) + '%' });
    volume.addEventListener('input', () => {
      volumeLabel.textContent = Math.round(Number(volume.value) * 100) + '%';
    });
    volume.addEventListener('change', () => updateType(kind, { volume: Number(volume.value) }));
    panel.appendChild(fieldRow(tr('fieldVolume'), el('span', {}, [volume, volumeLabel])));

    panel.appendChild(toggleRow(tr('fieldForegroundSound'), typeCfg.foregroundSound,
      (checked) => updateType(kind, { foregroundSound: checked })));
    panel.appendChild(toggleRow(tr('fieldForegroundBalloon'), typeCfg.foregroundBalloon,
      (checked) => updateType(kind, { foregroundBalloon: checked })));

    if (!isFailure) {
      panel.appendChild(toggleRow(tr('fieldVisual'), typeCfg.visual,
        (checked) => updateType(kind, { visual: checked })));
    }

    if (kind === KIND.REPLY || kind === KIND.BACKGROUND) {
      const num = el('input', {
        type: 'number', min: '0', step: '1', value: String(Math.round((typeCfg.minDurationMs || 0) / 1000))
      });
      num.addEventListener('change', () => {
        const seconds = Math.max(0, Number(num.value) || 0);
        updateType(kind, { minDurationMs: Math.round(seconds * 1000) });
      });
      panel.appendChild(fieldRow(tr('fieldThreshold'), num));
      panel.appendChild(el('p', { className: 'small muted', text: tr('thresholdHelp') }));
    }

    const priority = el('select', {});
    for (const value of [2, 1, 0, -1, -2]) {
      priority.appendChild(el('option', { value: String(value), text: 'priority ' + value }));
    }
    priority.value = String(typeCfg.priority);
    priority.addEventListener('change', () => updateType(kind, { priority: Number(priority.value) }));
    panel.appendChild(fieldRow(tr('fieldPriority'), priority));

    const testButton = el('button', {
      type: 'button',
      className: 'primary',
      text: tr('testButton'),
      on: {
        type: 'click',
        handler: async () => {
          const result = await send({ type: MSG.POPUP_TEST, kind });
          showTestResult(result);
        }
      }
    });
    panel.appendChild(el('div', { className: 'onboarding-controls' }, [testButton]));
    panel.appendChild(el('p', { id: 'test-note', className: 'small muted', text: tr('testHelp') }));
  }

  function fieldRow(labelText, control) {
    return el('div', { className: 'field' }, [el('label', { text: labelText }), control]);
  }

  function toggleRow(labelText, checked, onChange) {
    const input = el('input', { type: 'checkbox' });
    input.checked = !!checked;
    input.addEventListener('change', () => onChange(input.checked));
    return el('div', { className: 'field' }, [el('label', { text: labelText }), input]);
  }

  function showTestResult(result) {
    const note = $('test-note');
    if (!note) return;
    if (!result || !result.ok) {
      note.textContent = tr('testNotOk');
      note.className = 'note';
      return;
    }
    const messages = [];
    if (result.muted) messages.push(tr('testMuted'));
    if (result.soundOk === false) messages.push(tr('testSoundFailed'));
    if (!result.balloonCreated) messages.push(tr('testBalloonFailed'));
    if (!result.balloonCreated || result.soundOk === false) messages.push(tr('testOsHint'));
    note.textContent = messages.length > 0 ? messages.join(' ') : tr('testFired');
    note.className = messages.length > 0 ? 'note' : 'small muted';
  }

  function updateType(kind, patch) {
    if (!state) return;
    const next = Muse.settings.normalize(state.settings);
    next.types[kind] = Object.assign({}, next.types[kind], patch);
    state.settings = next;
    scheduleSave();
    renderPanel();
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      saveTimer = null;
      const response = await send({ type: MSG.POPUP_SET_SETTINGS, settings: state.settings });
      if (response && response.ok) {
        state.settings = response.settings;
      }
    }, 120);
  }

  function renderCustomSounds() {
    const list = $('custom-list');
    list.textContent = '';
    const custom = state.customSounds || {};
    const ids = Object.keys(custom);
    if (ids.length === 0) {
      list.appendChild(el('li', { className: 'muted', text: tr('customEmpty') }));
      return;
    }
    for (const id of ids) {
      const meta = custom[id];
      const assigned = CONFIG_KINDS
        .filter((kind) => state.settings.types[kind].soundId === 'custom:' + id)
        .map((kind) => kindLabel(kind));
      const sizeKb = Math.round((meta.size || 0) / 1024);
      const info = el('span', {
        text: `${meta.name} (${sizeKb}KB)${assigned.length ? ' → ' + assigned.join(', ') : ''}`
      });
      const removeButton = el('button', {
        type: 'button',
        className: 'ghost',
        text: tr('customDelete'),
        on: {
          type: 'click',
          handler: async () => {
            try {
              await Muse.audioStore.remove(id);
            } catch (err) { /* IndexedDB may be unavailable */ }
            const nextMeta = Object.assign({}, custom);
            delete nextMeta[id];
            await chrome.storage.local.set({ customSounds: nextMeta });
            const next = Muse.settings.normalize(state.settings);
            for (const kind of CONFIG_KINDS) {
              if (next.types[kind].soundId === 'custom:' + id) {
                next.types[kind].soundId = Muse.settings.typeDefaults(kind).soundId;
              }
            }
            state.settings = next;
            await send({ type: MSG.POPUP_SET_SETTINGS, settings: next });
            await refresh();
          }
        }
      });
      list.appendChild(el('li', {}, [info, removeButton]));
    }
  }

  function renderHealth() {
    const summary = $('health-summary');
    summary.textContent = '';
    const tabs = state.tabs || [];
    const issues = (state.healthSummary || []).filter((entry) => entry.code !== 'ok');
    summary.appendChild(el('span', { className: 'k', text: tr('healthDetection') }));
    summary.appendChild(el('span', {
      className: issues.length > 0 ? 'state-bad' : 'state-running',
      text: issues.length > 0 ? tr('healthIssues', { n: issues.length }) : tr('healthNormal')
    }));
    summary.appendChild(el('span', { className: 'k', text: tr('healthMute') }));
    summary.appendChild(el('span', { text: state.mute.active ? tr('healthOn') : tr('healthOff') }));
    summary.appendChild(el('span', { className: 'k', text: tr('healthUnreadSessions') }));
    summary.appendChild(el('span', {
      text: String((state.sessions || []).filter((session) => session.unread).length)
    }));

    const tabList = $('tab-list');
    tabList.textContent = '';
    if (tabs.length === 0) {
      tabList.appendChild(el('li', { className: 'muted', text: tr('noTabs') }));
    }
    for (const tab of tabs) {
      const healthLabel = tab.discarded
        ? Muse.i18n.t('health.discarded', null, lang)
        : Muse.i18n.t('health.' + tab.health, null, lang);
      const dot = el('span', {
        className: tab.health === 'ok' && !tab.discarded ? 'state-running' : 'state-bad',
        text: '●'
      });
      const advice = !tab.discarded && (tab.health === 'tab-gone' || tab.health === 'provider-unavailable')
        ? tr('tabAdvice')
        : '';
      const route = tr('tabRoute', { route: tab.route || 'none' });
      const code = tab.rpcCode ? ' (' + tab.rpcCode + ')' : '';
      const text = el('span', {
        text: `#${tab.tabId}${tab.active ? tr('tabActive') : ''} ${healthLabel} / ${route}${code}${advice}`
      });
      tabList.appendChild(el('li', {}, [dot, text]));
    }

    const sessionList = $('session-list');
    sessionList.textContent = '';
    const interesting = (state.sessions || []).filter((session) => session.unread || session.undetermined || session.failure);
    if (interesting.length === 0) {
      sessionList.appendChild(el('li', { className: 'muted', text: tr('sessionsEmpty') }));
    }
    for (const session of interesting) {
      const name = session.name || tr('chatFallback', { id: String(session.conversationId).slice(0, 6) });
      const flags = [];
      if (session.unread) flags.push(tr('flagUnread'));
      if (session.failure) flags.push(tr('flagFailure', { reason: reasonLabel(session.failure) }));
      if (session.undetermined) flags.push(tr('flagUndetermined', { reason: session.undetermined.reason }));
      sessionList.appendChild(el('li', { text: `${name} — ${flags.join(', ')}` }));
    }

    if (state.unattributed && (state.unattributed.approvals > 0 || state.unattributed.tasks > 0)) {
      sessionList.appendChild(el('li', {
        className: 'muted',
        text: tr('unattributed', {
          approvals: state.unattributed.approvals,
          tasks: state.unattributed.tasks
        })
      }));
    }

    const playback = $('playback-list');
    playback.textContent = '';
    if (!state.playback || state.playback.length === 0) {
      playback.appendChild(el('li', { className: 'muted', text: tr('playbackEmpty') }));
    }
    for (const entry of (state.playback || []).slice(0, 6)) {
      const time = formatTime(entry.at);
      playback.appendChild(el('li', {
        text: `${time} ${kindLabel(entry.kind)} ${entry.ok ? tr('playbackOk') : tr('playbackFail')} ${presetLabel(entry.soundId)}${entry.reason && entry.reason !== 'ok' ? ' (' + entry.reason + ')' : ''}`
      }));
    }

    const suppress = $('suppress-list');
    suppress.textContent = '';
    if (!state.suppressed || state.suppressed.length === 0) {
      suppress.appendChild(el('li', { className: 'muted', text: tr('suppressedEmpty') }));
    }
    for (const entry of (state.suppressed || []).slice(0, 6)) {
      const time = formatTime(entry.at);
      suppress.appendChild(el('li', {
        text: `${time} ${entry.kind ? kindLabel(entry.kind) : '-'} ${entry.reasonLabel || entry.reason}`
      }));
    }
  }

  function renderDiagnostics() {
    $('diagnostics').textContent = JSON.stringify(state.diagnostics, null, 2);
  }

  async function uploadCustom() {
    const note = $('custom-note');
    const input = $('custom-file');
    const file = input.files && input.files[0];
    if (!file) {
      note.textContent = tr('customChooseFile');
      return;
    }
    const cfg = Muse.config.audio;
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (cfg.acceptedExtensions.indexOf(ext) === -1 && cfg.acceptedTypes.indexOf(file.type) === -1) {
      note.textContent = tr('customInvalidFormat');
      return;
    }
    if (file.size > cfg.maxCustomBytes) {
      note.textContent = tr('customTooLarge');
      return;
    }
    const stored = await chrome.storage.local.get({ customSounds: {} });
    const custom = stored.customSounds || {};
    const ids = Object.keys(custom);
    if (ids.length >= cfg.maxCustomCount) {
      note.textContent = tr('customTooMany', { max: cfg.maxCustomCount });
      return;
    }
    const total = ids.reduce((sum, id) => sum + (custom[id].size || 0), 0);
    if (total + file.size > cfg.maxCustomTotalBytes) {
      note.textContent = tr('customTotalLimit', { mb: Math.round(cfg.maxCustomTotalBytes / (1024 * 1024)) });
      return;
    }
    const id = 'snd-' + Date.now().toString(36);
    try {
      await Muse.audioStore.put({
        id,
        name: file.name,
        type: file.type || ('audio/' + ext),
        size: file.size,
        blob: file,
        createdAt: Date.now()
      });
    } catch (err) {
      note.textContent = tr('customSaveFailed');
      return;
    }
    const nextMeta = Object.assign({}, custom, {
      [id]: { name: file.name, type: file.type || ('audio/' + ext), size: file.size, createdAt: Date.now() }
    });
    await chrome.storage.local.set({ customSounds: nextMeta });
    note.textContent = tr('customUploaded');
    input.value = '';
    await refresh();
  }

  async function saveAutoApprove(enabled, scope) {
    const next = Muse.settings.normalize(state.settings);
    next.global.autoApprove = {
      enabled: enabled === true,
      scope: scope === 'all' ? 'all' : 'network'
    };
    state.settings = next;
    const response = await send({ type: MSG.POPUP_SET_SETTINGS, settings: next });
    if (response && response.ok) state.settings = response.settings;
    await refresh();
  }

  function bindStaticHandlers() {
    $('enabled-all').addEventListener('change', async (event) => {
      const next = Muse.settings.normalize(state.settings);
      next.global.enabled = event.target.checked;
      state.settings = next;
      await send({ type: MSG.POPUP_SET_SETTINGS, settings: next });
      await refresh();
    });
    $('list-continuation-enabled').addEventListener('change', async (event) => {
      const next = Muse.settings.normalize(state.settings);
      next.global.listContinuation = { enabled: event.target.checked === true };
      state.settings = next;
      await send({ type: MSG.POPUP_SET_SETTINGS, settings: next });
      await refresh();
    });
    $('prompt-history-enabled').addEventListener('change', async (event) => {
      const next = Muse.settings.normalize(state.settings);
      next.global.promptHistory = { enabled: event.target.checked === true };
      state.settings = next;
      await send({ type: MSG.POPUP_SET_SETTINGS, settings: next });
      await refresh();
    });
    $('auto-approve-enabled').addEventListener('change', async (event) => {
      const current = !!(state.settings.global.autoApprove && state.settings.global.autoApprove.enabled);
      if (event.target.checked && !current) {
        // REQ-A8.2: every enable requires an explicit confirmation.
        event.target.checked = false;
        $('auto-approve-risk').textContent = tr('autoApprove.risk', {
          scope: autoScopeLabel($('auto-approve-scope').value)
        });
        $('auto-approve-confirm').classList.remove('hidden');
        return;
      }
      await saveAutoApprove(event.target.checked, $('auto-approve-scope').value);
    });
    $('auto-approve-scope').addEventListener('change', async () => {
      const auto = state.settings.global.autoApprove || { enabled: false };
      await saveAutoApprove(auto.enabled === true, $('auto-approve-scope').value);
    });
    $('auto-approve-accept').addEventListener('click', async () => {
      $('auto-approve-confirm').classList.add('hidden');
      $('auto-approve-enabled').checked = true;
      await saveAutoApprove(true, $('auto-approve-scope').value);
    });
    $('auto-approve-cancel').addEventListener('click', () => {
      $('auto-approve-confirm').classList.add('hidden');
      $('auto-approve-enabled').checked = false;
    });
    $('auto-approve-probe').addEventListener('click', async () => {
      $('auto-approve-probe-result').textContent = tr('autoApprove.probeRunning');
      const response = await send({ type: MSG.POPUP_AUTO_APPROVE_PROBE });
      const result = response && response.result;
      if (result && result.ok && result.probe) {
        $('auto-approve-probe-result').textContent = tr('autoApprove.probeResult', {
          pending: result.probe.pending,
          eligible: result.probe.eligible
        });
      } else {
        $('auto-approve-probe-result').textContent = tr('autoApprove.probeFailed', {
          code: autoCodeLabel(result && result.code)
        });
      }
    });
    $('mute-all').addEventListener('change', async (event) => {
      await send({ type: MSG.POPUP_MUTE, action: event.target.checked ? 'all-on' : 'all-off' });
      await refresh();
    });
    $('mute-clear').addEventListener('click', async () => {
      await send({ type: MSG.POPUP_MUTE, action: 'all-off' });
      await refresh();
    });
    const temp = $('temp-mute');
    temp.textContent = '';
    for (const minutes of (state && state.muteDurations) || Muse.config.audio.muteDurationsMin) {
      temp.appendChild(el('button', {
        type: 'button',
        className: 'ghost',
        text: tr('minutes', { n: minutes }),
        on: {
          type: 'click',
          handler: async () => {
            await send({ type: MSG.POPUP_MUTE, action: 'temp', minutes });
            await refresh();
          }
        }
      }));
    }
    $('custom-upload').addEventListener('click', uploadCustom);
    $('reconcile').addEventListener('click', async () => {
      $('status-line').textContent = tr('reconcileRunning');
      await send({ type: MSG.POPUP_RECONCILE });
      await refresh();
    });
    $('copy-diagnostics').addEventListener('click', async () => {
      const response = await send({ type: MSG.POPUP_DIAGNOSTICS });
      if (!response || !response.ok) return;
      const text = JSON.stringify(response.diagnostics, null, 2);
      try {
        await navigator.clipboard.writeText(text);
        $('copy-note').textContent = tr('copyDone');
      } catch (err) {
        $('copy-note').textContent = tr('copyFailed');
        $('diagnostics').classList.remove('hidden');
      }
    });
    $('run-probe').addEventListener('click', async () => {
      $('copy-note').textContent = tr('probeRunning');
      const response = await send({ type: MSG.POPUP_PROBE });
      const pre = $('diagnostics');
      pre.classList.remove('hidden');
      pre.textContent = JSON.stringify(response && response.probe ? response.probe : response, null, 2);
      $('copy-note').textContent = response && response.ok ? tr('probeDone') : tr('probeFailed');
    });
    $('onboarding-test').addEventListener('click', async () => {
      const soundId = $('onboarding-sound').value;
      const next = Muse.settings.normalize(state.settings);
      next.types.reply.soundId = soundId;
      state.settings = next;
      await send({ type: MSG.POPUP_SET_SETTINGS, settings: next });
      const result = await send({ type: MSG.POPUP_TEST, kind: KIND.REPLY });
      $('onboarding-note').textContent = result && result.ok ? tr('onboardingTestOk') : tr('onboardingTestFail');
    });
    $('onboarding-heard').addEventListener('click', async () => {
      await send({ type: 'onboarding-complete' });
      await refresh();
    });
    $('onboarding-not-heard').addEventListener('click', () => {
      $('onboarding-note').textContent = tr('onboardingNotHeardNote');
    });
  }

  async function main() {
    applyStaticTranslations();
    bindStaticHandlers();
    await refresh();
    if (state && (state.healthSummary || []).some((entry) => entry.code && entry.code !== 'ok')) {
      $('status-line').textContent = tr('detectIssueRunning');
      await send({ type: MSG.POPUP_RECONCILE });
      await refresh();
    }
    setInterval(() => {
      if (!state || !state.mute) return;
      const remaining = Math.max(0, (state.mute.until || 0) - Date.now());
      const minutes = Math.ceil(remaining / 60000);
      if (state.mute.active) {
        $('mute-remaining').textContent = state.mute.all
          ? tr('muteAllActive')
          : tr('muteTempActive', { minutes });
      }
    }, 10000);
  }

  document.addEventListener('DOMContentLoaded', main);
})(typeof globalThis !== 'undefined' ? globalThis : this);
