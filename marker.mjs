// Serialized into the page's extension-isolated world. No answer is clicked or typed.
export function manageStudyMarks(action, items = []) {
  if (action === 'jump-next') {
    const roots = window.__formStudyScan?.questionRoots;
    if (!roots) return { jumped: false };
    const viewportTop = window.scrollY;
    const candidates = (Array.isArray(items) ? items : [])
      .map(qId => roots.get(qId))
      .filter(el => el && el.isConnected)
      .map(el => ({ el, top: el.getBoundingClientRect().top + viewportTop }))
      .sort((a, b) => a.top - b.top);
    if (!candidates.length) return { jumped: false };
    const nextEl = candidates.find(c => c.top > viewportTop + 80)?.el || candidates[0].el;
    nextEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return { jumped: true };
  }

  const state = window.__formStudyMarks;
  if (['state', 'toggle', 'show'].includes(action)) state?.update?.();
  if (action === 'state') return { count: state?.marks.length || 0, visible: state?.visible !== false };
  if (action === 'toggle' || action === 'show') {
    if (!state?.marks.length) return { count: 0, visible: true };
    state.visible = action === 'show' || !state.visible;
    state.host.style.display = state.visible ? 'block' : 'none';
    return { count: state.marks.length, visible: state.visible };
  }
  state?.dispose();
  delete window.__formStudyMarks;
  // Clean up overlays from earlier installed versions, too.
  document.querySelectorAll('#form-answer-marker-overlay, #form-answer-marker-style, .form-answer-marker-dot, .form-answer-marker-arc, #form-study-highlights').forEach(node => node.remove());
  if (window.__formAnswerMarkerUpdate) {
    window.removeEventListener('scroll', window.__formAnswerMarkerUpdate, true);
    window.removeEventListener('resize', window.__formAnswerMarkerUpdate);
    delete window.__formAnswerMarkerUpdate;
  }
  if (action === 'clear' || !items.length) return { count: 0, visible: true };
  const targets = window.__formStudyScan?.targets;
  if (!targets) return { count: 0, visible: true };

  const host = document.createElement('div');
  host.id = 'form-study-highlights';
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;';
  const shadow = host.attachShadow({ mode: 'open' });
  const next = { host, marks: [], visible: true, dispose: null };
  const seenTargets = new Set();
  const targetIds = items.map(item => (typeof item === 'string' ? item : item?.targetId)).filter(Boolean);

  for (const id of targetIds) {
    if (seenTargets.has(id)) continue;
    const target = targets.get(id);
    if (!target?.control.isConnected || !target.isCurrent()) continue;
    seenTargets.add(id);

    const arc = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    arc.classList.add("form-answer-marker-arc");
    arc.setAttribute("viewBox", "0 0 100 25");
    arc.setAttribute("aria-hidden", "true");
    arc.style.cssText = "position:fixed;z-index:2147483647;overflow:visible;pointer-events:none;transform:translate(-50%,-50%)";
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M 3 7 Q 50 24 97 7");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "#287a3d");
    path.setAttribute("stroke-width", "10");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("opacity", "0.86");
    arc.appendChild(path);
    shadow.appendChild(arc);
    next.marks.push({ ...target, arc });
  }

  if (!next.marks.length) return { count: 0, visible: true };
  document.documentElement.appendChild(host);
  let frame = 0;
  const getRow = control => control.labels?.[0] || control.closest('label') || control;
  const update = () => {
    frame = 0;
    next.marks = next.marks.filter(mark => {
      if (!mark.control.isConnected || !mark.isCurrent()) { mark.arc.remove(); return false; }
      const { control, arc } = mark;
      let target = control;
      if (!control.matches('input[type="radio"], input[type="checkbox"], select, input[type="text"], input[type="number"], textarea')) {
        target = control.querySelector('.docssharedWizToggleLabeledControlCircle, [class*="ToggleLabeledControlCircle"]');
        if (!target) {
          const candidates = Array.from(control.querySelectorAll("div, span"))
            .map((element) => ({ element, rect: element.getBoundingClientRect() }))
            .filter(({ rect }) => rect.width >= 14 && rect.width <= 32 && rect.height >= 14 && rect.height <= 32)
            .sort((a, b) => {
              const aCircle = /circle|radio|control/i.test(String(a.element.className)) ? 0 : 1;
              const bCircle = /circle|radio|control/i.test(String(b.element.className)) ? 0 : 1;
              return aCircle - bCircle || a.rect.width * a.rect.height - b.rect.width * b.rect.height;
            });
          target = candidates[0]?.element || control;
        }
      }
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) {
        arc.style.display = "none";
        return true;
      }
      const isBoxControl = control.matches('select, input[type="text"], input[type="number"], textarea');
      const rowFallback = !isBoxControl && target === control && !control.matches('input[type="radio"], input[type="checkbox"]') && rect.width > 60;
      const diameter = rowFallback ? Math.min(18, rect.height) : isBoxControl ? 20 : Math.min(rect.width, rect.height);
      arc.style.display = "block";
      arc.style.width = `${Math.max(8, diameter * 0.56)}px`;
      arc.style.height = `${Math.max(3, diameter * 0.14)}px`;
      arc.style.left = `${rowFallback ? rect.left + 20 : isBoxControl ? rect.left + 16 : rect.left + rect.width / 2}px`;
      arc.style.top = `${rowFallback ? rect.top + rect.height / 2 + diameter * 0.43 : isBoxControl ? rect.bottom - 2 : rect.top + rect.height * 0.93}px`;
      return true;
    });
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
  const resize = new ResizeObserver(schedule);
  next.marks.forEach(mark => resize.observe(getRow(mark.control)));
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  next.dispose = () => {
    observer.disconnect(); resize.disconnect(); cancelAnimationFrame(frame);
    window.removeEventListener('scroll', schedule, true); window.removeEventListener('resize', schedule); host.remove();
  };
  window.__formStudyMarks = next;
  next.update = update;
  update();
  return { count: next.marks.length, visible: true };
}
