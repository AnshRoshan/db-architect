"use strict";

/* This interactive preview reads one fixed, fictional graph from the page.
   The actual app is separate. No provider, database, query, SQL generation,
   network requests, storage, or user data are involved. */
const workbench = document.querySelector(".product-workbench");
if (workbench) {
  const entityNodes = [...workbench.querySelectorAll("[data-wb-node]")];
  const entities = new Map(entityNodes.map(node => [node.dataset.wbNode,
    [...node.querySelectorAll("[data-field-name]")].map(field => ({
      name: field.dataset.fieldName,
      type: field.dataset.fieldType,
      key: field.dataset.fieldKey,
    })),
  ]));
  const links = [...workbench.querySelectorAll("[data-link-kind]")].map(element => ({
    element,
    from: element.dataset.linkFrom,
    to: element.dataset.linkTo,
    fromField: element.dataset.linkFromField,
    toField: element.dataset.linkToField,
    kind: element.dataset.linkKind,
  }));
  const declared = links.filter(edge => edge.kind === "declared");
  const inferred = links.filter(edge => edge.kind === "inferred");
  const tabs = [...workbench.querySelectorAll("[data-wb-tab]")];
  const selections = [...workbench.querySelectorAll("[data-wb-select]")];
  const directions = [...workbench.querySelectorAll("[data-wb-direction]")];
  const picker = workbench.querySelector("#wb-entity-select");
  const get = id => workbench.querySelector("#" + id);
  const set = (id, value) => { get(id).textContent = value; };
  const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };

  let selected = "sales.orders";
  let direction = "incoming";
  const captions = new Map([
    ["schema", ["Explore the model before changing it.", "Choose a table, follow its declared relationships, then inspect a hypothetical change."]],
    ["impact", ["Trace definitions, not runtime effects.", "Inspect declared reachability and reverse dependents. Inferred mappings remain separate."]],
    ["review", ["Take a proposal to a human review.", "Compare a fictional schema rename and its captured neighborhood. Nothing is applied."]],
  ]);

  // One shortest path per reached entity; preserve each actual edge's
  // referring → referenced direction even when traversing reverse dependents.
  // The preview can only traverse the four fixed captured entities on this
  // page. Inferred mappings never participate in traversal.
  function reached(root, mode) {
    const found = new Set([root]);
    const queue = [{ current: root, nodes: [root], edges: [] }];
    const paths = [];
    for (let step = 0; step < queue.length && step < entities.size; step++) {
      const route = queue[step];
      for (const link of declared) {
        const incoming = mode === "incoming";
        if ((incoming ? link.to : link.from) !== route.current) continue;
        const next = incoming ? link.from : link.to;
        if (!entities.has(next) || found.has(next)) continue;
        found.add(next);
        const path = {
          current: next,
          nodes: incoming ? [next, ...route.nodes] : [...route.nodes, next],
          edges: incoming ? [link, ...route.edges] : [...route.edges, link],
        };
        queue.push(path);
        paths.push(path);
      }
    }
    return paths;
  }

  function mapping(edge) {
    return edge.from + "." + edge.fromField + " → " + edge.to + "." + edge.toField;
  }

  function count(id, value) {
    get(id).replaceChildren(document.createTextNode(String(value)), make("span", "", " reached"));
  }

  function renderImpact() {
    const incoming = reached(selected, "incoming");
    const outgoing = reached(selected, "outgoing");
    const paths = direction === "incoming" ? incoming : outgoing;
    const nearbyInferred = inferred.filter(edge => edge.from === selected || edge.to === selected);
    set("wb-impact-name", selected);
    count("wb-incoming", incoming.length);
    count("wb-outgoing", outgoing.length);
    set("wb-path-title", direction === "incoming" ? "Reverse dependents" : "Referenced entities");
    set("wb-path-count", paths.length + (paths.length === 1 ? " declared path" : " declared paths"));

    const list = get("wb-path-list");
    list.replaceChildren();
    if (!paths.length) {
      list.append(make("p", "wb-path-empty", "No reached entities in this fixed declared sample. This is not proof that a real datastore has no dependencies."));
    } else {
      for (const path of paths) {
        const row = make("div", "wb-path-row");
        row.dataset.kind = path.edges.length > 1 ? "transitive" : "direct";
        const chain = make("div", "wb-path-chain");
        path.nodes.forEach((name, i) => {
          if (i) chain.append(make("i", "", "→"));
          chain.append(make(name === selected ? "b" : "span", "", name));
        });
        row.append(chain);
        for (const link of path.edges) {
          row.append(make("span", "wb-path-field", link.fromField + " → " + link.toField + " · declared"));
        }
        list.append(row);
      }
    }

    set("wb-impact-inferred", nearbyInferred.length
      ? nearbyInferred.map(mapping).join("; ") + " · not traversed"
      : "No inferred mapping touches this table in the fixed sample.");
    set("wb-review-name", selected + ".id");
    set("wb-review-incoming", incoming.length);
    set("wb-review-outgoing", outgoing.length);
    set("wb-review-inferred", nearbyInferred.length);
  }

  function chooseEntity(id) {
    if (!entities.has(id)) return;
    selected = id;
    for (const button of selections) {
      button.setAttribute("aria-pressed", String(button.dataset.wbSelect === selected));
    }
    picker.value = selected;
    for (const edge of links) {
      edge.element.classList.toggle("is-related", edge.from === selected || edge.to === selected);
    }
    set("wb-selected-name", selected);
    const fields = get("wb-selected-fields");
    fields.replaceChildren();
    for (const field of entities.get(selected)) {
      const chip = make("span");
      if (field.key) chip.append(make("b", "", field.key), document.createTextNode(" "));
      chip.append(document.createTextNode(field.name + " "), make("small", "", field.type));
      fields.append(chip);
    }
    renderImpact();
    set("wb-selection-status", "Selected " + selected + ". "
      + reached(selected, "incoming").length + " reverse reached; "
      + reached(selected, "outgoing").length + " referenced.");
  }

  function chooseDirection(next) {
    if (next !== "incoming" && next !== "outgoing") return;
    direction = next;
    directions.forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.wbDirection === direction));
    });
    renderImpact();
  }

  function chooseStage(stage, focus = false) {
    if (!captions.has(stage)) return;
    workbench.dataset.stage = stage;
    for (const tab of tabs) {
      const active = tab.dataset.wbTab === stage;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      get(tab.getAttribute("aria-controls")).hidden = !active;
      if (active && focus) tab.focus();
    }
    const [title, copy] = captions.get(stage);
    set("wb-caption-title", title);
    set("wb-caption-copy", copy);
  }

  workbench.classList.add("is-interactive");
  for (const control of workbench.querySelectorAll("button[disabled], select[disabled]")) {
    control.disabled = false;
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => chooseStage(tab.dataset.wbTab));
    tab.addEventListener("keydown", event => {
      const destinations = {
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      };
      if (!Object.hasOwn(destinations, event.key)) return;
      event.preventDefault();
      chooseStage(tabs[destinations[event.key]].dataset.wbTab, true);
    });
  });
  selections.forEach(button => button.addEventListener("click", () => chooseEntity(button.dataset.wbSelect)));
  picker.addEventListener("change", () => chooseEntity(picker.value));
  directions.forEach(button => button.addEventListener("click", () => chooseDirection(button.dataset.wbDirection)));
  for (const button of workbench.querySelectorAll("[data-wb-go]")) {
    button.addEventListener("click", () => chooseStage(button.dataset.wbGo, true));
  }
  chooseEntity(selected);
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
