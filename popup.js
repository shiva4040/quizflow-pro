import {
  PROVIDER_PRESETS,
  getEndpointOrigin,
  loadProviderSettings,
  parseApiKeys,
  parseModels
} from './providers.mjs';
import { parseCustomKnowledgeBase } from './offline.mjs';

const $ = selector => document.querySelector(selector);
const requestedTabId = Number(new URLSearchParams(location.search).get('tabId'));
let targetTabId = Number.isInteger(requestedTabId) && requestedTabId > 0 ? requestedTabId : null;
let refreshNumber = 0;
let settingsBusy = false;
let requestRunning = false;
let automaticActive = false;
let automaticWaiting = false;
let answeringPaused = false;

function status(text, error = false) {
  $('#status').textContent = text;
  $('#status').classList.toggle('error', error);
}

function element(tag, text, cls) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function buttons() {
  $('#save').disabled = $('#forget').disabled = settingsBusy;
  $('#analyze').disabled = !targetTabId || settingsBusy || requestRunning;
  $('#analyze').textContent = requestRunning ? 'Getting answers…'
    : automaticWaiting ? 'Retry now' : answeringPaused ? 'Resume answering' : 'Start answering';
  $('#pause-auto').disabled = !targetTabId || settingsBusy || (!automaticActive && !requestRunning);
  for (const id of ['toggle-marks', 'clear']) $(`#${id}`).disabled = !targetTabId || settingsBusy;
}

function syncProviderUI(resetModel = false) {
  const provider = $('#provider').value;
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.gemini;
  $('#custom-endpoint-wrap').hidden = provider !== 'custom';
  if (resetModel) $('#model').value = preset.defaultModel;
  $('#api-key').placeholder = preset.requiresKey
    ? `Enter ${preset.label} API key(s)`
    : 'Optional for local/custom endpoint';
}

function renderDiagnostic(record) {
  const diagnostic = record?.diagnostic;
  $('#error-details').hidden = !diagnostic;
  $('#quota-details').replaceChildren();
  if (!diagnostic) return;
  $('#error-code').textContent = [diagnostic.httpStatus ? `HTTP ${diagnostic.httpStatus}` : '', diagnostic.apiStatus].filter(Boolean).join(' · ');
  $('#error-explanation').textContent = diagnostic.explanation || diagnostic.message || record.message;
  const providerMessage = diagnostic.providerMessage || '';
  $('#provider-block').hidden = !providerMessage;
  $('#provider-label').textContent = diagnostic.kind === 'network' ? 'Browser details' : 'Provider response';
  $('#provider-message').textContent = providerMessage;
  const quota = diagnostic.quota;
  for (const violation of quota?.violations || []) {
    const fields = [['Metric', violation.metric], ['Limit', violation.limit], ['Value', violation.value], ['Model', violation.model], ['Location', violation.location]];
    const item = element('div', '', 'quota-item');
    fields.forEach(([label, value]) => { if (value !== undefined && value !== null && value !== '') item.append(element('p', `${label}: ${value}`)); });
    $('#quota-details').append(item);
  }
  const seconds = diagnostic.retryAfterSeconds;
  $('#retry-info').textContent = seconds !== null && seconds !== undefined
    ? `Suggested waiting ${Math.ceil(seconds)} seconds before retrying.`
    : diagnostic.retryDelay ? `Suggested retrying after ${diagnostic.retryDelay}.`
      : diagnostic.httpStatus === 429 ? 'Rate limit/quota reached. Automatic retry is scheduled.' : '';
}

async function refresh() {
  const number = ++refreshNumber;
  if (!targetTabId) targetTabId = (await chrome.storage.session.get('lastStudyTab')).lastStudyTab || null;
  const record = targetTabId ? (await chrome.storage.session.get(`study:${targetTabId}`))[`study:${targetTabId}`] : null;
  if (number !== refreshNumber) return;
  requestRunning = !!record?.running;
  automaticActive = !!record?.autoRetry;
  automaticWaiting = !!record?.waiting;
  answeringPaused = !!record?.paused;
  buttons();
  $('#results').replaceChildren();
  renderDiagnostic(record);
  $('#run-meta').textContent = record ? [
    Number.isInteger(record.answered) && `Answered ${record.answered} of ${record.questions?.length || 0}`,
    record.waiting && record.nextAttemptAt && `Next attempt: ${new Date(record.nextAttemptAt).toLocaleTimeString()}`,
    record.model && `Model: ${record.model}`,
    record.updatedAt && `Updated: ${new Date(record.updatedAt).toLocaleTimeString()}`
  ].filter(Boolean).join(' · ') : '';

  if (!record) {
    status('Click the extension on a practice page once to start automatic answering.');
    return;
  }
  status(record.message, !!record.diagnostic);
  const answers = new Map(record.answers || []);
  for (const q of record.questions || []) {
    const card = element('article', '', 'question');
    card.append(element('h2', q.prompt));
    const answer = answers.get(q.id);
    if (answer) {
      card.append(
        element('span', `${answer.source}${answer.uncertain ? ' · Uncertain' : ''}`, 'source'),
        element('p', answer.answer, 'answer'),
        element('p', answer.explanation, 'explanation')
      );
    } else {
      card.append(element('p', record.running ? 'Getting answer…' : 'No answer returned.', 'pending'));
    }
    $('#results').append(card);
  }
}

async function saveSettings() {
  const provider = $('#provider').value;
  const customEndpoint = $('#custom-endpoint').value.trim();
  const rawKey = $('#api-key').value.trim();
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.gemini;
  if (rawKey || preset.requiresKey) parseApiKeys(rawKey, preset.requiresKey);
  const models = parseModels($('#model').value.trim(), $('#fallback-models').value.trim(), provider);
  const customKbRaw = $('#custom-kb').value.trim();
  if (customKbRaw) {
    try { parseCustomKnowledgeBase(customKbRaw); }
    catch { throw new Error('Offline Knowledge Base must be valid JSON.'); }
  }

  const origin = getEndpointOrigin(provider, customEndpoint);
  const needsPermission = Boolean(rawKey) || provider === 'ollama' || provider === 'custom';
  const permission = needsPermission ? chrome.permissions.request({ origins: [origin] }) : Promise.resolve(true);
  if (!(await permission)) throw new Error('Allow host access when saving your settings.');

  await chrome.storage.local.set({
    provider,
    customEndpoint,
    geminiApiKey: rawKey,
    geminiModel: models[0],
    fallbackModels: models.slice(1).join(', '),
    subjectHint: $('#subject-hint').value.trim(),
    doubleCheck: $('#double-check').checked,
    customKbRaw
  });
  $('#model').value = models[0];
}

$('#provider').addEventListener('change', () => syncProviderUI(true));

$('#save').addEventListener('click', async () => {
  if (settingsBusy) return;
  settingsBusy = true; buttons();
  try { await saveSettings(); status('Settings saved. Start or resume answering when ready.'); }
  catch (e) { status(e.message, true); }
  finally { settingsBusy = false; buttons(); }
});

$('#forget').addEventListener('click', async () => {
  if (settingsBusy) return;
  settingsBusy = true; buttons();
  try {
    await chrome.storage.local.remove(['geminiApiKey', 'apiKey']);
    $('#api-key').value = '';
    status('Saved key(s) removed.');
  } catch (e) { status(e.message, true); }
  finally { settingsBusy = false; buttons(); }
});

for (const [id, action] of [['analyze', 'analyze'], ['pause-auto', 'pause'], ['toggle-marks', 'toggle'], ['clear', 'clear']]) {
  $(`#${id}`).addEventListener('click', async () => {
    if (settingsBusy) return;
    settingsBusy = true; buttons();
    try {
      if (action === 'analyze') await saveSettings();
      const result = await chrome.runtime.sendMessage({ action, tabId: targetTabId });
      if (result?.error) throw new Error(result.error);
      await refresh();
      status(result?.message || 'Done.');
    } catch (e) { status(e.message, true); }
    finally { settingsBusy = false; buttons(); }
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && (changes[`study:${targetTabId}`] || (!targetTabId && changes.lastStudyTab))) {
    void refresh().catch(() => {});
  }
});

(async () => {
  try {
    if (targetTabId) {
      const result = await chrome.runtime.sendMessage({ action: 'interface-opened', tabId: targetTabId });
      if (result?.error) throw new Error(result.error);
    }
    const settings = await loadProviderSettings(chrome.storage.local);
    $('#provider').value = settings.provider || 'gemini';
    $('#custom-endpoint').value = settings.customEndpoint || '';
    $('#api-key').value = settings.geminiApiKey || '';
    $('#model').value = settings.geminiModel || PROVIDER_PRESETS[$('#provider').value].defaultModel;
    $('#fallback-models').value = settings.fallbackModels || '';
    $('#subject-hint').value = settings.subjectHint || '';
    $('#double-check').checked = Boolean(settings.doubleCheck);
    $('#custom-kb').value = settings.customKbRaw || '';
    syncProviderUI(false);
    await refresh();
  } catch (e) { status(e.message, true); }
})();
