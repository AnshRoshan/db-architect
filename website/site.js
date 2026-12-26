"use strict";

const stages = {
  capture: {
    title: "Capture the shape, not the rows.",
    copy: "Import or inspect relational schemas, document shapes and key patterns from approved sources. Preserve captured structure and declared relationships, not rows.",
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
  buttons.forEach((button, index) => {
    button.disabled = false;
    button.addEventListener("click", () => select(button.dataset.stageChoice));
    button.addEventListener("keydown", event => {
      const positions = {
        ArrowLeft: (index + buttons.length - 1) % buttons.length,
        ArrowRight: (index + 1) % buttons.length,
        Home: 0,
        End: buttons.length - 1,
      };
      if (!Object.hasOwn(positions, event.key)) return;
      event.preventDefault();
      const next = buttons[positions[event.key]];
      select(next.dataset.stageChoice);
      next.focus();
    });
  });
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
