(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const c = document.getElementById("promptConfig_processFlow");
  const ed = c.querySelector(".ql-editor");
  const w = c.parentElement;
  const fk = Object.keys(w).find((k) => k.startsWith("__reactFiber"));
  const getProps = () => { let m = w[fk]; while (m && !(m.memoizedProps && typeof m.memoizedProps.onChange === "function" && m.memoizedProps.value !== undefined)) m = m.return; return m.memoizedProps; };
  const counter = () => (c.closest(".ant-form-item").textContent.match(/(\d+)\s*\/\s*(\d+)/) || [])[0];
  const countText = (s) => s.replace(/\$\{-?\d+\}/g, "X").length;
  const v = getProps().value;
  const fixed = v.replace(/﻿﻿(\$\{-?\d+\})﻿﻿/g, "﻿$1﻿");
  const before = { len: v.length, count: countText(v), counter: counter() };
  getProps().onChange({ target: { value: fixed } });
  await sleep(600);
  const now = getProps().value;
  const chips = [...ed.querySelectorAll(".varItem")];
  const res = {
    before,
    expected: { len: fixed.length, count: countText(fixed) },
    after: {
      len: now.length, equalsFixed: now === fixed, count: countText(now), counter: counter(),
      chipCount: chips.length,
      chips: chips.map((s) => s.getAttribute("data-id") + "|" + s.getAttribute("title") + "|" + s.textContent.trim()).slice(0, 3),
      marker: ed.innerHTML.includes("MARKER_"),
      tail: JSON.stringify(now.slice(-30)),
      guardPattern: (() => { const i = now.indexOf("13778"); return [...now.slice(i - 4, i + 12)].map((ch) => "U+" + ch.codePointAt(0).toString(16).toUpperCase()).join(" "); })(),
      paragraphs: ed.children.length,
    },
  };
  return JSON.stringify(res, null, 1);
})()
