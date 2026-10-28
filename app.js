const diffElement = document.querySelector("#diff");
const descriptionToggle = document.querySelector("#description-toggle");
const proposalSummary = document.querySelector("#proposal-summary");
const proposalButtons = [...document.querySelectorAll("[data-proposal]")];
const targetHeading = document.querySelector("#target-heading");

let proposal;
let currentState;
let commandNotes = {};
let activeMode = "near-term";
const proposals = new Map();
const collapsedPaths = new Set();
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

function markTree(nodes, parentPath = "") {
  return nodes.map(node => {
    const path = fullPath(parentPath, node.name);
    return {
      ...node,
      path,
      sourcePath: node.sourcePath || path,
      change: exactChange(path) || inheritedChange(path),
      children: markTree(node.children || [], path)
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
  if (!node.children.length) return true;
  return node.synthetic || node.children.some(hasVisibleTarget);
}

function buildTargetTree(currentTree) {
  const target = markTree(cloneTree(currentTree));

  proposal.changes.filter(change => change.decision === "accepted").forEach(change => {
    if (change.action === "move") {
      const source = findNode(currentTree, change.path);
      insertPath(target, change.targetPath.split(" "), source, change);
    } else if (change.action === "add") {
      insertPath(target, change.path.split(" "), null, change);
    }
  });

  Object.entries(proposal.targetNodes || {}).forEach(([path, metadata]) => {
    const node = findNode(target, path);
    if (!node) return;
    if (metadata.description !== undefined) node.description = metadata.description;
    if (metadata.aliases !== undefined) node.aliases = metadata.aliases;
    if (metadata.subtreeSummary !== undefined) node.subtreeSummary = metadata.subtreeSummary;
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
      childCount: children.length,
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
      const type = action === "deprecate" || action === "deprecate-tree" || action === "question"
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
      const type = action === "hide" || action === "hide-tree" || action === "move"
        ? "hidden"
        : "removed";
      diff.push({ left: left[i], right: null, type });
      i += 1;
    }
  }
  return diff;
}

function commentFor(node, side) {
  if (!node) return null;
  const context = commandNotes[node.sourcePath || node.path];
  const moved = node.change?.action === "move";
  const added = node.change?.action === "add";
  // Keep a single comment on the relevant side; moves carry their context
  // to the new path. Facts do not participate in tree visibility or coloring.
  if (side !== (moved || added ? "after" : "before")) return null;
  const ownChange = moved
    ? node.change.targetPath === node.path
    : node.change?.path === node.path;
  if (!context && !ownChange) return null;

  return {
    ...(node.change || { action: "note" }),
    context: context?.text,
    links: context?.links || [],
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

function commentKey(node, side) {
  return `${activeMode}:${side}:${node.path}`;
}

function renderCommentButton(node, side) {
  const comment = commentFor(node, side);
  if (!comment) return "";
  const key = commentKey(node, side);
  const expanded = expandedComments.has(key);
  return `<button class="comment-button" type="button" data-comment="${escapeHtml(key)}" aria-expanded="${expanded}" aria-label="${expanded ? "Скрыть" : "Показать"} комментарий к ${escapeHtml(node.path)}"></button>`;
}

function commentPresentation(comment, side) {
  if (comment.action === "add") return { tone: "added", status: "Новое поддерево" };
  if (comment.action === "move") return { tone: side === "after" ? "added" : "hidden", status: side === "after" ? "Новый путь" : "Скрываем старый путь" };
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
  const context = comment.context
    ? `<p class="inline-comment-context">${formatComment(comment.context)}</p>`
    : "";
  const scope = comment.inheritedFrom
    ? ` · для ветки ${comment.inheritedFrom}`
    : "";
  const reason = comment.reason
    ? `<p class="inline-comment-text"><span class="inline-comment-decision">${activeMode === "target" ? "Целевое состояние" : "Ближайший этап"}${escapeHtml(scope)}:</span> ${formatComment(comment.reason)}</p>`
    : "";
  const replacement = comment.replacement
    ? `<p class="inline-comment-replacement">Замена: ${escapeHtml(comment.replacement)}</p>`
    : "";

  return `
    <div class="diff-cell inline-comment-cell">
      <article class="inline-comment tone-${tone}">
        <span class="inline-comment-status">${status}</span>
        <h3 class="inline-comment-path">${escapeHtml(path)}</h3>
        ${context}
        ${renderCommentLinks(comment.links)}
        ${reason}
        ${replacement}
      </article>
    </div>`;
}

function renderInlineCommentRow(line) {
  const leftExpanded = line.left && commentFor(line.left, "before") && expandedComments.has(commentKey(line.left, "before"));
  const rightExpanded = line.right && commentFor(line.right, "after") && expandedComments.has(commentKey(line.right, "after"));
  if (!leftExpanded && !rightExpanded) return "";

  return `
    <div class="diff-row inline-comment-row">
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

  const cellType = type === "same" ? "" : type;
  const marker = type === "removed" || type === "hidden" ? "−" : type === "added" ? "+" : type === "deprecated" ? "~" : "";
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

  return `
    <div class="diff-cell ${cellType}" data-side="${side}">
      <span class="marker" aria-hidden="true">${marker}</span>
      <div class="command">
        <span class="tree-prefix" aria-hidden="true">${guides}${connector}</span>
        ${collapse}
        <span class="command-name">${escapeHtml(node.name)}</span>
        ${aliases}
        ${subtreeSummary}
        ${count}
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
  const currentTree = markTree(cloneTree(current.commands));
  const targetTree = buildTargetTree(currentTree);
  const lines = lcsDiff(flatten(withRoot(currentTree), false, [], true), flatten(withRoot(targetTree), true, [], true));
  const leftGhosts = calculateGhostLanes(lines, "left");
  const rightGhosts = calculateGhostLanes(lines, "right");

  diffElement.innerHTML = lines.map((line, index) => {
    const commandRow = `
      <div class="diff-row">
        ${renderCell(line.left, line.type === "added" ? "same" : line.type, "before", leftGhosts[index])}
        ${renderCell(line.right, line.type === "removed" || line.type === "hidden" ? "same" : line.type, "after", rightGhosts[index])}
      </div>`;
    return commandRow + renderInlineCommentRow(line);
  }).join("");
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

Promise.all([
  fetch("current-state.json", { cache: "no-cache" }).then(response => {
    if (!response.ok) throw new Error("current-state.json");
    return response.json();
  }),
  fetch("proposed-state.json", { cache: "no-cache" }).then(response => {
    if (!response.ok) throw new Error("proposed-state.json");
    return response.json();
  }),
  fetch("target-state.json", { cache: "no-cache" }).then(response => {
    if (!response.ok) throw new Error("target-state.json");
    return response.json();
  }),
  fetch("command-notes.json", { cache: "no-cache" }).then(response => {
    if (!response.ok) throw new Error("command-notes.json");
    return response.json();
  })
]).then(([current, nearTermProposal, targetProposal, notes]) => {
  proposals.set("near-term", nearTermProposal);
  proposals.set("target", targetProposal);
  currentState = current;
  commandNotes = notes.notes;
  renderActiveMode();
}).catch(error => {
  diffElement.innerHTML = `<p class="loading">Не удалось загрузить ${escapeHtml(error.message)}.</p>`;
});
