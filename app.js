const diffElement = document.querySelector("#diff");
const descriptionToggle = document.querySelector("#description-toggle");
const proposalSummary = document.querySelector("#proposal-summary");
const proposalButtons = [...document.querySelectorAll("[data-proposal]")];
const targetHeading = document.querySelector("#target-heading");
const quarterControls = document.querySelector("#quarter-controls");
const targetLegend = document.querySelector("#target-legend");

let proposal;
let currentState;
let commandNotes = {};
let commandHelp = {};
let trackerLinks = {};
let clientComparison;
let activeMode = "target";
const proposals = new Map();
const collapsedPaths = new Set(["admin console", "client"]);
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
    if (change.action === "move") {
      const source = findNode(currentTree, change.path);
      insertPath(target, change.targetPath.split(" "), source, change);
    } else if (change.action === "add") {
      if (pendingParents.some(parent => change.path.startsWith(parent.path + " "))) return;
      if (change.path === embeddedClient?.path) {
        // Start from the full Q4 client, preserving all subtree changes and visibility.
        const [client] = cloneTree([embeddedClient]);
        client.change = { ...change, target: true };
        target.push(client);
      } else {
        insertPath(target, change.path.split(" "), null, change);
      }
    } else if (change.action === "modify") {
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

// The standalone snapshot is a reference, never a command in the actual ydbd baseline.
function prepareClient(snapshot, plan) {
  const root = {
    name: "client", path: "client", children: markTree(snapshot.commands, "client", false)
  };
  const after = cloneTree([root])[0];
  const update = after.children.findIndex(node => node.name === "update");
  if (update >= 0) after.children.splice(update, 1); // only standalone ydb updates itself

  function reference(node) {
    node.reference = true;
    node.children.forEach(reference);
  }
  reference(root);
  root.badge = "В текущем ydbd этой ветки нет";
  root.detail = snapshot.source;
  const standaloneUpdate = findNode(root.children, "client update");
  if (standaloneUpdate) standaloneUpdate.badge = "только отдельный ydb";
  after.description = "Run the embedded YDB CLI";
  after.change = { path: "client", action: "embed", reason: "Команды общего клиента можно вызвать как ydb … или как ydbd client …. Профили общие; встроенный клиент обновляется вместе с сервером." };

  const expanded = new Set(["client"]);
  const updates = [...plan.changes, {
    path: "version", kind: "modify", detail: "+ версия сборки",
    reason: "Во встроенном клиенте version показывает версию YDB CLI и серверную сборку. Версия отдельного ydb от неё не зависит."
  }];
  for (const change of updates) {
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
    if (change.kind === "hide-tree") {
      const original = findNode(root.children, node.path);
      function markHidden(item) {
        item.change = node.change;
        item.children.forEach(markHidden);
      }
      markHidden(original);
      original.badge = "Скрываем из --help";
    }
    node.badge = change.label;
    node.detail = change.detail;
    if (change.aliases) node.aliases = change.aliases;
  }
  function setDefaults(node) {
    if (node.children.length && !expanded.has(node.path)) collapsedPaths.add(node.path);
    // Lead each group with its additions; preserve order among the existing
    // siblings so the two columns continue to align as an ordinary diff.
    node.children.sort((a, b) => Number(!!b.newInQuarter) - Number(!!a.newInQuarter));
    node.children.forEach(setDefaults);
  }
  setDefaults(after);
  return { before: root, after };
}

function comparisonTrees(current) {
  const before = markTree(current.commands);
  const after = buildTargetTree(before, activeMode === "target" ? clientComparison?.after : undefined);
  if (activeMode === "near-term") {
    // Keep both copies on the same row, immediately after server.
    for (const [nodes, client] of [[before, clientComparison.before], [after, clientComparison.after]]) {
      nodes.splice(nodes.findIndex(node => node.name === "server") + 1, 0, client);
    }
  }
  return { before, after };
}

function visibleChildren(node, target) {
  return (node.children || []).filter(child => !target || hasVisibleTarget(child));
}

function flatten(nodes, target, guides = [], root = false, laneKeys = []) {
  const result = [];
  const visibleNodes = nodes.filter(node => !target || hasVisibleTarget(node));

  visibleNodes.forEach((node, index) => {
    const isLast = index === visibleNodes.length - 1;
    const children = visibleChildren(node, target);
    const collapseKey = node.sourcePath || node.path;
    const collapsed = collapsedPaths.has(collapseKey);
    result.push({
      ...node,
      guides,
      laneKeys,
      isLast,
      isRoot: root,
      childCount: root ? children.filter(child => !child.reference).length : children.length,
      collapsible: children.length > 0,
      collapseKey,
      collapsed
    });

    if (!collapsed && children.length) {
      result.push(...flatten(
        children,
        target,
        root ? [] : [...guides, !isLast],
        false,
        [...laneKeys, node.path]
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

function lcsDiff(left, right) {
  const rows = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));

  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      rows[i][j] = left[i].path === right[j].path
        ? rows[i + 1][j + 1] + 1
        : Math.max(rows[i + 1][j], rows[i][j + 1]);
    }
  }

  const diff = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    if (i < left.length && j < right.length && left[i].path === right[j].path) {
      const action = left[i].change?.action;
      const type = right[j].change?.action === "modify" ? "modified"
        : activeMode !== "near-term" && (action === "deprecate" || action === "deprecate-tree" || action === "question")
        ? "deprecated"
        : "same";
      diff.push({ left: left[i], right: right[j], type });
      i += 1;
      j += 1;
    } else if (j < right.length && (
      i === left.length ||
      rows[i][j + 1] > rows[i + 1][j] ||
      (rows[i][j + 1] === rows[i + 1][j] && right[j].guides.length > left[i].guides.length)
    )) {
      diff.push({ left: null, right: right[j], type: "added" });
      j += 1;
    } else {
      const action = left[i].change?.action;
      const type = left[i].reference ? "reference" :
        activeMode !== "near-term" && (action === "hide" || action === "hide-tree" || action === "move")
        ? "hidden"
        : "removed";
      diff.push({ left: left[i], right: null, type });
      i += 1;
    }
  }
  return diff;
}

function commentFor(node, side) {
  if (!node || (node.reference && node.change?.action !== "hide-tree")) return null;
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
    <a class="help-back" href="#horizon-label">↑ К выбору примера</a>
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
  const comment = commentFor(node, side);
  if (!comment || !expandedComments.has(commentKey(node, side))) {
    return '<div class="diff-cell inline-comment-cell" aria-hidden="true"></div>';
  }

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

function renderInlineCommentRow(line, rowClass) {
  const leftExpanded = line.left && commentFor(line.left, "before") && expandedComments.has(commentKey(line.left, "before"));
  const rightExpanded = line.right && commentFor(line.right, "after") && expandedComments.has(commentKey(line.right, "after"));
  if (!leftExpanded && !rightExpanded) return "";

  return `
    <div class="diff-row inline-comment-row${rowClass}">
      ${renderInlineCommentCell(line.left, "before")}
      ${renderInlineCommentCell(line.right, "after")}
    </div>`;
}

function renderGhostCell(activeDepths = []) {
  if (!activeDepths.length) return '<div class="diff-cell empty" aria-hidden="true"><span class="marker"></span></div>';

  const active = new Set(activeDepths);
  const maxDepth = Math.max(...activeDepths);
  const guides = Array.from({ length: maxDepth + 1 }, (_, depth) =>
    `<span class="guide${active.has(depth) ? " has-next" : ""}"></span>`
  ).join("");

  return `
    <div class="diff-cell empty" aria-hidden="true">
      <span class="marker"></span>
      <div class="ghost-command">
        <span class="tree-prefix">${guides}</span>
      </div>
    </div>`;
}

function renderCell(node, type, side, ghostDepths = []) {
  if (!node) return renderGhostCell(ghostDepths);

  const hiddenReference = node.reference && node.change?.action === "hide-tree";
  const cellType = hiddenReference ? "reference removed" : node.reference ? "reference" :
    node.temporary ? "temporary" : node.relocated ? "relocated" : type === "same" ? "" : type;
  const marker = hiddenReference || cellType === "removed" || cellType === "hidden" ? "−" :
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

function lanesAtBoundary(node, direction) {
  if (!node) return new Map();
  const lanes = new Map();

  node.guides.forEach((active, depth) => {
    if (active) lanes.set(node.laneKeys[depth], depth);
  });

  const currentDepth = node.guides.length;
  const currentLane = node.laneKeys[currentDepth];
  const connectorContinues = direction === "before" || !node.isLast;
  if (!node.isRoot && connectorContinues && currentLane) {
    lanes.set(currentLane, currentDepth);
  }
  if (direction === "after" && node.collapsible && !node.collapsed) {
    lanes.set(node.path, node.isRoot ? 0 : currentDepth + 1);
  }

  return lanes;
}

function calculateGhostLanes(lines, side) {
  const result = Array.from({ length: lines.length }, () => []);
  let index = 0;

  while (index < lines.length) {
    if (lines[index][side]) {
      index += 1;
      continue;
    }

    const start = index;
    while (index < lines.length && !lines[index][side]) index += 1;
    const end = index;
    const previous = start > 0 ? lines[start - 1][side] : null;
    const next = end < lines.length ? lines[end][side] : null;
    const afterPrevious = lanesAtBoundary(previous, "after");
    const beforeNext = lanesAtBoundary(next, "before");
    const continuousDepths = [];

    afterPrevious.forEach((depth, key) => {
      if (beforeNext.get(key) === depth) continuousDepths.push(depth);
    });

    for (let gapIndex = start; gapIndex < end; gapIndex += 1) {
      result[gapIndex] = continuousDepths;
    }
  }

  return result;
}

function renderDiff(current) {
  const { before, after } = comparisonTrees(current);
  const lines = lcsDiff(flatten(withRoot(before), false, [], true), flatten(withRoot(after), true, [], true));
  // Align common commands and the standalone client reference. Beyond them,
  // render two independent trees so legacy-only rows don't push tools down.
  const alignedEnd = lines.findLastIndex(line =>
    (line.left && line.right) ||
    (activeMode === "near-term" && (line.left?.reference || line.right?.path.startsWith("client ")))
  ) + 1;
  const aligned = lines.slice(0, alignedEnd);
  const tail = lines.slice(alignedEnd);
  const leftGhosts = calculateGhostLanes(aligned, "left");
  const rightGhosts = calculateGhostLanes(aligned, "right");

  diffElement.innerHTML = aligned.map((line, index) => {
    // Include left-side gaps opposite new client commands, but not gaps in the native tree.
    const rowClass = activeMode === "near-term" &&
      (line.left?.reference || (!line.left && line.right?.path.startsWith("client ")))
      ? " client-reference-row" : "";
    const commandRow = `
      <div class="diff-row${rowClass}">
        ${renderCell(line.left, line.type === "added" ? "same" : line.type, "before", leftGhosts[index])}
        ${renderCell(line.right, line.type === "removed" || line.type === "hidden" ? "same" : line.type, "after", rightGhosts[index])}
      </div>`;
    return commandRow + renderInlineCommentRow(line, rowClass);
  }).join("") + renderDiffTail(tail);
}

function renderDiffTail(lines) {
  if (!lines.length) return "";
  const column = (key, side) => lines.map(line => {
    const node = line[key];
    if (!node) return "";
    const comment = expandedComments.has(commentKey(node, side)) ? renderInlineCommentCell(node, side) : "";
    return renderCell(node, line.type, side) + comment;
  }).join("");
  return `<div class="diff-tail">
    <div class="diff-tail-column">${column("left", "before")}</div>
    <div class="diff-tail-column">${column("right", "after")}</div>
  </div>`;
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

proposalButtons.forEach(button => {
  button.addEventListener("click", () => {
    activeMode = button.dataset.proposal;
    renderActiveMode();
  });
});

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

function jumpToCommand(event) {
  const button = event.target.closest("[data-jump]");
  if (!button || !currentState) return;
  const path = button.dataset.jump;
  collapsedPaths.delete("ydbd");
  const parts = path.split(" ");
  for (let i = 1; i <= parts.length; i++) collapsedPaths.delete(parts.slice(0, i).join(" "));
  if (button.hasAttribute("data-show-help")) expandedComments.add(`${activeMode}:after:${path}`);
  renderActiveMode();
  const cell = diffElement.querySelector(`[data-side="after"][data-path="${path}"]`);
  cell?.scrollIntoView({ block: "start" });
  cell?.querySelector("button")?.focus({ preventScroll: true });
}
quarterControls.addEventListener("click", jumpToCommand);
targetLegend.addEventListener("click", jumpToCommand);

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
  clientComparison = prepareClient(snapshot, plan);
  currentState = current;
  commandNotes = notes.notes;
  commandHelp = help;
  trackerLinks = links;
  renderActiveMode();
}).catch(error => {
  diffElement.innerHTML = `<p class="loading">Не удалось загрузить ${escapeHtml(error.message)}.</p>`;
});
