// Question ids and control references change on every scan. Match the actual
// question, type, and ordered choices so a saved answer never follows an old q0 id.
export function questionKey(question) {
  return JSON.stringify([
    question.type || 'radio',
    question.prompt,
    (question.choices || []).map(choice => choice.text)
  ]);
}

function validIndex(idx, choicesLength) {
  return Number.isInteger(idx) && idx >= 0 && idx < choicesLength;
}

export function normalizeChoiceIndices(answer, question) {
  const len = (question.choices || []).length;
  if (!len) return [];
  const raw = Array.isArray(answer?.choiceIndices) && answer.choiceIndices.length
    ? answer.choiceIndices
    : (Number.isInteger(answer?.choiceIndex) ? [answer.choiceIndex] : []);
  return Array.from(new Set(raw.filter(idx => validIndex(idx, len))));
}

function usableAnswer(answer, question) {
  if (!answer || typeof answer.answer !== 'string' || !answer.answer.trim() ||
      typeof answer.explanation !== 'string' || !answer.explanation.trim() ||
      typeof answer.uncertain !== 'boolean') {
    return false;
  }
  const len = (question.choices || []).length;
  if (!len) return true; // Text / short-answer questions have no choices array
  if (answer.choiceIndex !== null && answer.choiceIndex !== undefined && !validIndex(answer.choiceIndex, len)) {
    return false;
  }
  if (Array.isArray(answer.choiceIndices) && answer.choiceIndices.some(idx => !validIndex(idx, len))) {
    return false;
  }
  return true;
}

function resolvedAnswer(answer, question) {
  if (!usableAnswer(answer, question) || answer.uncertain) return false;
  if (question.type === 'text') return Boolean(answer.answer.trim());
  return normalizeChoiceIndices(answer, question).length > 0;
}

export function restoreCache(url, savedCache, previousRecord) {
  const cache = new Map();
  if (savedCache?.url === url && Array.isArray(savedCache.entries)) {
    for (const entry of savedCache.entries) {
      if (Array.isArray(entry) && typeof entry[0] === 'string') cache.set(entry[0], entry[1]);
    }
  }
  if (previousRecord?.url === url && Array.isArray(previousRecord.answers)) {
    rememberAnswers(previousRecord.questions || [], new Map(previousRecord.answers), cache);
  }
  return cache;
}

export function rememberAnswers(questions, answers, cache) {
  for (const question of questions) {
    const answer = answers.get(question.id);
    const key = questionKey(question);
    if (usableAnswer(answer, question) && (!resolvedAnswer(cache.get(key), question) || resolvedAnswer(answer, question))) {
      cache.set(key, answer);
    }
  }
}

export function resolvedAnswersFor(questions, cache) {
  return new Map(questions.filter(q => resolvedAnswer(cache.get(questionKey(q)), q))
    .map(q => [q.id, cache.get(questionKey(q))]));
}

export function answersFor(questions, cache) {
  const answers = new Map();
  for (const question of questions) {
    const answer = cache.get(questionKey(question));
    if (usableAnswer(answer, question)) answers.set(question.id, answer);
  }
  return answers;
}

export function pendingQuestions(questions, cache) {
  const seen = new Set();
  return questions.filter(question => {
    const key = questionKey(question);
    if (resolvedAnswer(cache.get(key), question) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
