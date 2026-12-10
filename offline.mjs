const BUILTIN_LESSONS = [
  ["What does DBMS stand for?", "Database Management System", "A DBMS is software that stores, organizes, retrieves, and manages data. It also helps control access and maintain consistency."],
  ["Which key uniquely identifies each row in a table?", "Primary key", "A primary key uniquely identifies each row. Its values must be unique and cannot be NULL. A table can have several candidate keys, but one is designated as the primary key."],
  ["Which SQL statement retrieves data from a table?", "SELECT", "SELECT reads data from one or more tables. For example, SELECT name FROM students returns the name column from the students table."],
  ["What is the main purpose of a foreign key?", "Maintain referential integrity", "A foreign key links rows to a referenced key in another table (or the same table). It helps prevent relationships pointing to records that do not exist."],
  ["Which SQL clause filters rows before grouping?", "WHERE", "WHERE filters individual rows before GROUP BY forms groups. HAVING filters the resulting groups, often using an aggregate such as COUNT or SUM."],
  ["Which normal form requires atomic values and no repeating groups?", "First normal form (1NF)", "First normal form requires each attribute value to be atomic within its domain. Repeating sets of columns or lists of values in one field should be represented as separate rows or related tables."],
  ["What does atomicity mean in a database transaction?", "All operations succeed, or none take effect", "Atomicity treats a transaction as a single unit. If an operation fails, the transaction's changes are rolled back so that a partial update is not left behind."],
  ["Which SQL operation combines related rows from tables?", "JOIN", "A JOIN combines rows from tables using a relationship or condition. For example, joining orders to customers on customer_id lets you show an order alongside its customer's name."]
];

const normalize = (value) => String(value || "").toLowerCase()
  .replace(/^[\s\d.)\-]+/, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const tokenize = (value) => {
  const words = normalize(value).split(/\s+/).filter((w) => w.length > 1);
  return new Set(words);
};

function jaccardSimilarity(a, b) {
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  return intersection / (a.size + b.size - intersection);
}

/**
 * Parse user-supplied custom JSON knowledge base.
 * Accepts an array of { prompt/question, answer/answers, explanation? } objects
 * or an object mapping question text to answer string / object.
 */
export function parseCustomKnowledgeBase(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  const entries = [];
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const prompt = String(item.prompt || item.question || "").trim();
      const answerList = Array.isArray(item.answers)
        ? item.answers.map((a) => String(a || "").trim()).filter(Boolean)
        : [String(item.answer || "").trim()].filter(Boolean);
      if (!prompt || !answerList.length) continue;
      entries.push({
        prompt,
        answers: answerList,
        explanation: String(item.explanation || "Matched from your custom offline knowledge base.").trim()
      });
    }
  } else if (parsed && typeof parsed === "object") {
    for (const [prompt, value] of Object.entries(parsed)) {
      if (!prompt.trim()) continue;
      if (typeof value === "string" && value.trim()) {
        entries.push({ prompt: prompt.trim(), answers: [value.trim()], explanation: "Matched from your custom offline knowledge base." });
      } else if (value && typeof value === "object") {
        const answerList = Array.isArray(value.answers)
          ? value.answers.map((a) => String(a || "").trim()).filter(Boolean)
          : [String(value.answer || "").trim()].filter(Boolean);
        if (answerList.length) {
          entries.push({
            prompt: prompt.trim(),
            answers: answerList,
            explanation: String(value.explanation || "Matched from your custom offline knowledge base.").trim()
          });
        }
      }
    }
  }
  return entries;
}

function matchEntry(question, entry) {
  const normPrompt = normalize(question.prompt);
  const normEntry = normalize(entry.prompt);
  if (!normPrompt || !normEntry) return null;

  let matchKind = null;
  if (normPrompt === normEntry) {
    matchKind = "exact";
  } else {
    const score = jaccardSimilarity(tokenize(question.prompt), tokenize(entry.prompt));
    if (score >= 0.82) matchKind = "fuzzy";
  }
  if (!matchKind) return null;

  const choices = question.choices || [];
  if (choices.length) {
    const matchedIndices = [];
    for (const targetAns of entry.answers) {
      const normAns = normalize(targetAns);
      const idx = choices.findIndex((c) => {
        const cleanChoice = normalize(c.text.replace(/^[A-Z][.)]\s+/i, ""));
        return cleanChoice === normAns || (normAns.length >= 4 && cleanChoice.includes(normAns));
      });
      if (idx >= 0 && !matchedIndices.includes(idx)) matchedIndices.push(idx);
    }
    if (!matchedIndices.length) return null;
    return {
      answer: entry.answers.join(", "),
      explanation: entry.explanation,
      choiceIndex: matchedIndices[0],
      choiceIndices: matchedIndices,
      uncertain: false,
      source: entry.sourceLabel || (matchKind === "fuzzy" ? "Offline KB (Fuzzy)" : "Offline KB")
    };
  }

  return {
    answer: entry.answers.join(", "),
    explanation: entry.explanation,
    choiceIndex: null,
    choiceIndices: [],
    uncertain: false,
    source: entry.sourceLabel || (matchKind === "fuzzy" ? "Offline KB (Fuzzy)" : "Offline KB")
  };
}

export function offlineExplanation(question, customEntries = []) {
  for (const entry of customEntries) {
    const res = matchEntry(question, { ...entry, sourceLabel: "Custom Offline KB" });
    if (res) return res;
  }
  for (const [prompt, answer, explanation] of BUILTIN_LESSONS) {
    const res = matchEntry(question, {
      prompt,
      answers: [answer],
      explanation,
      sourceLabel: "Built-in DBMS lesson"
    });
    if (res) return res;
  }
  return null;
}
