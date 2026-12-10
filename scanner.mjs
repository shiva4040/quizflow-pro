// Read question text after an explicit user action. Keep references in the
// extension's isolated world; never select, submit, or change form controls.
export function scanVisibleQuestions() {
  const visible = (element) => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  };
  const getText = (element) => (element?.innerText || element?.textContent || "").replace(/\s+/g, " ").trim();
  const getAccessibleText = (element) => {
    if (!element) return "";
    const label = element.getAttribute("aria-label");
    if (label) return label.trim();
    const ids = (element.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
    if (ids.length) {
      const text = ids.map((id) => document.getElementById(id)?.innerText || "").join(" ").trim();
      if (text) return text;
    }
    return "";
  };

  const captureQuestionImage = (root) => {
    if (!root) return null;
    const imgs = Array.from(root.querySelectorAll("img")).filter((img) => {
      if (!visible(img) || !img.complete || !img.naturalWidth) return false;
      const rect = img.getBoundingClientRect();
      return rect.width >= 48 && rect.height >= 48;
    });
    if (!imgs.length) return null;
    try {
      const img = imgs[0];
      const maxDim = 480;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
      return dataUrl.length <= 180000 ? dataUrl : null;
    } catch {
      return null; // Cross-origin tainted canvas: skip image gracefully
    }
  };

  const consumed = new Set();
  const groups = [];
  const addGroup = (root, controls, type = "radio") => {
    const unique = Array.from(new Set(controls)).filter(visible);
    const minControls = (type === "select" || type === "text") ? 1 : 2;
    if (unique.length < minControls || unique.some((control) => consumed.has(control))) return;
    unique.forEach((control) => consumed.add(control));
    groups.push({ root: root || unique[0].parentElement, controls: unique, type });
  };

  // 1. Native radio & checkbox groups by form + name
  for (const inputType of ["radio", "checkbox"]) {
    const namedNative = new Map();
    for (const input of Array.from(document.querySelectorAll(`input[type="${inputType}"]`)).filter(visible)) {
      if (!input.name) continue;
      let formMap = namedNative.get(input.form || document);
      if (!formMap) namedNative.set(input.form || document, formMap = new Map());
      if (!formMap.has(input.name)) formMap.set(input.name, []);
      formMap.get(input.name).push(input);
    }
    for (const formMap of namedNative.values()) {
      for (const controls of formMap.values()) {
        if (controls.length >= 2) addGroup(findQuestionRoot(controls), controls, inputType);
      }
    }
  }

  // 2. Semantic question containers for custom radios, checkboxes, selects, and short-text
  const semanticContainers = Array.from(document.querySelectorAll(
    'fieldset, [role="radiogroup"], [role="group"], [role="listitem"], .Qr7Oae, [class*="question" i]'
  )).filter(visible);
  semanticContainers.sort((a, b) => getDepth(b) - getDepth(a));

  for (const container of semanticContainers) {
    const radios = Array.from(container.querySelectorAll('[role="radio"], input[type="radio"]'))
      .filter((c) => !consumed.has(c) && visible(c));
    if (radios.length >= 2) { addGroup(container, radios, "radio"); continue; }

    const checkboxes = Array.from(container.querySelectorAll('[role="checkbox"], input[type="checkbox"]'))
      .filter((c) => !consumed.has(c) && visible(c));
    if (checkboxes.length >= 2) { addGroup(container, checkboxes, "checkbox"); continue; }

    const selects = Array.from(container.querySelectorAll("select"))
      .filter((c) => !consumed.has(c) && visible(c) && c.options.length >= 2);
    if (selects.length === 1) { addGroup(container, selects, "select"); continue; }

    const textInputs = Array.from(container.querySelectorAll('input[type="text"], input[type="number"], textarea'))
      .filter((c) => !consumed.has(c) && visible(c) && !c.readOnly && !c.disabled);
    if (textInputs.length === 1 && !container.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], select')) {
      addGroup(container, textInputs, "text");
    }
  }

  // 3. Fallback for standalone custom radios/checkboxes
  for (const [role, type] of [['[role="radio"]', "radio"], ['[role="checkbox"]', "checkbox"]]) {
    for (const ctrl of Array.from(document.querySelectorAll(role)).filter(visible)) {
      if (consumed.has(ctrl)) continue;
      let ancestor = ctrl.parentElement;
      for (let depth = 0; ancestor && depth < 10; depth += 1, ancestor = ancestor.parentElement) {
        const controls = Array.from(ancestor.querySelectorAll(role)).filter((c) => !consumed.has(c) && visible(c));
        if (controls.length >= 2) {
          addGroup(ancestor, controls, type);
          break;
        }
      }
    }
  }

  const token = crypto.randomUUID();
  const targets = new Map();
  const questionRoots = new Map();

  const readChoice = (control) => {
    let text = getAccessibleText(control);
    if (!text && control.matches('input[type="radio"], input[type="checkbox"]')) {
      text = Array.from(control.labels || []).map(getText).join(" ");
    }
    if (!text) text = getText(control.parentElement);
    if (!text) text = getText(control);
    return text.slice(0, 1000);
  };

  const questions = groups.map(({ root, controls, type }, questionIndex) => {
    const qId = `q${questionIndex}`;
    let choices = [];

    if (type === "select") {
      const selectEl = controls[0];
      const options = Array.from(selectEl.options)
        .filter((opt) => opt.value !== "" && !/^(select|choose|--)/i.test(opt.text.trim()));
      choices = options.map((opt, choiceIndex) => {
        const targetId = `${token}-${questionIndex}-${choiceIndex}`;
        return { targetId, text: opt.text.replace(/\s+/g, " ").trim().slice(0, 1000) };
      });
      const prompt = getQuestionText(root, controls, [], getText, getAccessibleText);
      const isCurrent = () => selectEl.isConnected && getQuestionText(root, controls, [], getText, getAccessibleText) === prompt;
      choices.forEach((choice) => targets.set(choice.targetId, { control: selectEl, isCurrent, type }));
      questionRoots.set(qId, root);
      return { id: qId, type, prompt: prompt.slice(0, 3000), choices, imageData: captureQuestionImage(root) };
    }

    if (type === "text") {
      const inputEl = controls[0];
      const targetId = `${token}-${questionIndex}-0`;
      const prompt = getQuestionText(root, controls, [], getText, getAccessibleText);
      const isCurrent = () => inputEl.isConnected && getQuestionText(root, controls, [], getText, getAccessibleText) === prompt;
      targets.set(targetId, { control: inputEl, isCurrent, type });
      questionRoots.set(qId, root);
      return { id: qId, type, targetId, prompt: prompt.slice(0, 3000), choices: [], imageData: captureQuestionImage(root) };
    }

    choices = controls.map((control, choiceIndex) => ({
      targetId: `${token}-${questionIndex}-${choiceIndex}`,
      text: readChoice(control)
    }));
    const prompt = getQuestionText(root, controls, choices.map((c) => c.text), getText, getAccessibleText);
    const isCurrent = () => controls.every((control, index) => control.isConnected && readChoice(control) === choices[index].text) &&
      getQuestionText(root, controls, choices.map((c) => c.text), getText, getAccessibleText) === prompt;
    choices.forEach((choice, index) => targets.set(choice.targetId, { control: controls[index], isCurrent, type }));
    questionRoots.set(qId, root);
    return {
      id: qId,
      type,
      prompt: prompt.slice(0, 3000),
      choices,
      imageData: captureQuestionImage(root)
    };
  }).filter((question) => {
    if (!question.prompt) return false;
    if (question.type === "text") return true;
    return question.choices.length >= 2 && question.choices.every((choice) => choice.text);
  });

  window.__formStudyScan = { token, targets, questionRoots };
  return questions;

  function findQuestionRoot(controls) {
    const selectors = 'fieldset, [role="radiogroup"], [role="group"], [role="listitem"], .Qr7Oae, [class*="question" i]';
    let node = controls[0];
    while (node && node !== document.body) {
      if (node.matches?.(selectors) && controls.every((control) => node.contains(control))) return node;
      node = node.parentElement;
    }
    return lowestCommonAncestor(controls);
  }

  function lowestCommonAncestor(elements) {
    if (!elements.length) return null;
    let node = elements[0];
    while (node && !elements.every((element) => node.contains(element))) node = node.parentElement;
    return node;
  }

  function getDepth(element) {
    let depth = 0;
    while (element) { depth += 1; element = element.parentElement; }
    return depth;
  }

  function getQuestionText(root, controls, choiceTexts, text, accessibleText) {
    for (let node = root, depth = 0; node && depth < 3; node = node.parentElement, depth += 1) {
      const accessible = accessibleText(node);
      if (accessible) return accessible;
    }
    const heading = root?.querySelector('legend, h1, h2, h3, h4, h5, h6, [role="heading"], .M7eMe');
    if (heading && !controls.some((control) => heading.contains(control))) return text(heading);

    const lines = (root?.innerText || "").split(/\n+/).map((line) => line.trim()).filter(Boolean);
    const normalizedChoices = new Set(choiceTexts.map((value) => value.toLocaleLowerCase().replace(/\s+/g, " ").trim()));
    const promptLines = lines.filter((line) => {
      const normalized = line.toLocaleLowerCase().replace(/\s+/g, " ").trim();
      return !normalizedChoices.has(normalized) && !/^required\s*\*?$/i.test(line) && !/^\*$/.test(line);
    });
    if (promptLines.length) return promptLines.slice(0, 3).join(" ");

    const firstControl = controls[0];
    const preceding = firstControl?.parentElement?.previousElementSibling;
    return text(preceding);
  }
}
