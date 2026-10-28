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
    ['#target-heading', element()]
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
        const before = markTree(cloneTree(currentState.commands));
        const after = buildTargetTree(before);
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

test('target help has four root branches and a compact common-client subtree', async () => {
  const ui = await loadApp();
  ui.mode('target');
  assert.deepEqual(Array.from(ui.app.trees().right, node => node.path), [
    'ydbd', 'server', 'client', 'config', 'config validate', 'blobstorage',
    'blobstorage disk', 'blobstorage disk info', 'blobstorage disk format',
    'blobstorage disk obliterate'
  ]);
  const { left, right, lines } = ui.app.trees();
  assert.equal(right[0].childCount, 4);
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
    assert.ok(!left.some(node => node.path === 'client'));
    assert.equal(right.filter(node => node.path === 'client').length, mode === 'target' ? 1 : 0);
    assert.equal(JSON.stringify(ui.app.current), JSON.stringify(JSON.parse(baseline)));
  }
  ui.click('collapse', 'ydbd');
  const collapsed = ui.app.trees();
  assert.equal(collapsed.left.length, 1);
  assert.equal(collapsed.right.length, 1);
  assert.equal(collapsed.right[0].childCount, 4);
  assert.match(ui.diff.innerHTML, /class="child-count">4<\/span>/);
  ui.click('collapse', 'ydbd');
  assert.equal(ui.app.trees().right.length, 10);
});

test('near-term disk stays yellow in admin; root config remains neutral', async () => {
  const ui = await loadApp();
  const { right, lines } = ui.app.trees();
  assert.ok(!right.some(node => node.path === 'client'), 'embedding is not claimed complete in the near-term view');
  assert.ok(!right.some(node => node.path === 'blobstorage'));
  assert.ok(right.some(node => node.path === 'admin blobstorage disk'));
  assert.equal(lines.find(line => line.left?.path === 'admin blobstorage disk').type, 'deprecated');
  assert.equal(lines.find(line => line.left?.path === 'config').type, 'same');
  assert.equal(lines.find(line => line.left?.path === 'config validate').type, 'same');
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

test('fetch failure details are escaped', async () => {
  const ui = await loadApp({ failedFile: 'command-notes.json', fetchError: '<img src=x>' });
  assert.match(ui.diff.innerHTML, /&lt;img src=x&gt;/);
  assert.doesNotMatch(ui.diff.innerHTML, /<img/);
});
