(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; } return h; };
  const c = document.getElementById("promptConfig_processFlow");
  const ed = c.querySelector(".ql-editor");
  const w = c.parentElement;
  const fk = Object.keys(w).find((k) => k.startsWith("__reactFiber"));
  const node = () => { let m = w[fk]; while (m && !(m.memoizedProps && typeof m.memoizedProps.onChange === "function" && m.memoizedProps.value !== undefined)) m = m.return; return m; };
  const val = () => node().memoizedProps.value;
  const counter = () => (c.closest(".ant-form-item").textContent.match(/(\d+)\s*\/\s*(\d+)/) || [])[0];
  const snap = () => ({ len: val().length, hash: hash(val()), counter: counter(), chips: ed.querySelectorAll(".varItem").length, domHash: hash(ed.innerHTML), marker: val().includes("MARKER_") || ed.innerHTML.includes("MARKER_") });
  const fire = () => ed.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "x" }));
  const res = {};
  res.before = snap();
  const v0 = val();
  const html0 = ed.innerHTML;

  // A: append plain paragraph via DOM
  ed.insertAdjacentHTML("beforeend", "<p>MARKER_A</p>");
  fire();
  await sleep(250);
  res.A = { ...snap(), tail: JSON.stringify(val().slice(-30)) };

  // restore A via DOM removal
  ed.lastElementChild.remove();
  fire();
  await sleep(250);
  res.A_restore = { ...snap(), equalsV0: val() === v0, domEquals: ed.innerHTML === html0 };
  if (val() !== v0) { node().memoizedProps.onChange(v0); await sleep(250); res.A_forceForm = { ...snap(), equalsV0: val() === v0 }; }

  // B: append paragraph containing a variable chip via DOM
  const chip = "<span class=\"varItem\" data-id=\"13778\" contenteditable=\"false\" style=\"color: var(--active-color);\" title=\"门店名称\"> <span contenteditable=\"false\">{{门店名称}}</span> </span>";
  ed.insertAdjacentHTML("beforeend", "<p>MARKER_B" + chip + "END</p>");
  fire();
  await sleep(250);
  res.B = { ...snap(), tail: JSON.stringify(val().slice(-40)), tokenOk: val().includes("﻿${13778}﻿") };

  // restore B via DOM removal
  ed.lastElementChild.remove();
  fire();
  await sleep(250);
  res.B_restore = { ...snap(), equalsV0: val() === v0, domEquals: ed.innerHTML === html0 };
  if (val() !== v0) { node().memoizedProps.onChange(v0); await sleep(250); res.B_forceForm = { ...snap(), equalsV0: val() === v0 }; }
  if (ed.innerHTML !== html0) { ed.innerHTML = html0; fire(); await sleep(250); res.B_forceDom = { ...snap(), equalsV0: val() === v0, domEquals: ed.innerHTML === html0 }; if (val() !== v0) { node().memoizedProps.onChange(v0); await sleep(250); res.B_forceForm2 = { ...snap(), equalsV0: val() === v0 }; } }

  // T: plain textarea path (场景知识)
  const ta = document.getElementById("promptConfig_knowledge");
  const t0 = ta.value;
  const tCounter = () => (ta.closest(".ant-form-item").textContent.match(/(\d+)\s*\/\s*(\d+)/) || [])[0];
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  res.T_before = { len: t0.length, hash: hash(t0), counter: tCounter() };
  setter.call(ta, t0 + "\nMARKER_T");
  ta.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "x" }));
  await sleep(250);
  res.T_after = { len: ta.value.length, counter: tCounter(), marker: ta.value.includes("MARKER_T") };
  setter.call(ta, t0);
  ta.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "x" }));
  await sleep(250);
  res.T_restore = { len: ta.value.length, hash: hash(ta.value), equals: ta.value === t0, counter: tCounter() };

  res.final = snap();
  return JSON.stringify(res, null, 1);
})()
