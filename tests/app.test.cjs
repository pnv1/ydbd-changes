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
    setAttribute(name, value) { this.attributes[name] = value; },
    dispatch(name, event = {}) { listeners.get(name)?.(event); }
  };
}

async function loadApp({ failedFile, fetchError, dataOverrides = {} } = {}) {
  const elements = new Map([
    ['#diff', element()],
    ['#description-toggle', element()],
    ['#proposal-summary', element()],
    ['#target-heading', element()],
    ['#target-legend', element()],
    ['#quarter-controls', element()]
  ]);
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
  return {
    app: context.app,
    diff,
    elements,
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
}

function commandPaths(nodes, parent = '') {
  return nodes.flatMap(node => {
    const current = [parent, node.name].filter(Boolean).join(' ');
    return [current, ...commandPaths(node.children || [], current)];
  });
}

const recoveredNotes = [
  ['admin blobstorage genconfig static', /kikimr_slice/i, /distconf/i],
  ['admin console', /NBS/, /Усенко/],
  ['admin tablet # execute', /DML/, /дежурств/],
  ['admin tablet # scheme-tx', /DDL/],
  ['config validate', /эксплуатац/],
  ['db schema execute', /nilnaz/, /инцидент/],
  ['db schema init', /KIKIMR-12073/]
];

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
    const { left } = ui.app.trees();
    for (const [command, ...facts] of recoveredNotes) {
      const node = left.find(candidate => candidate.path === command);
      const comment = ui.app.commentFor(node, 'before');
      assert.ok(comment, `${mode}: ${command}`);
      assert.equal(comment.context, ui.app.notes[command].text);
      for (const fact of facts) assert.match(comment.context, fact, `${mode}: ${command}`);
      assert.equal(ui.app.commentFor(node, 'after'), null);
    }
    const execute = ui.app.notes['admin tablet # execute'];
    assert.ok(execute.links.some(link => link.url.includes('change-scheme-limits#actions')));
    assert.ok(ui.app.notes['db schema init'].links.some(link => link.url.includes('KIKIMR-12073')));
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
      assert.equal(comment?.context, note.text, `${mode}: ${command}`);
    }
  }
});

test('special decisions retain distconf and no-replacement exceptions', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { left } = ui.app.trees();
    const comment = command => ui.app.commentFor(left.find(node => node.path === command), 'before');
    assert.match(comment('admin blobstorage genconfig static').reason, /distconf/);
    for (const command of ['db minikql', 'db schema init']) {
      assert.equal(comment(command).replacement, 'Нет');
      assert.match(comment(command).reason, /без замены/);
    }
    if (mode === 'near-term') assert.doesNotMatch(comment('db schema').reason, /после переноса/);
  }
});

test('target help has five root branches and shows the proposed internal command', async () => {
  const ui = await loadApp();
  ui.mode('target');
  assert.deepEqual(Array.from(ui.app.trees().right, node => node.path), [
    'ydbd', 'server', 'client', 'internal', 'internal schema', 'internal schema execute',
    'config', 'config validate', 'blobstorage',
    'blobstorage disk', 'blobstorage disk info', 'blobstorage disk format',
    'blobstorage disk obliterate'
  ]);
  const { left, right, lines } = ui.app.trees();
  assert.equal(right[0].childCount, 5);
  assert.ok(!right.some(node => node.path === 'admin'));
  assert.ok(!right.some(node => node.path.startsWith('client ')), 'no second manually maintained CLI tree');
  assert.ok(!left.some(node => node.path === 'client'));
  const clientLine = lines.find(line => line.right?.path === 'client');
  assert.equal(clientLine.type, 'added');
  assert.equal(clientLine.left, null);
  assert.equal(clientLine.right.change.action, 'add');
  assert.equal(clientLine.right.collapsible, false, 'no fake child or empty collapse control');
  assert.match(clientLine.right.subtreeSummary, /полное дерево YDB CLI, включая admin/);
  assert.doesNotMatch(ui.diff.innerHTML, /data-collapse="client"/);
  assert.doesNotMatch(ui.diff.innerHTML, /class="child-count">0<\/span>/);
});

test('both proposals show the tentative replacement, not a change to the original snapshot', async () => {
  const ui = await loadApp();
  for (const mode of ['near-term', 'target']) {
    ui.mode(mode);
    const { left, right } = ui.app.trees();
    const replacement = 'internal schema execute';
    const old = left.find(node => node.path === 'db schema execute');
    assert.ok(ui.app.commentFor(old, 'before').replacement.includes('ydbd ' + replacement));
    assert.ok(!left.some(node => node.path === replacement));
    assert.ok(!right.some(node => node.path === old.path));
    assert.match(right.find(node => node.path === replacement).subtreeSummary, /предварительное имя/);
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

test('client subtree summary remains visible independently of optional descriptions', async () => {
  const ui = await loadApp();
  const toggle = ui.elements.get('#description-toggle');
  for (const descriptions of [false, true, false]) {
    toggle.checked = descriptions;
    toggle.dispatch('change');
    ui.mode('target');
    assert.equal(ui.diff.classList.contains('hide-descriptions'), !descriptions);
    assert.match(ui.diff.innerHTML, /class="[^"]*\bsubtree-summary\b[^"]*">[^<]*полное дерево YDB CLI, включая admin<\/span>/);
    assert.doesNotMatch(ui.diff.innerHTML, /class="command-description">полное дерево YDB CLI/);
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
  target.targetNodes.client.subtreeSummary = '<img src=x onerror="bad()"> & summary';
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
    assert.equal(right.some(node => node.path === 'client scheme cp'), mode === 'near-term');
    assert.equal(ui.elements.get('#quarter-controls').hidden, mode !== 'near-term');
    assert.equal(ui.elements.get('#target-legend').hidden, mode !== 'target');
    assert.equal(JSON.stringify(ui.app.current), JSON.stringify(JSON.parse(baseline)));
  }
  ui.click('collapse', 'ydbd');
  const collapsed = ui.app.trees();
  assert.equal(collapsed.left.length, 1);
  assert.equal(collapsed.right.length, 1);
  assert.equal(collapsed.right[0].childCount, 5);
  assert.match(ui.diff.innerHTML, /class="child-count">5<\/span>/);
  ui.click('collapse', 'ydbd');
  assert.equal(ui.app.trees().right.length, 13);
});

test('Q4 uses red for paths leaving help and neutral for retained legacy paths', async () => {
  const ui = await loadApp();
  const { right, lines } = ui.app.trees();
  assert.ok(!right.some(node => node.path === 'blobstorage'));
  for (const command of ['server', 'admin blobstorage disk', 'admin blobstorage config init',
    'admin blobstorage config invoke', 'admin blobstorage genconfig static', 'admin console',
    'admin tablet fill', 'config', 'config validate']) {
    const row = lines.find(line => line.left?.path === command);
    assert.equal(row?.right?.path, command);
    assert.equal(row.type, 'same', command);
  }
  for (const command of ['cms', 'db', 'db minikql', 'db schema describe', 'db schema execute',
    'admin blobstorage config propose storage-pools', 'admin debug', 'admin database',
    'admin tablet # execute', 'admin tablet drain', 'whoami', 'discovery list']) {
    const row = lines.find(line => line.left?.path === command);
    assert.equal(row?.right, null, command);
    assert.equal(row.type, 'removed', command);
  }
  const invoke = lines.find(line => line.left?.path === 'admin blobstorage config invoke');
  const comment = ui.app.commentFor(invoke.left, 'before');
  assert.equal(comment.action, 'note', 'no Q4 deprecation of invoke');
  assert.match(comment.reason, /public API.*BSController/);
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
    'client admin database alter', 'client admin cluster maintenance create']) {
    assert.ok(lines.some(line => line.right?.path === path && line.type === 'added'), path);
  }
  for (const path of ['client admin node fill', 'client scheme attribute', 'client admin cluster maintenance approve',
    'client admin cluster reassign-tablets', 'client admin bs', 'client admin bs vdisk evict']) {
    assert.ok(!lines.some(line => line.right?.path === path), path);
  }
});

test('reference block covers the left client, its gaps and comments, but not native commands', async () => {
  const ui = await loadApp();
  const rowFor = path => ui.diff.innerHTML.split('<div class="diff-row')
    .find(row => row.includes('data-path="' + path + '"'));
  assert.match(rowFor('client'), /^ client-reference-row">[\s\S]*В текущем ydbd этой ветки нет/);
  assert.match(rowFor('client scheme cp'), /^ client-reference-row">\s*<div class="diff-cell empty"/);
  assert.doesNotMatch(rowFor('db schema execute'), /client-reference-row/);
  ui.click('comment', 'near-term:after:client scheme cp');
  assert.match(ui.diff.innerHTML, /class="diff-row inline-comment-row client-reference-row"/);
  ui.mode('target');
  assert.doesNotMatch(ui.diff.innerHTML, /client-reference-row/);
});

test('Q4 expands only affected client branches initially and preserves manual folding', async () => {
  const ui = await loadApp();
  const { left, right } = ui.app.trees();
  for (const side of [left, right]) {
    for (const path of ['client', 'client scheme', 'client admin database', 'client discovery'])
      assert.equal(side.find(node => node.path === path)?.collapsed, false, path);
    for (const path of ['client config', 'client tools', 'client admin database attribute', 'client admin node config'])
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
    assert.match(ui.diff.innerHTML, /inline-comment-cell" aria-hidden="true"/);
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
  const after = right.find(node => node.path === 'blobstorage disk info');
  assert.equal(ui.app.commentFor(before, 'before'), null);
  assert.equal(ui.app.commentFor(after, 'after').context, 'Disk info stays local.');
  ui.click('comment', 'target:after:blobstorage disk info');
  assert.equal((ui.diff.innerHTML.match(/<article class="inline-comment /g) || []).length, 1);
  assert.match(ui.diff.innerHTML, /Disk info stays local\./);
});

test('the legacy admin console starts folded and opens on both sides', async () => {
  const ui = await loadApp();
  const check = (nodes, collapsed) => {
    assert.equal(nodes.find(node => node.path === 'admin console').collapsed, collapsed);
    assert.equal(nodes.some(node => node.path === 'admin console config'), !collapsed);
  };
  ui.mode('target');
  check(ui.app.trees().left, true);
  ui.mode('near-term');
  for (const collapsed of [true, false]) {
    const { left, right } = ui.app.trees();
    check(left, collapsed);
    check(right, collapsed);
    if (collapsed) ui.click('collapse', 'admin console');
  }
});

test('collapse stays synchronized, including the moved disk subtree across horizons', async () => {
  const ui = await loadApp();
  const source = 'admin blobstorage disk';
  ui.click('collapse', source);
  let trees = ui.app.trees();
  for (const side of [trees.left, trees.right]) {
    assert.equal(side.find(node => node.path === source).collapsed, true);
    assert.ok(!side.some(node => node.path.startsWith(`${source} `)));
  }
  ui.mode('target');
  trees = ui.app.trees();
  assert.equal(trees.left.find(node => node.path === source).collapsed, true);
  assert.equal(trees.right.find(node => node.path === 'blobstorage disk').collapsed, true);
  assert.ok(!trees.right.some(node => node.path.startsWith('blobstorage disk ')));
  ui.click('collapse', source);
  trees = ui.app.trees();
  assert.ok(trees.left.some(node => node.path === `${source} info`));
  assert.ok(trees.right.some(node => node.path === 'blobstorage disk info'));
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
