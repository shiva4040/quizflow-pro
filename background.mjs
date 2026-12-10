import { askProviderWithFallback, getEndpointOrigin, loadProviderSettings, parseModels } from './providers.mjs';
import { offlineExplanation, parseCustomKnowledgeBase } from './offline.mjs';
import { scanVisibleQuestions } from './scanner.mjs';
import { manageStudyMarks } from './marker.mjs';
import { questionKey, restoreCache, rememberAnswers, answersFor, resolvedAnswersFor, pendingQuestions, normalizeChoiceIndices } from './queue.mjs';
import { adaptiveNetworkProfile, canRetry, retryTime, rotatePending } from './retry.mjs';

const running = new Map();
const recentClicks = new Map();
const alarmName = tabId => `studyRetry:${tabId}`;
const setAlarm = (tabId, when) => chrome.alarms.create(alarmName(tabId), { when });

async function badge(tabId, text, title, error = false) {
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: error ? '#b3261e' : '#287a3d' }),
    chrome.action.setTitle({ tabId, title })
  ]).catch(() => {});
}

// Recover authorized jobs from session storage when Chrome restarts the worker.
const ready = (async () => {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const all = await chrome.storage.session.get(null);
  const jobs = new Map(Object.entries(all).filter(([key]) => key.startsWith('retryJob:')));
  for (const [key, item] of Object.entries(all)) {
    if (key.startsWith('study:') && item?.running && !jobs.has(`retryJob:${key.slice(6)}`)) {
      jobs.set(`retryJob:${key.slice(6)}`, { url: item.url, active: true, failures: 0 });
    }
  }
  for (const [key, job] of jobs) {
    if (!job?.active || job.paused) continue;
    const tabId = Number(key.slice(9));
    if (!Number.isInteger(tabId) || !/^(https?|file):\/\//i.test(job.url || '')) continue;
    const nextAttemptAt = Math.max(Date.now() + 1000, job.nextAttemptAt || Date.now() + 30000);
    const record = all[`study:${tabId}`];
    await chrome.storage.session.set({
      [key]: { ...job, nextAttemptAt },
      ...(record ? {
        [`study:${tabId}`]: {
          ...record, running: false, waiting: true, autoRetry: true, paused: false, nextAttemptAt,
          message: 'Continuing automatically with the remaining questions. You can close this panel.'
        }
      } : {})
    });
    await setAlarm(tabId, nextAttemptAt);
  }
})();

async function openSettingsTab(tabId) {
  const url = chrome.runtime.getURL(tabId ? `popup.html?tabId=${tabId}` : 'popup.html');
  const existing = await chrome.tabs.query({ url: `${chrome.runtime.getURL('popup.html')}*` });
  if (existing.length) {
    await chrome.tabs.update(existing[0].id, { url, active: true });
    await chrome.windows.update(existing[0].windowId, { focused: true }).catch(() => {});
    return;
  }
  await chrome.tabs.create({ url });
}

async function cancelJob(tabId) {
  running.get(tabId)?.abort();
  running.delete(tabId);
  await chrome.alarms.clear(alarmName(tabId));
  await chrome.storage.session.remove(`retryJob:${tabId}`);
}

function buildMarkItems(questions, answers) {
  const items = [];
  for (const q of questions) {
    const answer = answers.get(q.id);
    if (!answer || answer.uncertain) continue;
    if (q.type === 'text' && q.targetId) {
      items.push({ targetId: q.targetId, answer: answer.answer, explanation: answer.explanation, source: answer.source });
      continue;
    }
    const indices = normalizeChoiceIndices(answer, q);
    for (const idx of indices) {
      const targetId = q.choices[idx]?.targetId;
      if (targetId) {
        items.push({ targetId, answer: answer.answer, explanation: answer.explanation, source: answer.source });
      }
    }
  }
  return items;
}

async function start(tab, automatic = false) {
  await ready;
  if (!tab?.id || running.has(tab.id)) return;
  if (!/^(https?|file):\/\//i.test(tab.url || '')) {
    await badge(tab.id, '!', 'Open a practice form, then click the extension.', true);
    return;
  }
  const controller = new AbortController();
  running.set(tab.id, controller);
  let questions = [], answers = new Map(), answerCache = new Map();
  let count = 0, resolvedCount = 0, resolvedAtStart = 0, documentId, modelUsed = '';
  let diagnostic = null, job = { url: tab.url, active: true, failures: 0, paused: false };

  const refreshAnswers = () => {
    answers = answersFor(questions, answerCache);
    resolvedCount = resolvedAnswersFor(questions, answerCache).size;
  };
  const save = async (message, isRunning = true, waiting = false) => {
    if (controller.signal.aborted) return;
    await chrome.storage.session.set({
      [`answerCache:${tab.id}`]: { url: tab.url, entries: [...answerCache] },
      [`retryJob:${tab.id}`]: job,
      [`study:${tab.id}`]: {
        url: tab.url, questions: questions.map(({ imageData, ...rest }) => rest),
        answers: [...answers], count, message, running: isRunning,
        answered: resolvedCount, remaining: questions.length - resolvedCount,
        autoRetry: job.active, waiting, paused: !!job.paused,
        nextAttemptAt: waiting ? job.nextAttemptAt : null,
        model: modelUsed, diagnostic, updatedAt: Date.now()
      }
    });
  };
  const watchdog = async () => {
    job.nextAttemptAt = Date.now() + 120000;
    await setAlarm(tab.id, job.nextAttemptAt);
  };
  const target = () => documentId ? { tabId: tab.id, documentIds: [documentId] } : { tabId: tab.id };
  const apply = async () => {
    if (controller.signal.aborted) throw new Error('Page changed.');
    const items = buildMarkItems(questions, answers);
    const result = await chrome.scripting.executeScript({ target: target(), func: manageStudyMarks, args: ['apply', items] });
    count = result?.[0]?.result?.count || 0;
  };
  const schedule = async error => {
    const suggestedSeconds = error?.diagnostic?.retryAfterSeconds ??
      (error?.diagnostic?.quota?.dailyLimited ? 3600 : null);
    Object.assign(job, retryTime(job, resolvedCount > resolvedAtStart, suggestedSeconds), { active: true, paused: false });
    if (error?.diagnostic?.kind === 'response-format' || error?.diagnostic?.kind === 'timeout') {
      job.batchSize = 1;
    }
    await setAlarm(tab.id, job.nextAttemptAt);
    const message = `Answered ${resolvedCount} of ${questions.length}; ${questions.length - resolvedCount} remaining. ` +
      `${error ? error.message + ' ' : ''}Retrying automatically at ${new Date(job.nextAttemptAt).toLocaleTimeString()}.`;
    await save(message, false, true);
    await badge(tab.id, '…', message);
  };

  try {
    const saved = await chrome.storage.session.get([`study:${tab.id}`, `answerCache:${tab.id}`, `retryJob:${tab.id}`]);
    const previousJob = saved[`retryJob:${tab.id}`];
    if (automatic && (!previousJob?.active || previousJob.paused || previousJob.url !== tab.url)) {
      await chrome.alarms.clear(alarmName(tab.id));
      return;
    }
    if (previousJob?.url === tab.url) {
      job = { ...previousJob, active: true, paused: false, failures: automatic ? previousJob.failures || 0 : 0 };
    }
    answerCache = restoreCache(tab.url, saved[`answerCache:${tab.id}`], saved[`study:${tab.id}`]);
    if (controller.signal.aborted) return;

    await chrome.storage.session.set({ lastStudyTab: tab.id });
    await watchdog();
    await save('Reading questions…');
    await badge(tab.id, '…', 'Reading questions… Click again to view progress and settings.');

    const scan = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: scanVisibleQuestions });
    documentId = scan?.[0]?.documentId;
    questions = scan?.[0]?.result || [];

    const settings = await loadProviderSettings(chrome.storage.local);
    let customKb = [];
    try { customKb = parseCustomKnowledgeBase(settings.customKbRaw); } catch { customKb = []; }

    for (const q of questions) {
      const answer = offlineExplanation(q, customKb);
      if (answer) rememberAnswers([q], new Map([[q.id, answer]]), answerCache);
    }
    refreshAnswers();
    resolvedAtStart = resolvedCount;
    if (answers.size || !questions.length) await apply();
    else {
      const result = await chrome.scripting.executeScript({ target: target(), func: manageStudyMarks, args: ['show'] });
      count = result?.[0]?.result?.count || 0;
    }
    await save('Reading questions…');

    const pending = rotatePending(pendingQuestions(questions, answerCache), job.nextQuestionKey);
    if (pending.length) {
      const origin = getEndpointOrigin(settings.provider, settings.customEndpoint);
      const permission = await chrome.permissions.contains({ origins: [origin] });
      if ((settings.provider !== 'ollama' && !settings.geminiApiKey) || !permission) {
        await openSettingsTab(tab.id);
        throw new Error('Save your API settings and allow host access once, then resume answering.');
      }

      const netInfo = typeof navigator !== 'undefined' ? navigator.connection : null;
      let i = 0;
      while (i < pending.length) {
        if (controller.signal.aborted) throw new Error('Page changed.');
        const { batchSize, timeoutMs } = adaptiveNetworkProfile(job, netInfo);
        const batch = pending.slice(i, i + batchSize);
        i += batch.length;

        job.nextQuestionKey = questionKey(pending[i % pending.length]);
        const progress = `Answered ${resolvedCount} of ${questions.length}. Getting next ${batch.length} question(s)…`;
        await watchdog();
        await save(progress);
        await badge(tab.id, '…', progress);

        const res = await askProviderWithFallback(
          settings,
          batch,
          fetch,
          controller.signal,
          (code, retry) => {
            const msg = String(code).startsWith('key-')
              ? `Switching to backup API key…`
              : String(code).startsWith('model-')
                ? `Switching to fallback model ${code.slice(6)}…`
                : code === 'network'
                  ? `Slow/unstable connection. Retrying (${retry}/2)…`
                  : `API error ${code}. Retrying (${retry}/2)…`;
            void save(msg).catch(() => {});
            void badge(tab.id, '…', msg);
          },
          timeoutMs
        );

        modelUsed = res.modelUsed;
        job.lastLatencyMs = res.latencyMs;
        let finalBatchAnswers = res.answers;

        // Optional Double-Check Mode for uncertain answers using fallback models
        if (settings.doubleCheck) {
          const models = parseModels(settings.geminiModel, settings.fallbackModels, settings.provider);
          if (models.length > 1) {
            const uncertainQs = batch.filter(q => finalBatchAnswers.get(q.id)?.uncertain);
            for (const uq of uncertainQs) {
              try {
                const verifySettings = { ...settings, geminiModel: models[1], fallbackModels: models.slice(2).join(',') };
                const verifyRes = await askProviderWithFallback(verifySettings, [uq], fetch, controller.signal, () => {}, timeoutMs);
                const verified = verifyRes.answers.get(uq.id);
                if (verified && !verified.uncertain) {
                  verified.source = `${verified.source} (Verified)`;
                  finalBatchAnswers.set(uq.id, verified);
                }
              } catch { /* Keep primary response if verification fails */ }
            }
          }
        }

        rememberAnswers(batch, finalBatchAnswers, answerCache);
        refreshAnswers();
        const message = `Answered ${resolvedCount} of ${questions.length}; ${questions.length - resolvedCount} remaining…`;
        await save(message);
        await apply();
        await save(message);
      }
    }

    if (resolvedCount < questions.length) {
      await schedule();
    } else {
      job = { ...job, active: false, paused: false, nextAttemptAt: null, failures: 0, batchSize: null };
      await chrome.alarms.clear(alarmName(tab.id));
      const message = questions.length
        ? `Found ${questions.length} questions; answered ${resolvedCount}; marked ${count}. All readable questions answered.`
        : 'No readable questions found on this page.';
      await save(message, false);
      await badge(tab.id, String(count), message);
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      diagnostic = error.diagnostic || {
        httpStatus: error.httpStatus || null,
        apiStatus: error.apiStatus || '',
        message: error.message || 'Could not analyze this page.'
      };
      if (canRetry(error)) {
        await schedule(error).catch(() => {});
      } else {
        job = { ...job, active: false, paused: true, nextAttemptAt: null };
        await chrome.alarms.clear(alarmName(tab.id));
        const message = `Answered ${resolvedCount} of ${questions.length}. Paused: ${error.message || 'Could not analyze this page.'}`;
        await save(message, false).catch(() => {});
        await badge(tab.id, '!', message, true);
      }
    }
  } finally {
    if (running.get(tab.id) === controller) running.delete(tab.id);
  }
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (!alarm.name.startsWith('studyRetry:')) return;
  void (async () => {
    await ready;
    const tabId = Number(alarm.name.slice(11));
    const job = (await chrome.storage.session.get(`retryJob:${tabId}`))[`retryJob:${tabId}`];
    if (!job?.active || job.paused) return;
    if (running.has(tabId)) return setAlarm(tabId, Date.now() + 120000);
    let tab;
    try { tab = await chrome.tabs.get(tabId); }
    catch { await cancelJob(tabId); return; }
    if (tab.url !== job.url) { await cancelJob(tabId); return; }
    await start(tab, true);
  })().catch(() => {});
});

chrome.commands.onCommand.addListener(command => {
  void (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    if (command === 'start-answering') {
      await start(tab);
    } else if (command === 'toggle-marks') {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: manageStudyMarks, args: ['toggle'] });
    } else if (command === 'jump-next-unanswered') {
      const record = (await chrome.storage.session.get(`study:${tab.id}`))[`study:${tab.id}`];
      const answers = new Map(record?.answers || []);
      const unansweredIds = (record?.questions || [])
        .filter(q => { const a = answers.get(q.id); return !a || a.uncertain; })
        .map(q => q.id);
      const fallbackIds = unansweredIds.length ? unansweredIds : (record?.questions || []).map(q => q.id);
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: manageStudyMarks, args: ['jump-next', fallbackIds] });
    }
  })().catch(() => {});
});

chrome.action.onClicked.addListener(tab => {
  void (async () => {
    if (!tab?.id) return;
    const now = Date.now();
    const prev = recentClicks.get(tab.id) || 0;
    recentClicks.set(tab.id, now);
    if (running.has(tab.id) || (now - prev < 4000)) {
      await openSettingsTab(tab.id);
      return;
    }
    await start(tab);
  })().catch(error => badge(tab.id, '!', error.message || 'Could not start.', true));
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== 'loading') return;
  void cancelJob(tabId).then(() => chrome.storage.session.remove(`study:${tabId}`));
  void badge(tabId, '', 'Analyze and mark practice answers');
});

chrome.tabs.onRemoved.addListener(tabId => {
  void cancelJob(tabId).then(() => chrome.storage.session.remove([`study:${tabId}`, `answerCache:${tabId}`]));
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url?.split('?')[0] !== chrome.runtime.getURL('popup.html')) return;
  (async () => {
    await ready;
    const saved = await chrome.storage.session.get('lastStudyTab');
    const tabId = Number.isInteger(message.tabId) && message.tabId > 0 ? message.tabId : saved.lastStudyTab;
    if (!tabId) throw new Error('Click the extension on your practice form first.');
    if (message.action === 'interface-opened') {
      return { message: 'Automatic answering continues in the background.' };
    }
    if (message.action === 'analyze') {
      if (running.has(tabId)) return { message: 'Already working in the background. You can close this panel.' };
      void start(await chrome.tabs.get(tabId)).catch(error => badge(tabId, '!', error.message, true));
      return { message: 'Answering automatically until all readable questions are resolved.' };
    }
    if (message.action === 'pause') {
      await cancelJob(tabId);
      const key = `study:${tabId}`, record = (await chrome.storage.session.get(key))[key];
      if (record) {
        await chrome.storage.session.set({
          [key]: {
            ...record, running: false, waiting: false, autoRetry: false, paused: true, nextAttemptAt: null,
            message: 'Automatic answering paused. Completed answers are kept.'
          }
        });
      }
      await badge(tabId, String(record?.count || 0), 'Automatic answering paused.');
      return { message: 'Automatic answering paused. Completed answers are kept.' };
    }
    if (!['toggle', 'clear'].includes(message.action)) throw new Error('Unknown action.');
    if (message.action === 'clear') await cancelJob(tabId);
    const response = await chrome.scripting.executeScript({ target: { tabId }, func: manageStudyMarks, args: [message.action] });
    const state = response?.[0]?.result || { count: 0, visible: true };
    if (message.action === 'clear') {
      await chrome.storage.session.remove([`study:${tabId}`, `answerCache:${tabId}`]);
      await badge(tabId, '', 'Analyze and mark practice answers');
    }
    return {
      ...state,
      message: message.action === 'clear' ? 'Marks and results cleared.'
        : !state.count ? 'No marks on the page.' : state.visible ? 'Marks shown.' : 'Marks hidden.'
    };
  })().then(respond).catch(error => respond({ error: error.message }));
  return true;
});
