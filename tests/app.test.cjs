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

async function loadApp({ failedFile, fetchError, dataOverrides = {}, keepDefaults = false, hash = '' } = {}) {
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
  const window = { ...element(), location: { hash } };
  const requests = [];
  const context = vm.createContext({
    URL,
    window,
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
      escapeHtml, formatComment, rowType,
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
        return { before, after, left, right };
      }
    };`, context, { timeout: 5000 });
  // Drain the fetch/JSON/Promise.all/render microtasks without a browser or deps.
  await new Promise(resolve => setImmediate(resolve));
  const diff = elements.get('#diff');
  const ui = {
    app: context.app,
    window,
    diff,
    elements,
    columnStyles,
    requests,
    mode(value) {
      buttons.find(button => button.dataset.proposal === value).dispatch('click');
    },
    collapse(side, path) {
      ui.click('collapse', side + ':' + path);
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
    ui.collapse('after', 'client');
  }
  return ui;
}

function commandPaths(nodes, parent = '') {
  return nodes.flatMap(node => {
    const current = [parent, node.name].filter(Boolean).join(' ');
    return [current, ...commandPaths(node.children || [], current)];
  });
}

function renderedColumns(ui) {
  const [outside, before, after] = ui.diff.innerHTML.split(/<div class="diff-column" data-column="(?:before|after)">/);
  assert.ok(before !== undefined && after !== undefined, 'both tree columns are rendered');
  assert.equal(outside.trim(), '');
  return { before, after };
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
  ui.collapse('after', 'client');
  assert.equal(client().collapsed, false);
  ui.mode('target');
  assert.equal(client().collapsed, false);
});

test('shareable hashes select the initial horizon and unknown hashes fall back to the target', async () => {
  for (const [hash, mode] of [['#plan-2026q4', 'near-term'], ['#target', 'target'], ['', 'target'], ['#unknown', 'target']]) {
    const ui = await loadApp({ keepDefaults: true, hash });
    assert.equal(ui.diff.dataset.proposal, mode, hash);
    assert.equal(renderedColumns(ui).after.includes('data-path="tools admin"'), mode === 'near-term', hash);
  }
});

test('tab clicks render immediately and hash changes restore the view on Back and Forward', async () => {
  const ui = await loadApp({ keepDefaults: true });
  const check = (hash, heading) => {
    assert.equal(ui.window.location.hash, hash);
    assert.equal(ui.elements.get('#target-heading').textContent, heading);
  };
  // Our stub does not fire hashchange on assignment: a click must render on its own.
  ui.mode('near-term');
  check('#plan-2026q4', 'План 2026Q4');
  ui.mode('target');
  check('#target', 'Конечная цель');

  for (const [hash, heading] of [['#plan-2026q4', 'План 2026Q4'], ['#target', 'Конечная цель']]) {
    ui.window.location.hash = hash;
    ui.window.dispatch('hashchange');
    check(hash, heading);
  }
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
  const { left, right } = ui.app.trees();
  assert.equal(right[0].childCount, 3);
  assert.ok(!right.some(node => node.path === 'admin'));
  assert.ok(right.some(node => node.path === 'client admin cluster maintenance approve'));
  assert.ok(right.some(node => node.path === 'client scheme user-attributes list'));
  assert.ok(!left.some(node => node.path === 'client'));
  const client = right.find(node => node.path === 'client');
  assert.equal(ui.app.rowType(client, 'after'), 'added');
  assert.equal(client.change.action, 'add');
  assert.equal(client.collapsible, true);
  assert.equal(client.description, 'Run the embedded YDB CLI');
  assert.doesNotMatch(ui.diff.innerHTML, /class="child-count">0<\/span>/);
});

test('the target client replaces Q4 attribute branches only after their successor appears', async () => {
  const ui = await loadApp();
  const quarter = ui.app.visibleClientPaths();
  const q4Description = ui.app.trees().right.find(node => node.path === 'client scheme describe').description;
  ui.mode('target');
  const target = Array.from(ui.app.visibleClientPaths());
  const visible = new Set(target);
  assert.equal(visible.size, target.length, 'every path is unique');
  const retiring = ['client table attribute', 'client admin database attribute'];
  for (const path of retiring) assert.ok(quarter.includes(path), path);
  for (const path of quarter) {
    const retired = retiring.some(prefix => path === prefix || path.startsWith(prefix + ' '));
    assert.equal(visible.has(path), !retired, path);
  }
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
    const { left, right } = ui.app.trees();
    const replacement = 'tools scheme execute';
    const old = left.find(node => node.path === 'db schema execute');
    const adopted = right.find(node => node.path === replacement);
    const comment = ui.app.commentFor(adopted, 'after');
    assert.equal(old.change.action, 'move');
    assert.ok(old.aliases.includes('exec'));
    assert.equal(ui.app.rowType(old, 'before'), 'hidden');
    assert.equal(adopted.sourcePath, old.path);
    assert.equal(comment.replacement, 'ydbd ' + replacement);
    assert.match(comment.help.before[0], /ydbd -s "\$LEGACY_ENDPOINT" db schema execute/);
    assert.equal(comment.help.examples[0], 'ydbd tools scheme execute -s "$LEGACY_ENDPOINT" schema-script.pb.txt --txid');
    assert.doesNotMatch(JSON.stringify(comment.help), /--endpoint|execute -e /);
    assert.ok(comment.help.examples.includes('ydbd tools scheme execute --help'));
    for (const flag of ['--server', '--token-file', '--ca-file', '--client-cert-file', '--client-cert-key-file',
      '--client-cert-key-password-file', '--profile', '--user', '--password-file', '--no-password']) {
      assert.ok(comment.help.options.some(option => option.includes(flag)), flag);
    }
    assert.equal(comment.help.results[0].stdout, 'TxId: 12345');
    if (mode === 'near-term') assert.match(comment.reason, /stderr/);
    assert.equal(right.find(node => node.path === 'tools').description, 'Tools for local resources and internal server APIs');
    const paths = ui.app.visibleClientPaths();
    for (const excluded of ['internal', 'version', 'update', 'config completion']) {
      assert.ok(!paths.includes('client ' + excluded), excluded);
    }
    assert.ok(!left.some(node => node.path === replacement));
    assert.ok(!right.some(node => node.path === old.path));
    assert.equal(adopted.description, 'Execute schema protobuf');
    assert.ok(adopted.aliases.includes('exec'));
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
    assert.equal(left.filter(node => node.path === 'client').length, 0);
    assert.equal(right.filter(node => node.path === 'client').length, 1);
    assert.ok(right.some(node => node.path === 'client scheme cp'));
    assert.equal(ui.elements.get('#quarter-controls').hidden, mode !== 'near-term');
    assert.equal(ui.elements.get('#target-legend').hidden, mode !== 'target');
    assert.equal(JSON.stringify(ui.app.current), JSON.stringify(JSON.parse(baseline)));
  }
});

test('Q4 distinguishes hiding a path from moving it and keeps server unchanged', async () => {
  const ui = await loadApp();
  const { left, right } = ui.app.trees();
  const before = path => left.find(node => node.path === path);
  const after = path => right.find(node => node.path === path);
  assert.equal(ui.app.rowType(before('server'), 'before'), 'same');
  assert.equal(ui.app.rowType(after('server'), 'after'), 'same');
  for (const command of ['cms', 'db', 'db minikql', 'db schema describe',
    'admin', 'admin blobstorage', 'admin blobstorage config propose storage-pools', 'admin debug', 'admin database',
    'admin tablet # execute', 'admin tablet drain', 'admin tablet fill', 'whoami', 'discovery list']) {
    assert.equal(after(command), undefined, command);
    assert.equal(ui.app.rowType(before(command), 'before'), 'removed', command);
  }
  for (const command of ['config', 'config validate', 'db schema execute', 'admin blobstorage config init', 'admin blobstorage config invoke',
    'admin blobstorage disk', 'admin blobstorage genconfig static', 'admin console']) {
    assert.equal(after(command), undefined, command);
    assert.equal(ui.app.rowType(before(command), 'before'), 'hidden', command);
    assert.ok(ui.diff.innerHTML.includes(`class="diff-cell hidden" data-side="before" data-path="${command}"`), command);
  }
  assert.match(ui.app.commentFor(before('db schema ls'), 'before').reason, /stderr.*Warning: Deprecated; will be removed\. Use ydbd client scheme ls instead\. Connection options: ydbd client --help/);
});

test('Q4 makes tools green and all its descendants orange', async () => {
  const ui = await loadApp();
  const { right } = ui.app.trees();
  const find = path => right.find(node => node.path === path);
  assert.deepEqual(Array.from(right.filter(node => node.guides.length === 0 && !node.isRoot), node => node.path),
    ['server', 'client', 'tools']);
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
  const { left, right } = ui.app.trees();
  for (const command of legacyPaths) {
    assert.ok(!right.some(node => node.path === command), command);
    assert.equal(ui.app.rowType(left.find(node => node.path === command), 'before'), 'removed', command);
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

test('scheme-tx stays on the legacy side only, without a CLI replacement', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { left, right } = ui.app.trees();
    const legacy = left.find(node => node.path === 'admin tablet # scheme-tx');
    assert.ok(legacy);
    const note = ui.app.commentFor(legacy, 'before');
    assert.equal(note.action, mode === 'near-term' ? 'hide' : 'remove');
    assert.equal(note.replacement, 'Нет');
    assert.match(note.context, /TabletService\.ChangeTabletSchema/);
    const tablet = right.find(node => node.path === 'client admin tablet');
    assert.deepEqual(Array.from(tablet.children, child => child.name).sort(), ['execute', 'restart']);
  }
});

test('Q4 distinguishes unchanged, new and modified commands in the embedded client', async () => {
  const ui = await loadApp();
  const { right } = ui.app.trees();
  const clientNode = path => right.find(node => node.path === 'client' + (path ? ' ' + path : ''));
  assert.equal(ui.app.rowType(clientNode(), 'after'), 'added');
  const { after } = renderedColumns(ui);
  assert.match(after, /class="diff-cell added" data-side="after" data-path="client"/);
  assert.match(after, /class="diff-cell modified" data-side="after" data-path="client discovery list"/);
  assert.equal(clientNode('update'), undefined, 'standalone update is not part of the embedded client');
  assert.equal(ui.app.rowType(clientNode('discovery whoami'), 'after'), 'same');
  const changes = JSON.parse(fs.readFileSync(path.join(root, 'client-plan.json'), 'utf8')).changes;
  for (const change of changes) {
    const path = 'client ' + change.path;
    const node = clientNode(change.path);
    if (change.kind === 'hide-tree') {
      assert.equal(node, undefined, path);
      assert.ok(!ui.app.visibleClientPaths().some(candidate => candidate === path || candidate.startsWith(path + ' ')), path);
      continue;
    }
    assert.ok(node, path + ' must be visible when the client is unfolded');
    assert.equal(ui.app.rowType(node, 'after'), change.kind === 'add' ? 'added' : 'modified', path);
    if (change.kind === 'modify') assert.ok(node.detail, path);
    assert.equal(ui.app.commentFor(node, 'after').reason, change.reason, path);
    if (change.label) assert.equal(node.badge, change.label);
  }
  for (const path of ['scheme cp', 'admin node drain', 'admin tablet execute', 'admin database storage-units add',
    ...['host', 'node', 'pdisk'].map(scope => 'admin cluster maintenance lock ' + scope)]) {
    assert.equal(ui.app.rowType(clientNode(path), 'after'), 'added', path);
  }
  for (const path of ['admin node fill', 'scheme user-attributes', 'table options', 'admin cluster maintenance approve',
    'admin cluster maintenance create', 'admin cluster reassign-tablets', 'admin bs', 'admin bs vdisk evict']) {
    assert.equal(clientNode(path), undefined, path);
  }
});

test('scheme ID and general user attributes require the future API, not a Q4 command', async () => {
  const ui = await loadApp();
  const q4 = ui.app.trees();
  for (const leaf of ['ls', 'describe']) {
    const node = q4.right.find(node => node.path === 'client scheme ' + leaf);
    assert.equal(ui.app.rowType(node, 'after'), 'same');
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

test('cards show examples, outputs and unchanged input formats', async () => {
  const ui = await loadApp();
  for (const [command, contents] of [
    ['client admin database create dedicated', /create ssd:2 hdd:3[\s\S]*create dedicated .*--storage-units ssd:2 --storage-units hdd:3/],
    ['client admin database storage-units add', /pools add ssd:2[\s\S]*storage-units add ssd:2/],
    ['client admin database quotas get', /<span>stdout<\/span><pre><code>107374182400<\/code>/],
    ['client admin node drain', /<span>stderr<\/span><pre><code>Tablet placement may resume when node 42 restarts.[\s\S]*To allow tablet placement[\s\S]*maintenance drop maint-/],
    ['tools disk format', /--guid[\s\S]*--disk-size[\s\S]*--physical-chunk-size[\s\S]*--erasure-encode/],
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

test('discovery examples show that the flag only adds the responding node location', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    ui.click('comment', mode + ':after:client discovery list');
    const card = ui.diff.innerHTML.match(/<section class="command-help"[\s\S]*?<\/section>/)[0];
    const outputs = [...card.matchAll(/<span>stdout<\/span><pre><code>([\s\S]*?)<\/code>/g)].map(match => match[1]);
    assert.equal(outputs.length, 2);
    assert.deepEqual([...outputs[0].matchAll(/\[([a-z]+)\]/g)].map(match => match[1]), ['sas', 'vla', 'myt']);
    assert.equal(outputs[1], 'Discovery location: [sas]\n' + outputs[0]);
  }
});

test('maintenance list shows outputs with and without the creator filter', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    ui.click('comment', mode + ':after:client admin cluster maintenance list');
    const card = ui.diff.innerHTML.match(/<section class="command-help"[\s\S]*?<\/section>/)[0];
    assert.match(card, /ydbd cms request list --user ops/);
    assert.match(card, /вместо своих/);
    assert.match(card, /ydb -p demo admin cluster maintenance list --user demo\w+/);
    const outputs = [...card.matchAll(/<span>stdout<\/span><pre><code>([\s\S]*?)<\/code>/g)].map(match => match[1]);
    assert.equal(outputs.length, 2);
    for (const output of outputs) {
      assert.match(output, /TASK ID +│ TARGET +│ STATE +│ DEADLINE \(UTC\)/);
      assert.match(output, /PENDING +│ -/);
    }
    assert.match(outputs[0], /node 1 │ PERFORMED │ \d{4}-\d\d-\d\d \d\d:\d\d:\d\d/);
    assert.doesNotMatch(outputs[1], /PERFORMED/);
  }
});

test('lock examples use independent targets by default and keep evacuation target-only', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    for (const scope of ['host', 'node', 'pdisk']) {
      const key = mode + ':after:client admin cluster maintenance lock ' + scope;
      ui.click('comment', key);
      const card = ui.diff.innerHTML.match(/<section class="command-help"[\s\S]*?<\/section>/)[0];
      for (const flag of ['--duration', '--require-all', '--priority', '--availability-mode', '--reason', '--dry-run']) {
        assert.ok(card.includes(flag), scope + ' ' + flag);
      }
      assert.doesNotMatch(card, /--task-id|--independent|--wait/);
      assert.equal(card.includes('--node-type'), scope === 'host');
      assert.equal(card.includes('--evict-vdisks'), scope === 'host' && mode === 'target');
      assert.match(card, /Dry run: no task was created[\s\S]*WOULD BE GRANTED/);
      if (scope === 'host') {
        assert.match(card, /lock host host-01 host-02 --duration 1h<\/code>/);
        assert.match(card, /--node-type storage[\s\S]*node 8 │ NOT GRANTED/);
      } else if (scope === 'node') {
        assert.match(card, /Details:[\s\S]*DISABLED_NODES_LIMIT_REACHED/);
        assert.match(card, /To retry pending requests[\s\S]*refresh maint-[\s\S]*complete maint-[\s\S]*--node 1[\s\S]*drop maint-/);
      } else {
        assert.match(card, /TOO_MANY_UNAVAILABLE_VDISKS[\s\S]*--action-id /);
      }
      ui.click('comment', key);
    }
    assert.ok(ui.app.trees().right.some(n => n.path === 'client admin cluster maintenance approve') === (mode === 'target'));
    assert.ok(!ui.app.trees().right.some(n => n.path === 'client admin cluster maintenance create'));
  }
});

test('complete always selects permissions; drop closes the whole task', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { right } = ui.app.trees();
    const help = command => ui.app.commentFor(right.find(n => n.path === 'client admin ' + command), 'after').help;
    const complete = help('cluster maintenance complete');
    assert.match(complete.usage, /complete TASK \(--host HOST \| --node NODE_ID \| --action-id ID\)\.\.\./);
    for (const example of complete.examples) assert.match(example, /complete \S+ --(?:host|node|action-id) \S+/);
    assert.ok(complete.examples.some(cmd => cmd.includes('--node 1 --node 2')));
    assert.match(complete.results[0].stderr, /No granted permission/);
    assert.match(help('cluster maintenance drop').usage, /drop TASK$/);
    const filtered = help('node list').results.find(row => row.command.includes('--host localhost --type storage'));
    assert.equal(filtered.stdout.match(/localhost.*storage/g).length, 8);
    assert.doesNotMatch(filtered.stdout, /dynamic/);
    assert.match(help('node drain').usage, /--wait/);
    for (const command of ['node drain', 'node cordon']) assert.doesNotMatch(JSON.stringify(help(command)), /--task-id/);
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

test('both horizons split database creation by type and take storage deltas as KIND:COUNT', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { left, right } = ui.app.trees();
    const db = suffix => right.find(n => n.path === 'client admin database ' + suffix);
    const old = suffix => left.find(n => n.path === 'admin database * ' + suffix);
    assert.match(ui.app.commentFor(old('pools add'), 'before').replacement, /storage-units add .*KIND:COUNT/);
    assert.match(ui.app.commentFor(old('create'), 'before').replacement, /dedicated.*shared.*serverless/);
    for (const suffix of ['options', 'status', 'quotas get', 'quotas set']) assert.ok(db(suffix), suffix);
    for (const suffix of ['pools', 'alter']) assert.equal(db(suffix), undefined);
    assert.deepEqual(Array.from(db('create').children, child => child.name), ['dedicated', 'shared', 'serverless']);
    for (const type of ['dedicated', 'shared', 'serverless']) {
      const help = ui.app.commentFor(db('create ' + type), 'after').help;
      assert.equal(help.usage.includes('--storage-units KIND:COUNT'), type !== 'serverless');
      assert.equal(help.usage.includes('--shared-database-path SHARED_PATH'), type === 'serverless');
      assert.equal(help.options.some(option => option.startsWith('--no-tx')), type === 'dedicated');
      assert.doesNotMatch(JSON.stringify(help), /--file|\.yaml|--serverless-from/);
    }
    for (const action of ['add', 'remove']) {
      const help = ui.app.commentFor(db('storage-units ' + action), 'after').help;
      assert.match(help.usage, /KIND:COUNT \.\.\./);
      assert.ok(help.examples.some(line => /ssd:\d+ hdd:\d+/.test(line)));
      assert.doesNotMatch(JSON.stringify(help), /--kind|--count|--file|--(add|remove)-storage-units/);
    }
  }
});

test('both horizons retire legacy compute-unit commands without a CLI or YAML replacement', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { left, right } = ui.app.trees();
    const branch = 'admin database * units';
    const old = left.find(node => node.path === branch);
    const policy = ui.app.commentFor(old, 'before');
    assert.equal(policy.replacement, 'Нет');
    assert.equal(policy.action, mode === 'near-term' ? 'hide-tree' : 'remove-tree');
    assert.match(policy.reason, mode === 'near-term' ? /пользователей.*нет/ : /после проверки совместимости/);
    for (const action of ['add', 'remove', 'register', 'deregister']) {
      const leaf = left.find(node => node.path === branch + ' ' + action);
      assert.equal(ui.app.commentFor(leaf, 'before').action, policy.action);
    }
    assert.ok(!ui.app.visibleClientPaths().some(path => /^client admin database units(?: |$)/.test(path)));
    for (const node of right.filter(n => /^client admin database (create|storage-units) /.test(n.path)))
      assert.doesNotMatch(JSON.stringify(ui.app.commentFor(node, 'after').help), /compute-unit|computational_units|compute_units|node1:19001/);
  }
});

test('recursive cp and chown explain supported objects and partial failures', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { right } = ui.app.trees();
    const chown = ui.app.commentFor(right.find(node => node.path === 'client scheme permissions chown'), 'after').help;
    assert.match(chown.usage, /\[-R\]/);
    const cp = ui.app.commentFor(right.find(node => node.path === 'client scheme cp'), 'after').help;
    assert.match(cp.options.join(' '), /дерево каталогов.*Ошибка копирования всегда останавливает/);
    assert.match(cp.results[1].stdout, /Created directory: .*archive\n[\s\S]*Copied: .*archive\/orders/);
    assert.match(chown.options.join(' '), /отдельным запросом.*существующий public API.*транзакции нет.*сохранят нового владельца/);
  }
});

test('both horizons render independent columns without a placeholder for client', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { before: oldCommands, left, right } = ui.app.trees();
    const { before, after } = renderedColumns(ui);
    const paths = html => Array.from(html.matchAll(/data-path="([^"]+)"/g), match => match[1]);
    assert.deepEqual(commandPaths(oldCommands), commandPaths(ui.app.current.commands), 'left contains only real legacy commands');
    assert.equal(left[0].childCount, ui.app.current.commands.length);
    assert.deepEqual(paths(before), Array.from(left, node => node.path));
    assert.deepEqual(paths(after), Array.from(right, node => node.path));
    assert.deepEqual(Array.from(right.filter(node => !node.guides.length), node => node.path),
      ['ydbd', 'server', 'client', 'tools']);
    assert.doesNotMatch(before, /data-path="client(?: |")|В текущем ydbd этой ветки нет/);
    assert.doesNotMatch(ui.diff.innerHTML, /class="diff-(?:tail|row)|class="[^"]*client-reference|class="diff-cell (?:empty|reference)/);
    assert.match(before, /class="diff-cell removed" data-side="before" data-path="admin"/);
    assert.match(after, /class="diff-cell added" data-side="after" data-path="tools"/);

    ui.click('comment', mode + ':before:admin');
    const { before: leftWithComment, after: rightWithComment } = renderedColumns(ui);
    assert.match(leftWithComment, /inline-comment tone-removed/);
    assert.equal(rightWithComment, after);
    ui.click('comment', mode + ':before:admin');

    ui.click('comment', mode + ':after:client scheme cp');
    const { before: leftWithoutComment, after: rightWithHelp } = renderedColumns(ui);
    assert.equal(leftWithoutComment, before);
    assert.match(rightWithHelp, /inline-comment tone-added/);
    ui.click('comment', mode + ':after:client scheme cp');
  }
});

test('Q4 expands only affected client branches initially and preserves manual folding', async () => {
  const ui = await loadApp();
  const { right } = ui.app.trees();
  for (const path of ['client', 'client scheme', 'client admin database', 'client discovery'])
    assert.equal(right.find(node => node.path === path)?.collapsed, false, path);
  for (const path of ['client config', 'client tools', 'client admin node config'])
    assert.equal(right.find(node => node.path === path)?.collapsed, true, path);
  const { before } = renderedColumns(ui);
  ui.collapse('after', 'client tools');
  assert.equal(renderedColumns(ui).before, before);
  assert.ok(ui.app.trees().right.some(node => node.path === 'client tools copy'));
  ui.collapse('after', 'client');
  ui.mode('target');
  ui.mode('near-term');
  assert.ok(!ui.app.trees().right.some(node => node.path.startsWith('client ')));
  ui.collapse('after', 'client');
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
    const signature = () => {
      const { left, right } = ui.app.trees();
      return JSON.stringify([
        left.map(node => [node.path, ui.app.rowType(node, 'before')]),
        right.map(node => [node.path, ui.app.rowType(node, 'after')])
      ]);
    };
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
    const { before: leftColumn, after: rightColumn } = renderedColumns(ui);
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

test('the legacy admin console and its mirror start folded and open independently', async () => {
  const ui = await loadApp();
  const check = (nodes, path, collapsed) => {
    assert.equal(nodes.find(node => node.path === path).collapsed, collapsed);
    assert.equal(nodes.some(node => node.path === path + ' config'), !collapsed);
  };
  ui.mode('target');
  check(ui.app.trees().left, 'admin console', true);
  ui.mode('near-term');
  const checkBoth = (beforeCollapsed, afterCollapsed) => {
    const { left, right } = ui.app.trees();
    check(left, 'admin console', beforeCollapsed);
    check(right, 'tools admin console', afterCollapsed);
  };
  checkBoth(true, true);
  ui.collapse('before', 'admin console');
  checkBoth(false, true);
  ui.collapse('after', 'tools admin console');
  checkBoth(false, false);
  ui.collapse('before', 'admin console');
  checkBoth(true, false);
});

test('the moved disk subtree keeps independent folding across horizons', async () => {
  const ui = await loadApp();
  const source = 'admin blobstorage disk';
  const target = 'tools disk';
  const check = (beforeCollapsed, afterCollapsed) => {
    const { left, right } = ui.app.trees();
    for (const [side, path, collapsed] of [[left, source, beforeCollapsed], [right, target, afterCollapsed]]) {
      assert.equal(side.find(node => node.path === path).collapsed, collapsed, path);
      assert.equal(side.some(node => node.path === `${path} info`), !collapsed, path);
    }
  };
  check(false, false);
  ui.collapse('before', source);
  check(true, false);
  ui.mode('target');
  check(true, false);
  ui.collapse('after', target);
  ui.collapse('before', source);
  check(false, true);
  ui.mode('near-term');
  check(false, true);
});

test('folding a root leaves the other column intact in both horizons', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { before, after } = renderedColumns(ui);
    assert.match(before, /data-collapse="before:ydbd" aria-expanded="true"/);
    assert.match(after, /data-collapse="after:ydbd" aria-expanded="true"/);
    ui.collapse('before', 'ydbd');
    let columns = renderedColumns(ui);
    assert.equal(ui.app.trees().left.length, 1);
    assert.equal(columns.after, after);
    assert.match(columns.before, /data-collapse="before:ydbd" aria-expanded="false"/);
    ui.collapse('before', 'ydbd');
    ui.collapse('after', 'ydbd');
    columns = renderedColumns(ui);
    assert.equal(ui.app.trees().right.length, 1);
    assert.equal(columns.before, before);
    assert.match(columns.after, /data-collapse="after:ydbd" aria-expanded="false"/);
    assert.match(columns.after, /class="child-count">3<\/span>/);
    ui.collapse('after', 'ydbd');
  }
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
  assert.doesNotMatch(ui.diff.innerHTML, /class="diff-column"/);
});

test('incomplete client data does not silently produce a misleading Q4 diff', async () => {
  for (const file of ['client-current.json', 'client-plan.json']) {
    const ui = await loadApp({ failedFile: file });
    assert.ok(ui.diff.innerHTML.includes(file));
    assert.doesNotMatch(ui.diff.innerHTML, /class="diff-column"/);
  }
  for (const change of [{ kind: 'add', path: 'scheme ls' }, { kind: 'modify', path: 'no-such-command' }]) {
    const ui = await loadApp({ dataOverrides: { 'client-plan.json': { changes: [change] } } });
    assert.match(ui.diff.innerHTML, /client-plan\.json/);
    assert.ok(ui.diff.innerHTML.includes(change.path));
    assert.doesNotMatch(ui.diff.innerHTML, /class="diff-column"/);
  }
});

test('fetch failure details are escaped', async () => {
  const ui = await loadApp({ failedFile: 'command-notes.json', fetchError: '<img src=x>' });
  assert.match(ui.diff.innerHTML, /&lt;img src=x&gt;/);
  assert.doesNotMatch(ui.diff.innerHTML, /<img/);
});
