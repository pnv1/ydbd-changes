const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

function element(dataset = {}) {
  const listeners = new Map();
  const classes = new Set();
  return {
    dataset,
    innerHTML: '',
    textContent: '',
    checked: false,
    attributes: {},
    classList: {
      toggle(name, enabled) {
        if (enabled ?? !classes.has(name)) classes.add(name);
        else classes.delete(name);
      },
      contains(name) { return classes.has(name); }
    },
    addEventListener(name, callback) { listeners.set(name, callback); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    setAttribute(name, value) { this.attributes[name] = value; },
    dispatch(name, event = {}) { listeners.get(name)?.(event); }
  };
}

async function loadApp({ failedFile, fetchError, dataOverrides = {}, keepDefaults = false } = {}) {
  const elements = new Map([
    ['#diff', element()],
    ['#description-toggle', element()],
    ['#proposal-summary', element()],
    ['#target-heading', element()],
    ['#target-legend', element()],
    ['#quarter-controls', element()]
  ]);
  const columnStyles = new Map();
  const resizer = element();
  Object.assign(resizer.attributes, { 'aria-valuemin': '25', 'aria-valuemax': '65', 'aria-valuenow': '40' });
  resizer.parentElement = {
    clientWidth: 1000,
    clientLeft: 1,
    getBoundingClientRect: () => ({ left: 99 }),
    parentElement: { style: { setProperty: (name, value) => columnStyles.set(name, value) } }
  };
  resizer.focus = () => { resizer.focused = true; };
  resizer.setPointerCapture = id => { resizer.captureId = id; };
  elements.set('#diff-resizer', resizer);
  const buttons = ['near-term', 'target'].map(proposal => element({ proposal }));
  const requests = [];
  const context = vm.createContext({
    URL,
    document: {
      querySelector: selector => elements.get(selector),
      querySelectorAll: selector => selector === '[data-proposal]' ? buttons : []
    },
    fetch: async (file, options) => {
      requests.push({ file, options });
      if (file === failedFile && fetchError) throw new Error(fetchError);
      return {
        ok: file !== failedFile,
        json: async () => file in dataOverrides
          ? JSON.parse(JSON.stringify(dataOverrides[file]))
          : JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
      };
    }
  });
  vm.runInContext(`${source}\n
    globalThis.app = {
      commentFor, commentPresentation, renderCommentLinks, renderInlineCommentCell,
      escapeHtml, formatComment,
      get notes() { return commandNotes; },
      set notes(value) { commandNotes = value; },
      get current() { return currentState; },
      get mode() { return activeMode; },
      get expanded() { return expandedComments; },
      visibleClientPaths() {
        const client = findNode(comparisonTrees(currentState).after, 'client');
        const visit = node => [node.path, ...visibleChildren(node, true).flatMap(visit)];
        return client ? visit(client) : [];
      },
      trees() {
        const { before, after } = comparisonTrees(currentState);
        const left = flatten(withRoot(before), false, [], true);
        const right = flatten(withRoot(after), true, [], true);
        return { before, after, left, right, lines: lcsDiff(left, right) };
      }
    };`, context, { timeout: 5000 });
  // Drain the fetch/JSON/Promise.all/render microtasks without a browser or deps.
  await new Promise(resolve => setImmediate(resolve));
  const diff = elements.get('#diff');
  const ui = {
    app: context.app,
    diff,
    elements,
    columnStyles,
    requests,
    mode(value) {
      buttons.find(button => button.dataset.proposal === value).dispatch('click');
    },
    click(kind, value) {
      diff.dispatch('click', {
        target: {
          closest: selector => selector === `[data-${kind}]`
            ? { dataset: { [kind]: value } }
            : null
        }
      });
    }
  };
  // Most tests exercise expanded branches and use the quarterly view as their starting point.
  if (!keepDefaults && ui.app.current) {
    ui.mode('near-term');
    ui.click('collapse', 'client');
  }
  return ui;
}

function commandPaths(nodes, parent = '') {
  return nodes.flatMap(node => {
    const current = [parent, node.name].filter(Boolean).join(' ');
    return [current, ...commandPaths(node.children || [], current)];
  });
}

const recoveredNotes = [
  ['admin blobstorage genconfig static', /kikimr_slice/i],
  ['admin console', /NBS/, /Усенко/],
  ['admin tablet # execute', /DML/, /дежурств/],
  ['admin tablet # scheme-tx', /DDL/],
  ['config validate', /эксплуатац/],
  ['db schema execute', /nilnaz/, /инцидент/],
  ['db schema init', /legacy|устаревш/i]
];

test('the demo opens on the target view with client collapsed', async () => {
  const ui = await loadApp({ keepDefaults: true });
  const client = () => ui.app.trees().right.find(node => node.path === 'client');
  assert.equal(ui.app.mode, 'target');
  assert.equal(ui.elements.get('#target-heading').textContent, 'Конечная цель');
  assert.equal(client().collapsed, true);
  assert.deepEqual(Array.from(ui.app.trees().right.slice(0, 4), node => node.path),
    ['ydbd', 'server', 'client', 'tools']);

  ui.mode('near-term');
  assert.equal(client().collapsed, true);
  ui.click('collapse', 'client');
  assert.equal(client().collapsed, false);
  ui.mode('target');
  assert.equal(client().collapsed, false);
});

test('the split defaults to 40/60, supports drag and keyboard, and survives a horizon switch', async () => {
  const ui = await loadApp({ keepDefaults: true });
  const handle = ui.elements.get('#diff-resizer');
  const width = () => ui.columnStyles.get('--left-column');
  const pointer = (type, x, id = 1) => handle.dispatch(type, {
    clientX: x, button: 0, pointerId: id, preventDefault() {}
  });
  const key = key => handle.dispatch('keydown', { key, preventDefault() {} });
  assert.equal(width(), '40%');
  pointer('pointerdown', 505);
  assert.equal(handle.captureId, 1);
  assert.ok(handle.focused);
  pointer('pointermove', 405, 2);
  assert.equal(width(), '40%', 'a different pointer cannot move the splitter');
  pointer('pointermove', 405);
  assert.equal(width(), '30%');
  assert.equal(handle.getAttribute('aria-valuenow'), '30');
  pointer('pointerup', 405);
  pointer('pointermove', 200);
  assert.equal(width(), '30%');
  ui.mode('near-term');
  assert.equal(width(), '30%');
  key('ArrowRight');
  assert.equal(width(), '32%');
  key('ArrowLeft');
  assert.equal(width(), '30%');
  key('Home');
  key('ArrowLeft');
  assert.equal(width(), '25%');
  key('End');
  key('ArrowRight');
  assert.equal(width(), '65%');
  handle.dispatch('dblclick');
  assert.equal(width(), '40%');
});

test('every shared note refers to an original command', async () => {
  const { app, requests } = await loadApp();
  assert.ok(app.current, 'all data loaded');
  assert.ok(requests.some(request => request.file === 'command-notes.json'));
  for (const request of requests) assert.equal(request.options.cache, 'no-cache');
  const paths = new Set(commandPaths(app.current.commands));
  for (const [command, note] of Object.entries(app.notes)) {
    assert.ok(paths.has(command), `unknown command: ${command}`);
    assert.equal(typeof note.text, 'string', command);
    assert.ok(note.text.trim(), command);
    for (const link of note.links || []) {
      assert.match(new URL(link.url).protocol, /^https?:$/);
      assert.ok(link.label, `missing link label: ${command}`);
    }
  }
});

test('all seven recovered facts and their links are available in both horizons', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { left, right } = ui.app.trees();
    for (const [command, ...facts] of recoveredNotes) {
      const before = left.find(candidate => candidate.path === command);
      const after = right.find(candidate => candidate.sourcePath === command);
      const comment = ui.app.commentFor(before, 'before') || ui.app.commentFor(after, 'after');
      assert.ok(comment, `${mode}: ${command}`);
      const note = ui.app.notes[command];
      assert.equal(comment.context, mode === 'target' ? note.targetText ?? note.text : note.text);
      for (const fact of facts) assert.match(comment.context, fact, `${mode}: ${command}`);
    }
    const execute = ui.app.notes['admin tablet # execute'];
    assert.ok(execute.links.some(link => link.url.includes('change-scheme-limits#actions')));
    assert.ok(!Object.values(ui.app.notes).flatMap(note => note.links || []).some(link => link.url.includes('st.yandex-team.ru')));
  }
});

test('every shared note remains accessible on its relevant side in both horizons', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { left, right } = ui.app.trees();
    for (const [command, note] of Object.entries(ui.app.notes)) {
      const before = left.find(node => node.path === command);
      const after = right.find(node => node.sourcePath === command);
      const comment = ui.app.commentFor(before, 'before') || ui.app.commentFor(after, 'after');
      assert.equal(comment?.context, mode === 'target' ? note.targetText ?? note.text : note.text, `${mode}: ${command}`);
    }
  }
});

test('special decisions retain distconf and no-replacement exceptions', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { left } = ui.app.trees();
    const comment = command => ui.app.commentFor(left.find(node => node.path === command), 'before');
    if (mode === 'target') assert.match(comment('admin blobstorage genconfig static').reason, /distconf/);
    for (const command of ['db minikql', 'db schema init']) {
      assert.equal(comment(command).replacement, 'Нет');
      assert.match(comment(command).reason, /без замены/);
    }
    if (mode === 'near-term') assert.doesNotMatch(comment('db schema').reason, /после переноса/);
  }
});

test('target help has server, client and permanent server tools, without the temporary mirror', async () => {
  const ui = await loadApp();
  ui.mode('target');
  assert.deepEqual(Array.from(ui.app.trees().right, node => node.path).filter(path => !path.startsWith('client ')), [
    'ydbd', 'server', 'client', 'tools', 'tools config', 'tools config validate',
    'tools disk', 'tools disk info', 'tools disk format', 'tools disk obliterate',
    'tools scheme', 'tools scheme execute'
  ]);
  const { left, right, lines } = ui.app.trees();
  assert.equal(right[0].childCount, 3);
  assert.ok(!right.some(node => node.path === 'admin'));
  assert.ok(right.some(node => node.path === 'client admin cluster maintenance approve'));
  assert.ok(right.some(node => node.path === 'client scheme user-attributes list'));
  assert.ok(!left.some(node => node.path === 'client'));
  const clientLine = lines.find(line => line.right?.path === 'client');
  assert.equal(clientLine.type, 'added');
  assert.equal(clientLine.left, null);
  assert.equal(clientLine.right.change.action, 'add');
  assert.equal(clientLine.right.collapsible, true);
  assert.equal(clientLine.right.description, 'Run the embedded YDB CLI');
  assert.doesNotMatch(ui.diff.innerHTML, /class="child-count">0<\/span>/);
});

test('the target client keeps the entire Q4 tree and applies later additions', async () => {
  const ui = await loadApp();
  const quarter = ui.app.visibleClientPaths();
  const q4Description = ui.app.trees().right.find(node => node.path === 'client scheme describe').description;
  ui.mode('target');
  const target = Array.from(ui.app.visibleClientPaths());
  const visible = new Set(target);
  assert.equal(visible.size, target.length, 'every path is unique');
  for (const path of quarter) assert.ok(visible.has(path), path);
  for (const path of ['client sql', 'client topic', 'client tools copy', 'client scheme cp',
    'client scheme user-attributes get', 'client admin cluster maintenance approve']) {
    assert.ok(visible.has(path), path);
  }
  for (const path of ['client update', 'client table attribute', 'client admin database attribute']) {
    assert.ok(!target.some(node => node === path || node.startsWith(path + ' ')), path);
  }
  const describe = ui.app.trees().right.find(node => node.path === 'client scheme describe');
  assert.equal(describe.description, q4Description);
  assert.equal(describe.change.action, 'modify');
  assert.match(describe.subtreeSummary, /--show-id/);
  ui.mode('near-term');
  assert.deepEqual(ui.app.visibleClientPaths(), quarter, 'target overlays never mutate the Q4 tree');
});

test('both proposals mark the server-only scheme command as moved', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { left, right, lines } = ui.app.trees();
    const replacement = 'tools scheme execute';
    const old = left.find(node => node.path === 'db schema execute');
    const adopted = right.find(node => node.path === replacement);
    const comment = ui.app.commentFor(adopted, 'after');
    assert.equal(old.change.action, 'move');
    assert.equal(lines.find(line => line.left === old).type, 'hidden');
    assert.equal(adopted.sourcePath, old.path);
    assert.equal(comment.replacement, 'ydbd ' + replacement);
    assert.ok(comment.help);
    assert.ok(!left.some(node => node.path === replacement));
    assert.ok(!right.some(node => node.path === old.path));
    assert.match(adopted.description, /internal protobuf/);
  }
});

test('the new client comment exists only on the target side and toggles inline', async () => {
  const ui = await loadApp();
  ui.mode('target');
  const client = ui.app.trees().right.find(node => node.path === 'client');
  assert.equal(ui.app.commentFor(client, 'before'), null);
  const comment = ui.app.commentFor(client, 'after');
  assert.equal(comment.action, 'add');
  assert.equal(ui.app.commentPresentation(comment, 'after').tone, 'added');
  ui.click('comment', 'target:after:client');
  assert.equal((ui.diff.innerHTML.match(/<article class="inline-comment /g) || []).length, 1);
  assert.match(ui.diff.innerHTML, /inline-comment tone-added/);
  assert.match(ui.diff.innerHTML, /ydbd client admin/);
  assert.match(ui.diff.innerHTML, /профил/i);
  assert.match(ui.diff.innerHTML, /update|обновлен/i);
  assert.match(ui.diff.innerHTML, /верси/i);
  assert.doesNotMatch(ui.diff.innerHTML, /data-comment="target:before:client"/);
  ui.click('comment', 'target:after:client');
  assert.ok(!ui.diff.innerHTML.includes('<article class="inline-comment '));
});

test('the client uses only its short English command description in both horizons', async () => {
  const ui = await loadApp();
  const toggle = ui.elements.get('#description-toggle');
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const client = ui.app.trees().right.find(node => node.path === 'client');
    assert.equal(client.badge, undefined);
    assert.equal(client.subtreeSummary, undefined);
    assert.match(ui.diff.innerHTML, /class="command-description">Run the embedded YDB CLI<\/span>/);
    for (const descriptions of [false, true]) {
      toggle.checked = descriptions;
      toggle.dispatch('change');
      assert.equal(ui.diff.classList.contains('hide-descriptions'), !descriptions);
    }
  }
});

test('target additions require an accepted decision and escape subtree metadata', async () => {
  const target = JSON.parse(fs.readFileSync(path.join(root, 'target-state.json'), 'utf8'));
  const client = target.changes.find(change => change.path === 'client');
  assert.ok(client, 'the target explicitly proposes adding client');
  client.decision = 'pending';
  const pending = await loadApp({ dataOverrides: { 'target-state.json': target } });
  pending.mode('target');
  assert.ok(!pending.app.trees().right.some(node => node.path === 'client'));

  client.decision = 'accepted';
  target.targetNodes.client = { subtreeSummary: '<img src=x onerror="bad()"> & summary' };
  const escaped = await loadApp({ dataOverrides: { 'target-state.json': target } });
  escaped.mode('target');
  assert.match(escaped.diff.innerHTML, /&lt;img src=x onerror=&quot;bad\(\)&quot;&gt; &amp; summary/);
  assert.doesNotMatch(escaped.diff.innerHTML, /<img/);
});

test('mode round trips do not duplicate the added client or mutate the current snapshot', async () => {
  const ui = await loadApp();
  const baseline = fs.readFileSync(path.join(root, 'current-state.json'), 'utf8');
  for (const mode of ['target', 'near-term', 'target', 'near-term', 'target']) {
    ui.mode(mode);
    const { left, right } = ui.app.trees();
    assert.equal(left.filter(node => node.path === 'client').length, mode === 'near-term' ? 1 : 0);
    assert.equal(right.filter(node => node.path === 'client').length, 1);
    assert.ok(right.some(node => node.path === 'client scheme cp'));
    assert.equal(ui.elements.get('#quarter-controls').hidden, mode !== 'near-term');
    assert.equal(ui.elements.get('#target-legend').hidden, mode !== 'target');
    assert.equal(JSON.stringify(ui.app.current), JSON.stringify(JSON.parse(baseline)));
  }
  ui.click('collapse', 'ydbd');
  const collapsed = ui.app.trees();
  assert.equal(collapsed.left.length, 1);
  assert.equal(collapsed.right.length, 1);
  assert.equal(collapsed.right[0].childCount, 3);
  assert.match(ui.diff.innerHTML, /class="child-count">3<\/span>/);
  ui.click('collapse', 'ydbd');
  assert.equal(ui.app.trees().right.filter(node => !node.path.startsWith('client ')).length, 12);
});

test('Q4 distinguishes hiding a path from moving it and keeps server unchanged', async () => {
  const ui = await loadApp();
  const { lines } = ui.app.trees();
  const server = lines.find(line => line.left?.path === 'server');
  assert.equal(server.right.path, 'server');
  assert.equal(server.type, 'same');
  for (const command of ['cms', 'db', 'db minikql', 'db schema describe',
    'admin', 'admin blobstorage', 'admin blobstorage config propose storage-pools', 'admin debug', 'admin database',
    'admin tablet # execute', 'admin tablet drain', 'admin tablet fill', 'whoami', 'discovery list']) {
    const row = lines.find(line => line.left?.path === command);
    assert.equal(row?.right, null, command);
    assert.equal(row.type, 'removed', command);
  }
  for (const command of ['config', 'config validate', 'db schema execute', 'admin blobstorage config init', 'admin blobstorage config invoke',
    'admin blobstorage disk', 'admin blobstorage genconfig static', 'admin console']) {
    const row = lines.find(line => line.left?.path === command);
    assert.equal(row?.right, null, command);
    assert.equal(row.type, 'hidden', command);
    assert.ok(ui.diff.innerHTML.includes(`class="diff-cell hidden" data-side="before" data-path="${command}"`), command);
  }
  const ls = lines.find(line => line.left?.path === 'db schema ls');
  assert.match(ui.app.commentFor(ls.left, 'before').reason, /stderr.*Warning: 'ydbd db schema ls' is deprecated\. Use 'ydbd client scheme ls \/Root\/app' instead\./);
});

test('Q4 makes tools green and all its descendants orange', async () => {
  const ui = await loadApp();
  const { right } = ui.app.trees();
  const find = path => right.find(node => node.path === path);
  assert.deepEqual(Array.from(right.filter(node => node.guides.length === 0 && !node.isRoot), node => node.path),
    ['server', 'client', 'tools']);
  assert.equal(find('tools').description, 'Work with local server resources and internal APIs');
  assert.deepEqual(Array.from(right.filter(node => node.temporary), node => node.path), [
    'tools admin', 'tools admin bs', 'tools admin bs config', 'tools admin bs config init',
    'tools admin bs config invoke', 'tools admin bs genconfig', 'tools admin bs genconfig static',
    'tools admin console'
  ]);
  assert.equal(find('tools admin bs config invoke').sourcePath, 'admin blobstorage config invoke');
  assert.match(ui.diff.innerHTML, /class="diff-cell temporary" data-side="after" data-path="tools admin bs config invoke"/);
  assert.match(ui.diff.innerHTML, /class="diff-cell added" data-side="after" data-path="tools"/);
  for (const node of right.filter(node => node.path.startsWith('tools '))) {
    assert.ok(node.relocated, node.path);
    assert.ok(ui.diff.innerHTML.includes(`class="diff-cell ${node.temporary ? 'temporary' : 'relocated'}" data-side="after" data-path="${node.path}"`), node.path);
  }
  assert.equal(ui.app.commentPresentation(ui.app.commentFor(find('tools admin'), 'after'), 'after').status, 'Временное зеркало');
  for (const path of ['tools config validate', 'tools disk info', 'tools disk format', 'tools disk obliterate', 'tools scheme execute']) {
    assert.equal(find(path)?.temporary, undefined, path);
    assert.ok(find(path), path);
  }
  ui.mode('target');
  assert.match(ui.diff.innerHTML, /class="diff-cell added" data-side="after" data-path="tools disk"/);
});

test('Q4 hides the legacy admin node subtree before removal and keeps client node commands', async () => {
  const ui = await loadApp();
  const legacyPaths = ['admin node', 'admin node *', 'admin node * drain', 'admin node * fill'];
  const { right, lines } = ui.app.trees();
  for (const command of legacyPaths) {
    const row = lines.find(line => line.left?.path === command);
    assert.equal(row?.right, null, command);
    assert.equal(row.type, 'removed', command);
  }
  const comment = mode => {
    ui.mode(mode);
    return ui.app.commentFor(ui.app.trees().left.find(node => node.path === 'admin node'), 'before');
  };
  assert.equal(comment('near-term').action, 'hide-tree');
  for (const name of ['get', 'list', 'drain', 'cordon']) {
    assert.ok(right.some(node => node.path === 'client admin node ' + name), name);
  }
  const targetComment = comment('target');
  assert.equal(targetComment.action, 'remove-tree');
  assert.match(targetComment.reason, /известных использований не осталось/);
});

test('Q4 pairs the reference only with common client commands, never with new leaves', async () => {
  const ui = await loadApp();
  const { left, lines } = ui.app.trees();
  assert.equal(left[0].childCount, ui.app.current.commands.length, 'actual old help has no client');
  const rootRow = lines.find(line => line.left?.path === 'client');
  assert.equal(rootRow.right.path, 'client');
  assert.equal(rootRow.left.reference, true);
  assert.ok(!rootRow.right.reference);
  assert.match(ui.diff.innerHTML, /class="diff-cell reference" data-side="before" data-path="client"/);
  const update = lines.find(line => line.left?.path === 'client update');
  assert.equal(update.right, null);
  assert.equal(update.type, 'reference', 'not removed from standalone ydb');
  const unchanged = lines.find(line => line.left?.path === 'client discovery whoami');
  assert.equal(unchanged.right.path, unchanged.left.path);
  assert.equal(unchanged.type, 'same');
  const changes = JSON.parse(fs.readFileSync(path.join(root, 'client-plan.json'), 'utf8')).changes;
  for (const change of changes) {
    const path = 'client ' + change.path;
    const row = lines.find(line => line.right?.path === path);
    if (change.kind === 'hide-tree') {
      assert.equal(row, undefined, path);
      const old = lines.find(line => line.left?.path === path);
      assert.ok(old.left.reference && !old.right, path);
      assert.equal(ui.app.commentFor(old.left, 'before').reason, change.reason, path);
      assert.match(ui.diff.innerHTML, new RegExp('class="diff-cell reference removed" data-side="before" data-path="' + path + '"'));
      continue;
    }
    assert.ok(row, path + ' must be visible on first render');
    assert.equal(row.type, change.kind === 'add' ? 'added' : 'modified', path);
    if (change.kind === 'add') assert.equal(row.left, null, path);
    else {
      assert.equal(row.left?.path, path);
      assert.ok(row.left.reference);
      assert.ok(row.right.detail);
    }
    assert.equal(ui.app.commentFor(row.right, 'after').reason, change.reason, path);
    if (change.label) assert.equal(row.right.badge, change.label);
  }
  for (const path of ['client scheme cp', 'client admin node drain', 'client admin tablet execute',
    'client admin database alter', ...['host', 'node', 'pdisk'].map(scope => 'client admin cluster maintenance lock ' + scope)]) {
    assert.ok(lines.some(line => line.right?.path === path && line.type === 'added'), path);
  }
  for (const path of ['client admin node fill', 'client scheme user-attributes', 'client table options', 'client admin cluster maintenance approve',
    'client admin cluster maintenance create', 'client admin cluster reassign-tablets', 'client admin bs', 'client admin bs vdisk evict']) {
    assert.ok(!lines.some(line => line.right?.path === path), path);
  }
});

test('scheme ID and general user attributes require the future API, not a Q4 command', async () => {
  const ui = await loadApp();
  const q4 = ui.app.trees();
  for (const leaf of ['ls', 'describe']) {
    const row = q4.lines.find(line => line.right?.path === 'client scheme ' + leaf);
    assert.equal(row?.type, 'same');
  }
  assert.ok(!q4.right.some(node => node.path.startsWith('client scheme user-attributes')));
  const options = q4.left.find(node => node.path === 'db schema table options');
  assert.equal(ui.app.commentFor(options, 'before').replacement, 'Нет');
  ui.mode('target');
  const { right } = ui.app.trees();
  const byPath = path => right.find(node => node.path === 'client scheme ' + path);
  assert.match(byPath('ls').subtreeSummary, /--show-id/);
  assert.match(byPath('describe').change.reason, /--id 72057594046678944:43 или --id '\[72057594046678944:43\]'/);
  const attrs = byPath('user-attributes');
  assert.deepEqual(Array.from(attrs.children, child => child.name), ['list', 'get', 'set', 'delete']);
  assert.match(ui.app.commentFor(attrs, 'after').reason, /SchemeService/);
  assert.ok(!right.some(node => node.path === 'client table options'));
});

test('every proposed command leaf has reachable, escaped help with usage and examples', async () => {
  const ui = await loadApp();
  const catalog = JSON.parse(fs.readFileSync(path.join(root, 'command-help.json'), 'utf8'));
  const reached = new Set();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    for (const n of ui.app.trees().right.filter(n =>
      !n.children.length && (['add', 'modify'].includes(n.change?.action) ||
        (n.change?.action === 'move' && Object.hasOwn(catalog, n.path))))) {
      const help = ui.app.commentFor(n, 'after')?.help;
      assert.ok(help?.usage && help.examples.length, mode + ': ' + n.path);
      reached.add(n.path);
    }
  }
  assert.deepEqual([...reached].sort(), Object.keys(catalog).sort());
  const key = 'client scheme cp';
  catalog[key].before = ['<img onerror=alert(1)>'];
  catalog[key].results = [{ command: 'ydb scheme cp orders orders-copy', stdout: '<svg onload=alert(1)>' }];
  catalog[key].files = [{ name: 'copy-example.yaml', contents: '<img src=x>' }];
  const unsafe = await loadApp({ dataOverrides: { 'command-help.json': catalog } });
  unsafe.click('comment', 'near-term:after:' + key);
  assert.match(unsafe.diff.innerHTML, /&lt;img onerror=alert\(1\)&gt;/);
  assert.match(unsafe.diff.innerHTML, /&lt;svg onload=alert\(1\)&gt;/);
  assert.match(unsafe.diff.innerHTML, /&lt;img src=x&gt;/);
  assert.doesNotMatch(unsafe.diff.innerHTML, /<img|<svg/);
});

test('cards show example outputs, YAML, and unchanged input formats', async () => {
  const ui = await loadApp();
  for (const [command, contents] of [
    ['client admin database create', /create\.yaml[\s\S]*resources:[\s\S]*unit_kind: ssd/],
    ['client admin database alter', /alter\.yaml[\s\S]*storage_units_to_add:[\s\S]*database_quotas:/],
    ['client admin database quotas get', /<span>stdout<\/span><pre><code>107374182400<\/code>/],
    ['client admin node drain', /<span>stderr<\/span><pre><code>To allow tablet placement[\s\S]*maintenance drop maint-42/],
    ['client admin tablet execute', /Формат не меняется: тот же текст программы MiniKQL/],
    ['tools config validate', /<span>stderr<\/span><pre><code>OK<\/code>/]
  ]) {
    ui.click('comment', 'near-term:after:' + command);
    const card = ui.diff.innerHTML.match(/<section class="command-help"[\s\S]*?<\/section>/)[0];
    assert.match(card, contents, command);
    assert.doesNotMatch(card, /href="#horizon-label"/, command);
    ui.click('comment', 'near-term:after:' + command);
  }
});

test('Q4 lock help never advertises target-only switches or generic YAML creation', async () => {
  const ui = await loadApp();
  const lock = 'client admin cluster maintenance lock host';
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    ui.click('comment', mode + ':after:' + lock);
    const card = ui.diff.innerHTML.match(/<section class="command-help"[\s\S]*?<\/section>/)[0];
    for (const flag of ['--duration', '--task-id', '--independent', '--wait', '--wait-timeout']) assert.ok(card.includes(flag));
    assert.ok(card.includes('--evict-vdisks') === (mode === 'target'));
    assert.ok(card.includes('ydbd cms request restart host'));
    assert.ok(ui.app.trees().right.some(n => n.path === 'client admin cluster maintenance approve') === (mode === 'target'));
    assert.ok(!ui.app.trees().right.some(n => n.path === 'client admin cluster maintenance create'));
  }
});

test('all legacy cms leaves explain their own migration', () => {
  const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
  const notes = read('command-notes.json').notes;
  const cms = read('current-state.json').commands.find(n => n.name === 'cms');
  function visit(n, parent) {
    const key = [parent, n.name].filter(Boolean).join(' ');
    if (!n.children?.length) assert.ok(notes[key]?.text, key);
    else n.children.forEach(c => visit(c, key));
  }
  visit(cms, '');
});

test('target-only features never leak into any Q4 card, including the legacy side', async () => {
  const ui = await loadApp();
  const future = /--evict-vdisks|maintenance approve|--show-id|scheme user-attributes|admin cluster state|distconf|после (?:доработки|расширения) (?:public |публичного )?API/i;
  for (const [mode, expectFuture] of [['near-term', false], ['target', true], ['near-term', false]]) {
    ui.mode(mode);
    const {before, after} = ui.app.trees();
    const cards = new Map();
    function inspect(nodes, side) {
      for (const n of nodes) {
        const key = mode + ':' + side + ':' + n.path;
        ui.app.expanded.add(key);
        const card = ui.app.renderInlineCommentCell(n, side);
        cards.set(side + ':' + n.path, card);
        if (!expectFuture) assert.doesNotMatch(card, future, key);
        inspect(n.children || [], side);
      }
    }
    inspect(before, 'before');
    inspect(after, 'after');
    if (expectFuture) {
      assert.match(cards.get('after:client admin cluster maintenance lock host'), /--evict-vdisks/);
      assert.match(cards.get('after:client admin cluster maintenance approve'), /ручн/i);
      assert.match(cards.get('after:client scheme describe'), /--show-id/);
      assert.match(cards.get('before:cms request approve'), /maintenance approve/);
    } else {
      assert.match(cards.get('before:cms request approve'), /остаётся рабочим/);
      assert.ok(!ui.app.commentFor(before.find(n=>n.path==='cms').children.find(n=>n.name==='request').children.find(n=>n.name==='approve'), 'before').replacement);
    }
  }
});

test('database storage goes through alter; the old pools add stays on the left', async () => {
  const ui = await loadApp();
  const { left, right } = ui.app.trees();
  const old = left.find(node => node.path === 'admin database * pools add');
  assert.ok(old);
  assert.match(ui.app.commentFor(old, 'before').replacement, /alter --database-path PATH --add-storage-units KIND:COUNT/);
  const prefix = 'client admin database ';
  assert.ok(!right.some(node => node.path === prefix + 'pools'));
  const alter = right.find(node => node.path === prefix + 'alter');
  const reason = ui.app.commentFor(alter, 'after').reason;
  assert.match(reason, /--add-storage-units/);
  assert.match(reason, /--remove-storage-units/);
  for (const suffix of ['status', 'quotas get', 'quotas set', 'units add', 'units remove', 'units register', 'units deregister'])
    assert.ok(right.some(node => node.path === prefix + suffix), suffix);
});

test('reference block covers the left client, its gaps and comments, but not native commands', async () => {
  const ui = await loadApp();
  const rowFor = path => ui.diff.innerHTML.split(/<div class="diff-(?:row|tail-column)/)
    .find(row => row.includes('data-path="' + path + '"'));
  assert.match(rowFor('client'), /^ client-reference-row">[\s\S]*В текущем ydbd этой ветки нет/);
  assert.match(rowFor('client scheme cp'), /^ client-reference-row">\s*<div class="diff-cell empty"/);
  assert.doesNotMatch(rowFor('db schema execute'), /client-reference-row/);
  ui.click('comment', 'near-term:after:client scheme cp');
  assert.match(ui.diff.innerHTML, /class="diff-row inline-comment-row client-reference-row"/);
  ui.mode('target');
  assert.doesNotMatch(ui.diff.innerHTML, /client-reference-row/);
});

test('the proposed tree starts directly after the aligned block in both horizons', async () => {
  const ui = await loadApp();
  for (const [mode, first] of [['near-term', 'tools'], ['target', 'client']]) {
    ui.mode(mode);
    const { left, right } = ui.app.trees();
    const tail = ui.diff.innerHTML.split('<div class="diff-tail">')[1];
    const [, before, after] = tail.split('<div class="diff-tail-column">');
    const paths = html => Array.from(html.matchAll(/data-path="([^"]+)"/g), match => match[1]);
    assert.deepEqual(paths(before), Array.from(left).slice(left.findIndex(node => node.path === 'admin')).map(node => node.path));
    assert.deepEqual(paths(after), Array.from(right).slice(right.findIndex(node => node.path === first)).map(node => node.path));
    assert.doesNotMatch(tail, /diff-cell empty/);
    assert.match(before, /class="diff-cell removed" data-side="before" data-path="admin"/);
    assert.match(after, /class="diff-cell added" data-side="after" data-path="tools"/);

    ui.click('comment', mode + ':before:admin');
    const [, leftWithComment, rightWithComment] = ui.diff.innerHTML.split('<div class="diff-tail-column">');
    assert.match(leftWithComment, /inline-comment tone-removed/);
    assert.equal(rightWithComment, after);
    ui.click('comment', mode + ':before:admin');
  }
});

test('Q4 expands only affected client branches initially and preserves manual folding', async () => {
  const ui = await loadApp();
  const { left, right } = ui.app.trees();
  for (const side of [left, right]) {
    for (const path of ['client', 'client scheme', 'client admin database', 'client discovery'])
      assert.equal(side.find(node => node.path === path)?.collapsed, false, path);
    for (const path of ['client config', 'client tools', 'client admin node config'])
      assert.equal(side.find(node => node.path === path)?.collapsed, true, path);
  }
  ui.click('collapse', 'client tools');
  assert.ok(ui.app.trees().left.some(node => node.path === 'client tools copy'));
  assert.ok(ui.app.trees().right.some(node => node.path === 'client tools copy'));
  ui.click('collapse', 'client');
  ui.mode('target');
  ui.mode('near-term');
  for (const side of [ui.app.trees().left, ui.app.trees().right])
    assert.ok(!side.some(node => node.path.startsWith('client ')));
  ui.click('collapse', 'client');
  assert.ok(ui.app.trees().right.some(node => node.path === 'client tools copy'));
});

test('deprecation proposal has three stages and a temporary explicit override', () => {
  const proposal = JSON.parse(fs.readFileSync(path.join(root, 'proposed-state.json'), 'utf8'));
  assert.deepEqual(proposal.stages.map(stage => stage.id), ['deprecated', 'disabled', 'removed']);
  assert.match(proposal.stages[0].description, /--help/);
  assert.match(proposal.stages[0].description, /stderr/);
  assert.match(proposal.stages[1].description, /--allow-deprecated/);
  assert.match(proposal.stages[1].description, /ненулев|ошибк/);
  assert.match(proposal.stages[2].description, /удал/i);
});

test('BS init note keeps consumers and explains that dry-run still sends a request', async () => {
  const ui = await loadApp();
  const note = ui.app.notes['admin blobstorage config init'].text;
  for (const fact of [/kubernetes operator/i, /kikimr_slice/, /--dry-run/, /rollback/i, /сетев|сети|запрос/]) {
    assert.match(note, fact);
  }
});

test('shared facts alone never alter visibility or diff colors', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const signature = () => JSON.stringify(ui.app.trees().lines.map(line => [
      line.left?.path, line.right?.path, line.type
    ]));
    const baseline = signature();
    const originalNotes = ui.app.notes;
    ui.app.notes = { server: { text: 'A factual note with no migration decision.' } };
    assert.equal(signature(), baseline);
    const server = ui.app.trees().left.find(node => node.path === 'server');
    assert.equal(ui.app.commentFor(server, 'before').action, 'note');
    ui.app.notes = originalNotes;
  }
});

test('comment toggle shows a one-sided card; horizon changes its decision but not facts', async () => {
  const ui = await loadApp();
  const command = 'admin tablet # execute';
  let previous;
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const key = `${mode}:before:${command}`;
    ui.click('comment', key);
    const node = ui.app.trees().left.find(candidate => candidate.path === command);
    const comment = ui.app.commentFor(node, 'before');
    assert.ok(ui.diff.innerHTML.includes('class="inline-comment-context"'));
    assert.equal((ui.diff.innerHTML.match(/<article class="inline-comment /g) || []).length, 1);
    assert.match(ui.diff.innerHTML, /change-scheme-limits#actions/);
    assert.match(ui.diff.innerHTML, /rel="noopener noreferrer"/);
    const [, leftColumn, rightColumn] = ui.diff.innerHTML.split('<div class="diff-tail-column">');
    assert.match(leftColumn, /inline-comment-context/);
    assert.doesNotMatch(rightColumn, /inline-comment-context/);
    if (previous) {
      assert.equal(comment.context, previous.context);
      assert.notEqual(comment.action, previous.action);
      assert.notEqual(comment.reason, previous.reason);
      assert.notEqual(ui.app.commentPresentation(comment, 'before').status, previous.status);
    }
    previous = { ...comment, status: ui.app.commentPresentation(comment, 'before').status };
    ui.click('comment', key);
    assert.ok(!ui.diff.innerHTML.includes('<article class="inline-comment '));
  }
});

test('moved commands carry shared context to the new side only', async () => {
  const ui = await loadApp();
  ui.mode('target');
  const source = 'admin blobstorage disk info';
  ui.app.notes = { ...ui.app.notes, [source]: { text: 'Disk info stays local.' } };
  const { left, right } = ui.app.trees();
  const before = left.find(node => node.path === source);
  const after = right.find(node => node.path === 'tools disk info');
  assert.equal(ui.app.commentFor(before, 'before'), null);
  assert.equal(ui.app.commentFor(after, 'after').context, 'Disk info stays local.');
  ui.click('comment', 'target:after:tools disk info');
  assert.equal((ui.diff.innerHTML.match(/<article class="inline-comment /g) || []).length, 1);
  assert.match(ui.diff.innerHTML, /Disk info stays local\./);
});

test('the legacy admin console starts folded and opens on both sides', async () => {
  const ui = await loadApp();
  const check = (nodes, path, collapsed) => {
    assert.equal(nodes.find(node => node.path === path).collapsed, collapsed);
    assert.equal(nodes.some(node => node.path === path + ' config'), !collapsed);
  };
  ui.mode('target');
  check(ui.app.trees().left, 'admin console', true);
  ui.mode('near-term');
  for (const collapsed of [true, false]) {
    const { left, right } = ui.app.trees();
    check(left, 'admin console', collapsed);
    check(right, 'tools admin console', collapsed);
    if (collapsed) ui.click('collapse', 'admin console');
  }
});

test('collapse stays synchronized, including the moved disk subtree across horizons', async () => {
  const ui = await loadApp();
  const source = 'admin blobstorage disk';
  const target = 'tools disk';
  ui.click('collapse', source);
  let trees = ui.app.trees();
  for (const [side, path] of [[trees.left, source], [trees.right, target]]) {
    assert.equal(side.find(node => node.path === path).collapsed, true);
    assert.ok(!side.some(node => node.path.startsWith(`${path} `)));
  }
  ui.mode('target');
  trees = ui.app.trees();
  assert.equal(trees.left.find(node => node.path === source).collapsed, true);
  assert.equal(trees.right.find(node => node.path === target).collapsed, true);
  assert.ok(!trees.right.some(node => node.path.startsWith(`${target} `)));
  ui.click('collapse', source);
  trees = ui.app.trees();
  assert.ok(trees.left.some(node => node.path === `${source} info`));
  assert.ok(trees.right.some(node => node.path === `${target} info`));
});

test('comment text/link labels are escaped and unsafe protocols never become links', async () => {
  const ui = await loadApp();
  ui.app.notes = {
    server: {
      text: '<img src=x onerror="bad()"> **DML & "quoted"**',
      links: [
        { label: '<svg onload="bad()">', url: 'https://example.com/?a=1&b=2' },
        { label: 'Plain HTTP', url: 'http://example.com/' },
        { label: 'bad-js', url: 'javascript:alert(1)' },
        { label: 'bad-data', url: 'data:text/html,unsafe' },
        { label: 'bad-file', url: 'file:///tmp/secret' },
        { label: 'bad-relative', url: '/relative' },
        { label: 'bad-obfuscated', url: 'jAvA\nscript:alert(1)' }
      ]
    }
  };
  ui.click('comment', 'near-term:before:server');
  assert.match(ui.diff.innerHTML, /&lt;img src=x onerror=&quot;bad\(\)&quot;&gt;/);
  assert.match(ui.diff.innerHTML, /<strong>DML &amp; &quot;quoted&quot;<\/strong>/);
  assert.match(ui.diff.innerHTML, /&lt;svg onload=&quot;bad\(\)&quot;&gt;/);
  assert.match(ui.diff.innerHTML, /href="https:\/\/example\.com\/\?a=1&amp;b=2"/);
  assert.match(ui.diff.innerHTML, /href="http:\/\/example\.com\/"/);
  assert.doesNotMatch(ui.diff.innerHTML, /<img|<svg|bad-js|bad-data|bad-file|bad-relative|bad-obfuscated/);
});

test('tracker links appear only in the opened card for that command', async () => {
  const command = 'client scheme cp';
  const ui = await loadApp();
  assert.ok(ui.requests.some(request => request.file === 'tracker-links.json'));
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const comment = mode + ':after:' + command;
    assert.doesNotMatch(ui.diff.innerHTML, /inline-comment-ticket/);
    ui.click('comment', comment);
    assert.match(ui.diff.innerHTML, /inline-comment-header">.*href="https:\/\/st\.yandex-team\.ru\/YDBAPPTEAM-2293" target="_blank" rel="noopener noreferrer">Тикет<\/a>/);
    ui.click('comment', comment);
  }
  const unsafe = await loadApp({ dataOverrides: { 'tracker-links.json': { [command]: 'javascript:alert(1)' } } });
  unsafe.click('comment', 'near-term:after:' + command);
  assert.doesNotMatch(unsafe.diff.innerHTML, /inline-comment-ticket|javascript:alert/);
});

test('missing notes file displays a loading error instead of an incomplete comparison', async () => {
  const ui = await loadApp({ failedFile: 'command-notes.json' });
  assert.match(ui.diff.innerHTML, /Не удалось загрузить command-notes\.json/);
  assert.doesNotMatch(ui.diff.innerHTML, /class="diff-row"/);
});

test('incomplete client data does not silently produce a misleading Q4 diff', async () => {
  for (const file of ['client-current.json', 'client-plan.json']) {
    const ui = await loadApp({ failedFile: file });
    assert.ok(ui.diff.innerHTML.includes(file));
    assert.doesNotMatch(ui.diff.innerHTML, /class="diff-row"/);
  }
  for (const change of [{ kind: 'add', path: 'scheme ls' }, { kind: 'modify', path: 'no-such-command' }]) {
    const ui = await loadApp({ dataOverrides: { 'client-plan.json': { changes: [change] } } });
    assert.match(ui.diff.innerHTML, /client-plan\.json/);
    assert.ok(ui.diff.innerHTML.includes(change.path));
    assert.doesNotMatch(ui.diff.innerHTML, /class="diff-row"/);
  }
});

test('fetch failure details are escaped', async () => {
  const ui = await loadApp({ failedFile: 'command-notes.json', fetchError: '<img src=x>' });
  assert.match(ui.diff.innerHTML, /&lt;img src=x&gt;/);
  assert.doesNotMatch(ui.diff.innerHTML, /<img/);
});
