"use strict";

const stages = {
  capture: {
    title: "Capture the shape, not the rows.",
    copy: "Import schemas or inspect approved read-only sources. Preserve the structures and declared relationships that matter.",
  },
  model: {
    title: "Connect the shape of the whole system.",
    copy: "Organize captured versions, namespaces, entities, datastore roles and declared flows in one canonical model.",
  },
  review: {
    title: "Produce evidence worth reviewing.",
    copy: "Inspect deterministic findings and review migration or transformation plans. The illustration does not execute a database operation.",
  },
};
const figure = document.querySelector(".architecture-figure");
if (figure) {
  figure.classList.add("is-interactive");
  const art = figure.querySelector(".model-plane");
  const buttons = [...figure.querySelectorAll("[data-stage-choice]")];
  const title = figure.querySelector("#stage-title");
  const copy = figure.querySelector("#stage-copy");
  function select(stage) {
    if (!Object.hasOwn(stages, stage)) return;
    figure.dataset.stage = stage;
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.stageChoice === stage));
    title.textContent = stages[stage].title;
    copy.textContent = stages[stage].copy;
  }
  buttons.forEach(button => button.addEventListener("click", () => select(button.dataset.stageChoice)));
  // Small physical tilt on pointer-capable screens. It is decorative, local,
  // and completely disabled under reduced motion or coarse-pointer settings.
  const motion = matchMedia("(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)");
  function reset() {
    art.style.removeProperty("--rx");
    art.style.removeProperty("--ry");
  }
  art.addEventListener("pointermove", event => {
    if (!motion.matches) return;
    const rect = art.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(-.5, Math.min(.5, (event.clientX - rect.left) / rect.width - .5));
    const y = Math.max(-.5, Math.min(.5, (event.clientY - rect.top) / rect.height - .5));
    art.style.setProperty("--rx", (-y * 4).toFixed(2) + "deg");
    art.style.setProperty("--ry", (x * 5).toFixed(2) + "deg");
  });
  art.addEventListener("pointerleave", reset);
  motion.addEventListener("change", reset);
}

for (const details of document.querySelectorAll(".mobile-nav")) {
  details.addEventListener("keydown", event => {
    if (event.key === "Escape" && details.open) {
      details.open = false;
      details.querySelector("summary").focus();
    }
  });
  document.addEventListener("click", event => {
    if (details.open && !details.contains(event.target)) details.open = false;
  });
}

for (const button of document.querySelectorAll("[data-copy]")) {
  const code = document.getElementById(button.dataset.copy);
  let timer;
  button.addEventListener("click", async () => {
    if (!code) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(code.textContent.trim());
      copied = true;
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selected = window.getSelection();
      selected.removeAllRanges();
      selected.addRange(range);
    }
    button.textContent = copied ? "Copied" : "Selected";
    button.setAttribute("aria-label", copied ? "Commands copied" : "Commands selected; copy manually");
    clearTimeout(timer);
    timer = setTimeout(() => {
      button.textContent = "Copy";
      button.setAttribute("aria-label", "Copy local installation commands");
    }, 1600);
  });
}
