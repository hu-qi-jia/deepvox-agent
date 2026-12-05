(() => {
  const c = document.getElementById("promptConfig_processFlow");
  const ed = c && c.querySelector(".ql-editor");
  const ta = document.getElementById("promptConfig_knowledge");
  const w = c && c.parentElement;
  const fk = w && Object.keys(w).find((k) => k.startsWith("__reactFiber"));
  let m = fk ? w[fk] : null;
  while (m && !(m.memoizedProps && typeof m.memoizedProps.onChange === "function" && m.memoizedProps.value !== undefined)) m = m.return;
  const v = m ? m.memoizedProps.value : null;
  const chips = ed ? [...ed.querySelectorAll(".varItem")] : [];
  const cnt = (el) => (el.closest(".ant-form-item").textContent.match(/(\d+)\s*\/\s*(\d+)/) || [])[0];
  return JSON.stringify({
    url: location.href,
    hasFlow: !!c,
    hasKnowledge: !!ta,
    flowCounter: c ? cnt(c) : null,
    flowValueLen: v ? v.length : null,
    flowCount: v ? v.replace(/\$\{-?\d+\}/g, "X").length : null,
    chips: chips.length,
    chipSample: chips.slice(0, 2).map((s) => s.getAttribute("data-id") + "|" + s.getAttribute("title") + "|" + s.textContent.trim()),
    paragraphs: ed ? ed.children.length : null,
    knowledgeLen: ta ? ta.value.length : null,
    knowledgeCounter: ta ? cnt(ta) : null,
    marker: (ed && ed.innerHTML.includes("MARKER_")) || (ta && ta.value.includes("MARKER_")),
  });
})()
