(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const c = document.getElementById("promptConfig_processFlow");
  const ed = c.querySelector(".ql-editor");
  const w = c.parentElement;
  const fk = Object.keys(w).find((k) => k.startsWith("__reactFiber"));
  const getProps = () => { let m = w[fk]; while (m && !(m.memoizedProps && typeof m.memoizedProps.onChange === "function" && m.memoizedProps.value !== undefined)) m = m.return; return m.memoizedProps; };
  const counter = () => (c.closest(".ant-form-item").textContent.match(/(\d+)\s*\/\s*(\d+)/) || [])[0];
  const countText = (s) => s.replace(/\$\{-?\d+\}/g, "X").length;
  const domToValue = (root) => [...root.children].map((p) => [...p.childNodes].map((n) => n.nodeType === 3 ? n.textContent : n.classList && n.classList.contains("varItem") ? "﻿${" + n.getAttribute("data-id") + "}﻿" : n.textContent).join("")).join("\n");
  const valueToNodes = (text) => text.split("\n").map((line) => { const p = document.createElement("p"); const parts = line.split(/(\$\{-?\d+\})/g); parts.forEach((part) => { const m = part.match(/^\$\{(-?\d+)\}$/); if (m) { const s = document.createElement("span"); s.className = "varItem"; s.setAttribute("data-id", m[1]); s.setAttribute("contenteditable", "false"); s.setAttribute("title", "X"); s.style.color = "var(--active-color)"; const inner = document.createElement("span"); inner.setAttribute("contenteditable", "false"); inner.textContent = "{{X}}"; s.appendChild(document.createTextNode(" ")); s.appendChild(inner); s.appendChild(document.createTextNode(" ")); p.appendChild(s); } else if (part) { p.appendChild(document.createTextNode(part)); } }); return p; });
  const fire = () => ed.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "x" }));
  const snap = () => ({ domLen: domToValue(ed).length, counter: counter(), chips: ed.querySelectorAll(".varItem").length, marker: ed.innerHTML.includes("MARKER_") });
  const res = {};
  const html0 = ed.innerHTML;
  const v0 = domToValue(ed);
  res.before = { ...snap(), v0len: v0.length, count: countText(v0), fiberValueLen: getProps().value.length, fiberEqualsDom: getProps().value === v0 };

  // 1) fiber path: call the form onChange with an event-like object
  getProps().onChange({ target: { value: v0 + "\nMARKER_C" } });
  await sleep(400);
  res.fiberWrite = { ...snap(), tail: JSON.stringify(domToValue(ed).slice(-24)), fiberNow: getProps().value === v0 + "\nMARKER_C", fiberLen: getProps().value.length };
  getProps().onChange({ target: { value: v0 } });
  await sleep(400);
  res.fiberRestore = { ...snap(), domEqualsV0: domToValue(ed) === v0, htmlEquals: ed.innerHTML === html0, fiberEquals: getProps().value === v0 };

  // 2) DOM full replace path
  ed.replaceChildren(...valueToNodes(v0 + "\nMARKER_D"));
  fire();
  await sleep(400);
  res.domReplace = { ...snap(), tail: JSON.stringify(domToValue(ed).slice(-24)), expectedCount: countText(v0 + "\nMARKER_D") };
  ed.replaceChildren(...valueToNodes(v0));
  fire();
  await sleep(400);
  res.domRestore = { ...snap(), domEqualsV0: domToValue(ed) === v0, htmlEquals: ed.innerHTML === html0 };

  // 3) make sure the page is back to the original state
  if (domToValue(ed) !== v0 || counter() !== countText(v0) + "/4000") {
    getProps().onChange({ target: { value: v0 } });
    await sleep(400);
    res.force = { ...snap(), domEqualsV0: domToValue(ed) === v0, htmlEquals: ed.innerHTML === html0 };
  }
  res.final = { ...snap(), domEqualsV0: domToValue(ed) === v0, htmlEquals: ed.innerHTML === html0, chipTitles: [...ed.querySelectorAll(".varItem")].map((s) => s.getAttribute("title") + "|" + s.textContent.trim()).slice(0, 3) };
  return JSON.stringify(res, null, 1);
})()
