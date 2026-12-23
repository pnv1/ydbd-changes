const diffElement = document.querySelector("#diff");
const descriptionToggle = document.querySelector("#description-toggle");
const proposalSummary = document.querySelector("#proposal-summary");
const proposalButtons = [...document.querySelectorAll("[data-proposal]")];
const targetHeading = document.querySelector("#target-heading");
const quarterControls = document.querySelector("#quarter-controls");
const targetLegend = document.querySelector("#target-legend");
const modeHashes = { "near-term": "#plan-2026q4", target: "#target" };

function modeFromLocation() {
  return Object.keys(modeHashes).find(mode => modeHashes[mode] === window.location.hash) ?? "target";
}

let proposal;
let currentState;
let commandNotes = {};
let commandHelp = {};
let trackerLinks = {};
let embeddedClient;
let activeMode = modeFromLocation();
const proposals = new Map();
const collapsedPaths = new Set(["before:admin console", "after:client", "after:tools admin console"]);
const expandedComments = new Set();

function escapeHtml(value = "") {
  return String(value).replace(/[&<>'"]/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;"
  })[character]);
}

function formatComment(value = "") {
  return escapeHtml(value).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
}

function cloneTree(nodes) {
  return nodes.map(node => ({
    ...node,
    children: node.children ? cloneTree(node.children) : []
  }));
}

function fullPath(parentPath, name) {
  return [parentPath, name].filter(Boolean).join(" ");
}

function exactChange(path) {
  return proposal.changes.find(change => change.path === path);
}

function inheritedChange(path) {
  const treeActions = new Set(["remove-tree", "hide-tree", "deprecate-tree", "question", "move"]);
  return proposal.changes
    .filter(change => treeActions.has(change.action) && path.startsWith(`${change.path} `))
    .sort((left, right) => right.path.length - left.path.length)[0];
}

function markTree(nodes, parentPath = "", includeProposal = true) {
  return nodes.map(node => {
    const path = fullPath(parentPath, node.name);
    return {
      ...node,
      path,
      sourcePath: node.sourcePath || path,
      change: includeProposal ? exactChange(path) || inheritedChange(path) : undefined,
      children: markTree(node.children || [], path, includeProposal)
    };
  });
}

function findNode(nodes, path) {
  for (const node of nodes) {
    if (node.path === path) return node;
    const found = findNode(node.children || [], path);
    if (found) return found;
  }
  return null;
}

function insertPath(nodes, segments, source, change, parentPath = "") {
  const [name, ...rest] = segments;
  let node = nodes.find(candidate => candidate.name === name);

  if (!node) {
    node = { name, description: "", aliases: [], children: [], synthetic: true };
    nodes.push(node);
  }

  node.path = fullPath(parentPath, name);
  if (rest.length) {
    insertPath(node.children, rest, source, change, node.path);
  } else {
    node.description = source?.description || "";
    node.aliases = source?.aliases || [];
    node.sourcePath = source?.sourcePath || source?.path || node.path;
    node.change = { ...change, target: true };
    node.children = cloneMovedChildren(source?.children || [], node.path, change);
    node.synthetic = true;
  }
}

function cloneMovedChildren(children, parentPath, change) {
  return children.map(child => {
    const path = fullPath(parentPath, child.name);
    return {
      ...child,
      path,
      sourcePath: child.sourcePath || child.path || path,
      change: { ...change, target: true },
      children: cloneMovedChildren(child.children || [], path, change)
    };
  });
}

function isRemoved(node) {
  const change = node.change;
  if (!change || change.decision !== "accepted") return false;
  return ["remove", "remove-tree", "hide", "hide-tree"].includes(change.action) ||
    (change.action === "move" && !change.target);
}

function hasVisibleTarget(node) {
  if (isRemoved(node)) return false;
  if (!node.children.length || node.runnable) return true;
  return node.synthetic || node.children.some(hasVisibleTarget);
}

function markSubtree(node, flag) {
  node[flag] = true;
  node.children.forEach(child => markSubtree(child, flag));
}

function buildTargetTree(currentTree, embeddedClient) {
  const target = markTree(cloneTree(currentTree));
  const pendingParents = proposal.changes.filter(change => change.action === "add" && change.decision !== "accepted");

  proposal.changes.filter(change => change.decision === "accepted").forEach(change => {
    const destination = change.targetPath || change.path;
    if (pendingParents.some(parent => destination.startsWith(parent.path + " "))) return;
    if (change.action === "move") {
      const source = findNode(currentTree, change.path);
      insertPath(target, change.targetPath.split(" "), source, change);
    } else if (change.action === "add") {
      if (change.path === embeddedClient?.path) {
        // Start from the full Q4 client, preserving all subtree changes and visibility.
        const [client] = cloneTree([embeddedClient]);
        client.change = { ...change, target: true };
        target.push(client);
      } else {
        insertPath(target, change.path.split(" "), null, change);
      }
    } else if (change.action === "modify" || change.action === "hide-tree") {
      // Target-only changes may retire branches inherited from the Q4 client.
      const node = findNode(target, change.path);
      if (node) node.change = { ...change, target: true };
    }
  });

  Object.entries(proposal.targetNodes || {}).forEach(([path, metadata]) => {
    const node = findNode(target, path);
    if (!node) return;
    if (metadata.description !== undefined) node.description = metadata.description;
    if (metadata.aliases !== undefined) node.aliases = metadata.aliases;
    if (metadata.subtreeSummary !== undefined) node.subtreeSummary = metadata.subtreeSummary;
    if (metadata.runnable) node.runnable = true;
    if (metadata.temporary) markSubtree(node, "temporary");
    if (metadata.relocatedChildren) node.children.forEach(child => markSubtree(child, "relocated"));
    if (metadata.childOrder) {
      const order = new Map(metadata.childOrder.map((name, index) => [name, index]));
      node.children.sort((left, right) =>
        (order.get(left.name) ?? Number.MAX_SAFE_INTEGER) -
        (order.get(right.name) ?? Number.MAX_SAFE_INTEGER)
      );
    }
  });

  if (proposal.rootOrder) {
    const order = new Map(proposal.rootOrder.map((name, index) => [name, index]));
    target.sort((left, right) =>
      (order.get(left.name) ?? Number.MAX_SAFE_INTEGER) -
      (order.get(right.name) ?? Number.MAX_SAFE_INTEGER)
    );
  }

  return target;
}

// The standalone snapshot is only used to build the proposed embedded client.
function prepareClient(snapshot, plan) {
  const root = {
    name: "client", path: "client", children: markTree(snapshot.commands, "client", false)
  };
  const after = cloneTree([root])[0];
  after.children = after.children.filter(node => !["update", "version"].includes(node.name));
  const config = findNode(after.children, "client config");
  if (config) config.children = config.children.filter(node => node.name !== "completion");

  after.description = "Run the embedded YDB CLI";

  const expanded = new Set(["client"]);
  for (const change of plan.changes) {
    let node = after;
    const segments = change.path.split(" ");
    for (const [index, name] of segments.entries()) {
      expanded.add(node.path);
      let child = node.children.find(item => item.name === name);
      if (!child) {
        if (change.kind !== "add") throw new Error(`client-plan.json: нет команды ${change.path}`);
        child = { name, path: fullPath(node.path, name), children: [], newInQuarter: true };
        node.children.push(child);
      } else if (index === segments.length - 1 && change.kind === "add" &&
                 findNode(root.children, child.path)) {
        throw new Error(`client-plan.json: команда ${change.path} уже есть в ydb`);
      }
      node = child;
    }
    node.change = { path: node.path, action: change.kind, reason: change.reason, decision: "accepted" };
    node.badge = change.label;
    node.detail = change.detail;
    if (change.aliases) node.aliases = change.aliases;
  }
  function setDefaults(node) {
    if (node.children.length && !expanded.has(node.path)) collapsedPaths.add(`after:${node.path}`);
    // Lead each group with its additions, preserving order among existing siblings.
    node.children.sort((a, b) => Number(!!b.newInQuarter) - Number(!!a.newInQuarter));
    node.children.forEach(setDefaults);
  }
  setDefaults(after);
  return after;
}

function comparisonTrees(current) {
  const before = markTree(current.commands);
  const after = buildTargetTree(before, embeddedClient);
  return { before, after };
}

function visibleChildren(node, target) {
  return (node.children || []).filter(child => !target || hasVisibleTarget(child));
}

function flatten(nodes, target, guides = [], root = false) {
  const result = [];
  const visibleNodes = nodes.filter(node => !target || hasVisibleTarget(node));

  visibleNodes.forEach((node, index) => {
    const isLast = index === visibleNodes.length - 1;
    const children = visibleChildren(node, target);
    const collapseKey = `${target ? "after" : "before"}:${node.path}`;
    const collapsed = collapsedPaths.has(collapseKey);
    result.push({
      ...node,
      guides,
      isLast,
      isRoot: root,
      childCount: children.length,
      collapsible: children.length > 0,
      collapseKey,
      collapsed
    });

    if (!collapsed && children.length) {
      result.push(...flatten(
        children,
        target,
        root ? [] : [...guides, !isLast]
      ));
    }
  });
  return result;
}

function withRoot(nodes) {
  return [{
    name: "ydbd",
    path: "ydbd",
    description: "YDB client/server binary",
    aliases: [],
    children: nodes,
    syntheticRoot: true
  }];
}

function rowType(node, side) {
  const action = node.change?.action;
  if (side === "after") {
    if (action === "modify") return "modified";
    if (node.synthetic || node.newInQuarter || ["add", "embed", "move"].includes(action)) return "added";
    return "same";
  }
  if (action === "move") return "hidden";
  if (["hide", "hide-tree"].includes(action)) return activeMode === "near-term" ? "removed" : "hidden";
  if (["remove", "remove-tree"].includes(action)) return "removed";
  if (activeMode !== "near-term" && ["deprecate", "deprecate-tree", "question"].includes(action)) return "deprecated";
  return "same";
}

function commentFor(node, side) {
  if (!node) return null;
  const context = commandNotes[node.sourcePath || node.path];
  const help = side === "after" && commandHelp[node.path];
  const moved = node.change?.action === "move";
  const added = ["add", "modify", "embed"].includes(node.change?.action);
  // Keep a single comment on the relevant side; moves carry their context
  // to the new path. Facts do not participate in tree visibility or coloring.
  if (side !== (moved || added ? "after" : "before")) return null;
  const ownChange = moved
    ? node.change.targetPath === node.path
    : node.change?.path === node.path;
  if (!context && !ownChange && !help) return null;

  return {
    ...(node.change || { action: "note" }),
    temporary: node.temporary,
    relocated: node.relocated,
    // A branch-level replacement is not necessarily a replacement for a leaf
    // (e.g. creating a lock cannot replace manual approval of an old request).
    replacement: ownChange || !context ? node.change?.replacement : undefined,
    context: (activeMode === "target" ? context?.targetText : undefined) ?? context?.text,
    links: context?.links || [],
    help,
    inheritedFrom: !ownChange ? node.change?.path : null
  };
}

function renderCommentLinks(links) {
  const items = links.flatMap(link => {
    // Notes are editable data, not HTML. Never turn arbitrary protocols into
    // clickable links (even if the label and URL were correctly escaped).
    try {
      const url = new URL(link.url);
      if (!["https:", "http:"].includes(url.protocol)) return [];
      return [`<li><a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label || url.href)}</a></li>`];
    } catch {
      return [];
    }
  });
  return items.length ? `<ul class="inline-comment-links">${items.join("")}</ul>` : "";
}

function renderTrackerLink(path) {
  const rawUrl = trackerLinks[path];
  if (typeof rawUrl !== "string") return "";
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.username || url.password) return "";
    return `<a class="inline-comment-ticket" href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">Тикет</a>`;
  } catch {
    return "";
  }
}

function commentKey(node, side) {
  return `${activeMode}:${side}:${node.path}`;
}

function renderCommentButton(node, side) {
  const comment = commentFor(node, side);
  if (!comment) return "";
  const key = commentKey(node, side);
  const expanded = expandedComments.has(key);
  const label = comment.help ? "Справка и примеры" : "Комментарий";
  return `<button class="comment-button" type="button" data-comment="${escapeHtml(key)}" title="${label}" aria-expanded="${expanded}" aria-label="${label}: ${escapeHtml(node.path)}"></button>`;
}

function renderHelp(help) {
  if (!help) return "";
  const target = activeMode === "target";
  const examples = (label, lines) => lines?.length
    ? `<h4>${label}</h4>${lines.map(line => `<pre><code>${escapeHtml(line)}</code></pre>`).join("")}` : "";
  const options = [...(help.options || []), ...(target ? help.targetOptions || [] : [])];
  const results = new Map([...(help.results || []), ...(target ? help.targetResults || [] : [])]
    .map(example => [example.command, example]));
  const commands = [...new Set([...(help.examples || []), ...(target ? help.targetExamples || [] : []), ...results.keys()])];
  const exampleOutput = (label, output) => output
    ? `<div class="help-output"><span>${label}</span><pre><code>${escapeHtml(output)}</code></pre></div>` : "";
  const commandExamples = commands.map(command => {
    const example = results.get(command);
    const stdout = exampleOutput("stdout", example?.stdout);
    const stderr = exampleOutput("stderr", example?.stderr);
    return `<div class="help-example"><pre><code>${escapeHtml(command)}</code></pre>${stdout}${stderr}</div>`;
  }).join("");
  const input = (help.files || []).map(file =>
    `<figure class="help-file"><figcaption><code>${escapeHtml(file.name)}</code></figcaption><pre><code>${escapeHtml(file.contents)}</code></pre></figure>`
  ).join("");
  return `<section class="command-help" aria-label="Предлагаемая справка">
    ${examples("Вызов", [target && help.targetUsage || help.usage])}
    ${options.length ? `<h4>Аргументы и опции</h4><ul>${options.map(line => `<li>${escapeHtml(line)}</li>`).join("")}</ul>` : ""}
    ${examples("Было", help.before)}
    ${commands.length ? `<h4>${help.before?.length ? "Предлагается" : "Примеры"}${[...results.values()].some(example => example.stdout || example.stderr) ? " · пример вывода" : ""}</h4>${commandExamples}` : ""}
    ${input || help.inputNote ? `<h4>Входные файлы</h4>${help.inputNote ? `<p class="help-input-note">${escapeHtml(help.inputNote)}</p>` : ""}${input}` : ""}
  </section>`;
}

function commentPresentation(comment, side) {
  if (side === "after" && comment.temporary) return { tone: "temporary", status: "Временное зеркало" };
  if (side === "after" && comment.relocated) return { tone: "relocated", status: "Переносим на новый путь" };
  if (comment.action === "add") return { tone: "added", status: "Новый путь" };
  if (comment.action === "embed") return { tone: "neutral", status: "Встроенный клиент" };
  if (comment.action === "modify") return { tone: "modified", status: "Изменение команды" };
  if (activeMode === "near-term" && ["remove", "remove-tree", "hide", "hide-tree"].includes(comment.action)) {
    return { tone: "removed", status: "Скрываем из --help" };
  }
  if (activeMode === "near-term" && ["deprecate", "deprecate-tree", "question"].includes(comment.action)) {
    return { tone: "neutral", status: "Оставляем в справке" };
  }
  if (comment.action === "move") return { tone: side === "after" ? "added" : "hidden", status: side === "after" ? "Новый путь" : "Переносим на новый путь" };
  if (comment.action === "hide" || comment.action === "hide-tree") return { tone: "hidden", status: "Скрываем" };
  if (comment.action === "remove" || comment.action === "remove-tree") return { tone: "removed", status: "Удаляем" };
  if (comment.action === "note") return { tone: "neutral", status: "Комментарий" };
  return { tone: "deprecated", status: "Будущий deprecated" };
}

function renderInlineCommentCell(node, side) {
  if (!expandedComments.has(commentKey(node, side))) return "";
  const comment = commentFor(node, side);
  if (!comment) return "";

  const { tone, status } = commentPresentation(comment, side);
  const path = comment.action === "move" ? `${node.sourcePath} → ${node.path}` : node.path;
  const badge = `<span class="inline-comment-status">${status}</span>`;
  const ticket = side === "after" ? renderTrackerLink(node.path) : "";
  const header = ticket ? `<div class="inline-comment-header">${badge}${ticket}</div>` : badge;
  const context = comment.context
    ? `<p class="inline-comment-context">${formatComment(comment.context)}</p>`
    : "";
  const scope = comment.inheritedFrom
    ? ` · для ветки ${comment.inheritedFrom}`
    : "";
  const reason = comment.reason
    ? `<p class="inline-comment-text"><span class="inline-comment-decision">${escapeHtml(proposal.columnLabel)}${escapeHtml(scope)}:</span> ${formatComment(comment.reason)}</p>`
    : "";
  const replacement = comment.replacement
    ? `<p class="inline-comment-replacement">Замена: ${escapeHtml(comment.replacement)}</p>`
    : "";

  return `
    <div class="diff-cell inline-comment-cell">
      <article class="inline-comment tone-${tone}">
        ${header}
        <h3 class="inline-comment-path">${escapeHtml(path)}</h3>
        ${context}
        ${renderCommentLinks(comment.links)}
        ${reason}
        ${replacement}
        ${renderHelp(comment.help)}
      </article>
    </div>`;
}

function renderCell(node, side) {
  const type = rowType(node, side);
  const cellType = node.temporary ? "temporary" : node.relocated ? "relocated" : type === "same" ? "" : type;
  const marker = cellType === "removed" || cellType === "hidden" ? "−" :
    cellType === "added" ? "+" : ["temporary", "relocated"].includes(cellType) ? "→" :
      ["modified", "deprecated"].includes(cellType) ? "~" : "";
  const aliases = node.aliases?.length ? `<span class="aliases">(${escapeHtml(node.aliases.join(", "))})</span>` : "";
  // A shared external tree is not a leaf command. Keep this qualification
  // visible even when optional descriptions are switched off.
  const subtreeSummary = node.subtreeSummary ? `<span class="aliases subtree-summary">— ${escapeHtml(node.subtreeSummary)}</span>` : "";
  const description = node.description ? `<span class="command-description">${escapeHtml(node.description)}</span>` : "";
  const guides = node.guides.map(hasNext => `<span class="guide${hasNext ? " has-next" : ""}"></span>`).join("");
  const connector = node.isRoot ? "" : `<span class="connector${node.isLast ? " is-last" : " has-next"}"></span>`;
  const collapse = node.collapsible
    ? `<button class="collapse-button" type="button" data-collapse="${escapeHtml(node.collapseKey)}" aria-expanded="${!node.collapsed}" aria-label="${node.collapsed ? "Развернуть" : "Свернуть"} ${escapeHtml(node.path)}">${node.collapsed ? "▸" : "▾"}</button>`
    : "";
  const count = node.collapsed ? `<span class="child-count">${node.childCount}</span>` : "";
  const detail = node.detail ? `<span class="command-detail">${escapeHtml(node.detail)}</span>` : "";
  const badge = node.badge ? `<span class="command-badge">${escapeHtml(node.badge)}</span>` : "";

  return `
    <div class="diff-cell ${cellType}" data-side="${side}" data-path="${escapeHtml(node.path)}">
      <span class="marker" aria-hidden="true">${marker}</span>
      <div class="command">
        <span class="tree-prefix" aria-hidden="true">${guides}${connector}</span>
        ${collapse}
        <span class="command-name">${escapeHtml(node.name)}</span>
        ${aliases}
        ${subtreeSummary}
        ${count}
        ${badge}
        ${detail}
        ${description}
      </div>
      ${renderCommentButton(node, side)}
    </div>`;
}

function renderDiff(current) {
  const { before, after } = comparisonTrees(current);
  const column = (nodes, side) => {
    const rows = flatten(withRoot(nodes), side === "after", [], true);
    const content = rows.map(node => renderCell(node, side) + renderInlineCommentCell(node, side)).join("");
    return `<div class="diff-column" data-column="${side}">${content}</div>`;
  };
  diffElement.innerHTML = column(before, "before") + column(after, "after");
}

function renderActiveMode() {
  proposal = proposals.get(activeMode);
  if (!proposal || !currentState) return;

  proposalButtons.forEach(button => {
    const active = button.dataset.proposal === activeMode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  proposalSummary.textContent = proposal.summary || proposal.principle || "";
  targetHeading.textContent = proposal.columnLabel || "Предлагаемое состояние";
  quarterControls.hidden = activeMode !== "near-term";
  targetLegend.hidden = activeMode !== "target";
  diffElement.dataset.proposal = activeMode;
  renderDiff(currentState);
}

diffElement.addEventListener("click", event => {
  const collapseButton = event.target.closest("[data-collapse]");
  if (collapseButton) {
    const path = collapseButton.dataset.collapse;
    if (collapsedPaths.has(path)) collapsedPaths.delete(path);
    else collapsedPaths.add(path);
    renderActiveMode();
    return;
  }

  const button = event.target.closest("[data-comment]");
  if (button) {
    const key = button.dataset.comment;
    if (expandedComments.has(key)) expandedComments.delete(key);
    else expandedComments.add(key);
    renderActiveMode();
  }
});

function selectMode(mode) {
  if (mode === activeMode) return;
  activeMode = mode;
  renderActiveMode();
}

proposalButtons.forEach(button => {
  button.addEventListener("click", () => {
    const mode = button.dataset.proposal;
    window.location.hash = modeHashes[mode];
    selectMode(mode);
  });
});
window.addEventListener("hashchange", () => selectMode(modeFromLocation()));

descriptionToggle.addEventListener("change", () => {
  diffElement.classList.toggle("hide-descriptions", !descriptionToggle.checked);
});

function setupColumnResizer(handle) {
  if (!handle) return;
  const header = handle.parentElement;
  const page = header.parentElement;
  const min = Number(handle.getAttribute("aria-valuemin"));
  const max = Number(handle.getAttribute("aria-valuemax"));
  const initial = Number(handle.getAttribute("aria-valuenow"));
  let leftShare = initial;
  let drag = null;

  function resize(share) {
    leftShare = Math.max(min, Math.min(max, Math.round(share)));
    page.style.setProperty("--left-column", `${leftShare}%`);
    handle.setAttribute("aria-valuenow", String(leftShare));
    handle.setAttribute("aria-valuetext", `Слева ${leftShare}%, справа ${100 - leftShare}%`);
  }

  const pointerPosition = event => event.clientX - header.getBoundingClientRect().left - header.clientLeft;
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0 || drag || !header.clientWidth) return;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    drag = {
      pointerId: event.pointerId,
      offset: pointerPosition(event) - header.clientWidth * leftShare / 100
    };
    handle.dataset.dragging = "";
  });
  handle.addEventListener("pointermove", event => {
    if (drag?.pointerId !== event.pointerId || !header.clientWidth) return;
    resize((pointerPosition(event) - drag.offset) * 100 / header.clientWidth);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    handle.addEventListener(type, event => {
      if (drag?.pointerId !== event.pointerId) return;
      drag = null;
      delete handle.dataset.dragging;
    });
  }

  handle.addEventListener("keydown", event => {
    const sizes = { ArrowLeft: leftShare - 2, ArrowRight: leftShare + 2, Home: min, End: max };
    if (!Object.hasOwn(sizes, event.key)) return;
    event.preventDefault();
    resize(sizes[event.key]);
  });
  handle.addEventListener("dblclick", () => resize(initial));
  resize(initial);
}

setupColumnResizer(document.querySelector("#diff-resizer"));

const offlineData = document.querySelector("#diff-data");
const embeddedFiles = offlineData ? JSON.parse(offlineData.textContent) : null;
async function loadJSON(file) {
  if (embeddedFiles) {
    if (!Object.hasOwn(embeddedFiles, file)) throw new Error(file);
    return embeddedFiles[file];
  }
  const response = await fetch(file, { cache: "no-cache" });
  if (!response.ok) throw new Error(file);
  return response.json();
}

Promise.all(["current-state.json", "proposed-state.json", "target-state.json",
  "command-notes.json", "client-current.json", "client-plan.json", "command-help.json", "tracker-links.json"].map(loadJSON)
).then(([current, nearTermProposal, targetProposal, notes, snapshot, plan, help, links]) => {
  proposals.set("near-term", nearTermProposal);
  proposals.set("target", targetProposal);
  embeddedClient = prepareClient(snapshot, plan);
  currentState = current;
  commandNotes = notes.notes;
  commandHelp = help;
  trackerLinks = links;
  renderActiveMode();
}).catch(error => {
  diffElement.innerHTML = `<p class="loading">Не удалось загрузить ${escapeHtml(error.message)}.</p>`;
});
