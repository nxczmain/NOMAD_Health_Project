'use strict';

let developerResponse;
let developerScan;
let developerSignIn = 0;

function rememberDeveloperResponse(snapshot) {
  if (developerMode() && snapshot.signIn === developerSignIn) {
    developerResponse = {...snapshot,owner:session,environment:environment().name,time:new Date()};
  }
}

function clearDeveloperTools() {
  developerSignIn++;
  developerResponse = undefined;
  developerScan?.abort();
}

function developerPassages(title, passages) {
  if (!passages?.length) return '';
  return '<h3>'+escape(title)+'</h3><ol class="developer-passages">'+passages.map(source => {
    const document = source.id && library.find(item => item.id === source.id);
    const page = Number.isInteger(source.page) ? ' · PDF page '+source.page : '';
    const jump = document ? button('Open passage','developer-open-passage','compact',
      'data-id="'+escape(document.id)+'" data-page="'+escape(source.page ?? '')+'" data-start="'+escape(source.start ?? '')+
      '" data-end="'+escape(source.end ?? '')+'"') : documentTarget(source);
    return '<li><strong>'+escape(source.title)+escape(page)+'</strong>'+jump+
      (source.text ? '<p>'+escape(source.text.slice(0,650))+'</p>' : '')+'</li>';
  }).join('')+'</ol>';
}

function inspectResponseButton(turn) {
  return turn.role === 'assistant' && turn.id && developerMode() ?
    button('Inspect response','developer-inspect-response','voice-button','data-id="'+escape(turn.id)+'"') : '';
}

function openResponseInspector(replyId) {
  if (!developerMode()) return;
  const capture = developerResponse?.owner === session && (!replyId || developerResponse.reply?.id === replyId) ?
    developerResponse : null;
  const target = replyId || capture?.reply?.id;
  const records = state.conversations || [];
  const matches = turn => turn.role === 'assistant' && turn.id === target;
  const saved = target ? records.findLast(matches) || chat.findLast(matches) :
    !capture ? records.findLast(turn => turn.role === 'assistant' && turn.env === state.env) : null;
  const last = capture ? {...capture,reply:saved || capture.reply} :
    saved ? {reply:saved,mode:saved.mode,time:saved.date,environment:E.environments[saved.env]?.name} : {};
  const {time,environment:stage,mode,route,query,reply,next,question,topic,search,selected,error} = last;
  const interpreter = reply?.interpreter || 'Not recorded';
  const builtInLabel = {
    'Fallback response':'Built-in fallback',
    'Built-in care guidance':'Built-in response',
    'Local Body map':'Built-in response',
    'App guide':'Built-in response',
    'Built-in response':'Built-in response',
    'Search clarification':'Built-in question',
    'Microgravity CPR reference':'Built-in response',
    'Built-in check-in logic':'Built-in check-in wording',
    'Model-selected check-in question':'Built-in check-in wording'
  }[route];
  const modelLabel = reply || capture ? 'Not recorded for this reply' : 'No response available';
  const replyModel = reply?.localModel || builtInLabel || modelLabel;
  const intentLabel = {explain_term:'Explain a term',request_steps:'Give steps',find_information:'Find information',
    report_symptom:'Handle a symptom report',conversation:'Conversation'}[last.goal?.kind];
  const details = [['Mode',mode],['Mission stage',stage],['Time',time instanceof Date ? time.toLocaleString() : time],['Response path',route],
    ['Interpreted route',last.interpreted],['Intent',intentLabel],['Referenced term',last.goal?.term],['Evidence sought',last.goal?.evidenceNeed],
    ['Search terms',search],['Clarification term',last.clarificationTerm || reply?.searchClarification?.term],['Medical interpreter',interpreter],
    ['Reply model',replyModel],['Previous question',question || last.goal?.previousQuestion],['Detected symptom topic',topic],
    ['Next question',next],['Model error',error]];
  const description = capture ? 'Response captured during this sign-in.' : saved ?
    'Model details from the saved reply.' : 'Send a message to Ham or answer a daily check-in question to inspect a response.';
  openModal('Response inspector','<p class="muted">'+description+'</p>'+
    '<dl class="developer-details">'+details.filter(([,value]) => value).map(([label,value]) =>
      '<dt>'+escape(label)+'</dt><dd>'+escape(value)+'</dd>').join('')+'</dl>'+
    (query ? '<h3>Submitted message</h3><p class="developer-text">'+escape(query)+'</p>' : '')+
    (last.preparedQuery ? '<h3>Prepared message</h3><p class="developer-text">'+escape(last.preparedQuery)+'</p>' : '')+
    (reply?.content ? '<h3>Ham’s reply</h3><p class="developer-text">'+escape(AI.clearTags(reply.content))+'</p>' : '')+
    developerPassages('Cited sources',reply?.sources)+developerPassages('Related passages',reply?.related)+
    (selected?.length ? developerPassages('Passages sent for interpretation',selected) :
      capture ? '<p class="muted">No retrieval shortlist was captured for this response path.</p>' : ''));
}

const developerCases = [
  {id:'wellness',title:'DR-33 · “I feel just fine”',answers:['no','I feel just fine'],
    recent:'I slept four hours.', expected:'A wellness answer advances to a routine reading.',
    passes:(check,next) => !check.answers.symptoms && next?.key === 'sleep'},
  {id:'objection',title:'DR-34 · Confusing symptom question',answers:['no','I feel just fine','That question does not make any sense'],
    expected:'Ham clarifies a confusing prompt or avoids asking about an unreported symptom.',
    passes:(check,next) => !check.answers.symptoms && next?.key === 'sleep' && check.clarificationFor === 'sleep'},
  {id:'recall',title:'DR-32 · Previous headache',answers:['no'],recent:'I had a headache yesterday.',
    expected:'The opening question asks how the previous headache is doing.',passes:(_check,next) => /headache today/i.test(next?.prompt || '')},
  {id:'sleep',title:'DR-35 · Interrupted sleep',answers:['no','I feel fine','6 h','I woke up early and could not fall asleep again'],
    expected:'Ham asks what interrupted the sleep and saves the explanation.',
    passes:check => check.values.sleep === 6 && Boolean(check.answers['context-sleep'])},
  {id:'mood',title:'DR-36 · Mood rating control',answers:['no','I feel fine','8 h','96 mg/dL'],
    expected:'Mood uses a rating slider like the existing pain control.',
    passes:(_check,next) => next?.metric?.key === 'mood' && next.metric.min === 1 && next.metric.max === 10},
  {id:'pain',title:'Pain rating reference case',answers:['no','I have a headache'],
    expected:'The next question exposes the pain rating control.',
    passes:(_check,next) => next?.key === 'painIntensity' && Boolean(next.range)},
  {id:'recap',title:'DR-37 · Saved check-in observations',answers:['no','I feel just fine','That question does not make any sense'],
    expected:'The record omits a false symptom and the objection does not become a symptom detail.',
    passes:check => !CI.toEntry(check).details.some(item => ['Symptoms','Symptom follow-up'].includes(item.title))},
  {id:'search-clarification',title:'Search filter · Ambiguous term',query:'What does the checklist say about the seal?'},
  {id:'term-explanation',title:'Search filter · Explain heavy bleeding',query:'What do you mean with heavy bleeding?'},
  {id:'causes',title:'DR-40 / 43 · Possible causes and model roles',stage:'Deep Space',
    query:"I need medical advice. I have been feeling a little bit of nausea, i've been having diharea and have been bomiting lately. what could be causing this?"}
];

function openTestBench() {
  openModal('Test bench','<p>Try reported scenarios with synthetic answers. Test runs leave crew records, alerts and live conversations intact.</p>'+
    '<form id="developer-bench-form">'+field('Scenario','<select name="scenario">'+
      developerCases.map(item => '<option value="'+item.id+'">'+escape(item.title)+'</option>').join('')+
      '<option value="custom">Custom check-in</option><option value="search">Custom library query</option><option value="reply">Custom local model reply</option></select>')+
    field('Custom input','<textarea name="sample" rows="4" maxlength="2200" placeholder="Enter one answer per line for a check-in, or a single question for a document test."></textarea>')+
    '<button class="button primary" type="submit">Run test</button></form><div id="developer-bench-results" aria-live="polite"></div>');
}

async function runDeveloperBench(form) {
  if (!developerMode()) return;
  const target = $('developer-bench-results');
  const {scenario,sample} = form.elements;
  const text = sample.value.trim();
  const fixture = developerCases.find(item => item.id === scenario.value);
  if (!fixture && !text) {
    target.textContent = 'Enter some test input.';
    return;
  }
  if (scenario.value === 'reply' || fixture?.query) return runDeveloperModelTest(form,target,fixture?.query || text,fixture?.stage);
  if (scenario.value === 'search') {
    const passages = AI.findPassages(text,[],library,'',environment().name);
    target.innerHTML = '<p>Keyword retrieval preview for the current mission stage. This test does not call Ollama.</p>'+
      (developerPassages('Top matching passages',passages) || '<p>No matching passages were found.</p>');
    return;
  }
  let check = CI.create(state.env,E.dateKey(),null,null,{name:'Demo crew member',recentConcern:fixture?.recent});
  const turns = [];
  for (const answer of fixture?.answers || text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0,20)) {
    const prompt = CI.question(check);
    if (!prompt || CI.urgent(check)) break;
    const kind = CI.emergencyKind(answer);
    check = kind ? CI.interrupt(check,prompt,answer,kind) : CI.apply(check,prompt,answer,false);
    turns.push([prompt.prompt,answer]);
  }
  const next = CI.urgent(check) ? null : CI.question(check);
  const status = fixture?.passes ? fixture.passes(check,next) ? 'Pass' : 'Needs attention' : 'Review manually';
  const saved = CI.toEntry(check).details;
  const rating = next?.metric?.key === 'mood' || next?.range ? ratingRange('sample-rating','',next?.metric?.key === 'mood') : '';
  target.innerHTML = '<h3>'+status+'</h3>'+(fixture ? '<p>'+escape(fixture.expected)+'</p>' : '')+
    '<p class="muted">Offline check-in logic. Model-driven follow-up selection and wording are not run here.</p>'+
    '<ol class="developer-passages">'+turns.map(([prompt,answer]) =>
      '<li><strong>'+escape(prompt)+'</strong><br>'+escape(answer)+'</li>').join('')+'</ol>'+
    '<p><strong>'+escape(CI.urgent(check) ? 'Emergency path in test data' : next?.prompt || 'Check-in complete')+'</strong></p>'+rating+
    '<h3>Record preview</h3>'+(saved.length ? '<ul>'+saved.map(item =>
      '<li><strong>'+escape(item.title)+':</strong> '+escape(CI.describeObservation(item.answer,item.title))+'</li>').join('')+'</ul>' :
      '<p class="muted">No observations generated.</p>');
}

async function runDeveloperModelTest(form,target,question,stage = environment().name) {
  const generation = developerSignIn;
  const submit = form.querySelector('[type="submit"]');
  const current = () => developerMode() && developerSignIn === generation && $('modal').open && form.isConnected;
  submit.disabled = true;
  target.textContent = 'Running a local document-answer test with no crew history…';
  let selected;
  let searchUsed;
  try {
    if (missionIndexing) await missionIndexing;
    if (!current()) return;
    const plan = AI.searchClarification(question,library) ? undefined : await AI.interpretMessage(question,[],stage,library).catch(() => undefined);
    if (!current()) return;
    const intent = AI.chatIntent(question,[]);
    const scope = intent.current ? 'current' : '';
    const search = plan?.search || intent.search;
    const reply = await AI.answer(question,[],library,{activeEnvironment:stage},search,
      !!intent.procedure || plan?.responseMode === 'procedure' || (!search && !scope),scope,false,plan,
      (sources,terms) => { selected = sources; searchUsed = terms; });
    if (!current()) return;
    target.innerHTML = '<h3>Model test result</h3><p class="muted">Document-answer test. The live alert flow and crew history are excluded.</p>'+
      '<dl class="developer-details"><dt>Mission stage</dt><dd>'+escape(stage)+'</dd><dt>Response format</dt><dd>'+
      (reply.searchClarification ? 'Clarification needed' : plan?.goal?.kind === 'explain_term' ? 'Term explanation' : reply.steps?.length ? 'Procedure' : 'Paragraph')+'</dd>'+
      (searchUsed ? '<dt>Search terms</dt><dd>'+escape(searchUsed)+'</dd>' : '')+'<dt>Medical interpreter</dt><dd>'+escape(reply.interpreter || 'Not recorded')+
      '</dd><dt>Reply model</dt><dd>'+escape(reply.localModel || 'Not recorded')+'</dd></dl>'+
      '<p class="developer-text">'+escape(AI.clearTags(reply.text))+'</p>'+
      developerPassages('Cited sources',reply.sources)+developerPassages('Passages sent for interpretation',selected);
  } catch (error) {
    if (current()) target.textContent = 'The local test could not complete. '+error.message;
  } finally {
    if (current()) submit.disabled = false;
  }
}

async function checkLibraryFiles(items, check) {
  let next = 0;
  await Promise.all(Array.from({length:Math.min(8,items.length)},async () => {
    while (next < items.length) await check(items[next++]);
  }));
}

async function scanDeveloperLibrary(entries, signal, progress) {
  const inspect = {bundle:0,active:entries.length,manual:0,checked:0,assets:0,issues:[]};
  inspect.manual = entries.filter(item => item.revision === 'manual').length;
  const active = new Map(entries.filter(item => item.revision !== 'manual').map(item => [item.relative,item]));
  const issue = (path, problem) => inspect.issues.push({path,problem});
  const options = {cache:'no-store',signal};
  let root = 'knowledge';
  let response = await fetch(root+'/index.json',options);
  if (response.status === 404) {
    root = 'starter-library';
    response = await fetch(root+'/index.json',options);
  }
  if (!response.ok) throw new Error('The local Markdown index could not be opened (HTTP '+response.status+').');
  const {files,revision} = await response.json();
  if (!Array.isArray(files) || !files.length || typeof revision !== 'string') {
    throw new Error('The local Markdown index has no valid file list or revision.');
  }
  inspect.bundle = files.length;
  const paths = new Set();
  const assets = new Set();
  const bundled = [];
  for (const [index,item] of files.entries()) {
    if (typeof item?.path !== 'string' || !/\.m(?:d|arkdown)$/i.test(item.path) ||
        !/^[a-f0-9]{64}$/i.test(item.hash || '')) {
      issue('Index entry '+(index+1),'Invalid Markdown path or SHA-256.');
      continue;
    }
    const {path} = item;
    const hash = item.hash.toLowerCase();
    const key = path.toLowerCase();
    if (paths.has(key)) issue(path,'Duplicate path in the index.');
    paths.add(key);
    const current = active.get(path);
    if (!current) issue(path,'Missing from Ham’s active library.');
    else if (current.hash !== hash || current.revision !== revision) issue(path,'Ham has a different cached version.');
    bundled.push({path,hash});
  }
  let finished = 0;
  await checkLibraryFiles(bundled,async ({path,hash}) => {
    signal.throwIfAborted();
    try {
      const file = await fetch(root+'/files/'+hash+'.md',options);
      if (!file.ok) {
        issue(path,'Markdown file unavailable (HTTP '+file.status+').');
        return;
      }
      const bytes = await file.arrayBuffer();
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))]
        .map(value => value.toString(16).padStart(2,'0')).join('');
      if (digest !== hash) {
        issue(path,'Markdown SHA-256 does not match the index.');
        return;
      }
      inspect.checked++;
      const markdown = new TextDecoder().decode(bytes);
      if (!markdown.trim()) issue(path,'Markdown is empty.');
      const pageNumbers = [...markdown.matchAll(/^## PDF page (\d+)[^\S\n]*$/gm)].map(match => Number(match[1]));
      if (pageNumbers.some((page,i) => page < 1 || i > 0 && page <= pageNumbers[i-1])) {
        issue(path,'PDF page markers repeat or are out of order.');
      }
      const original = /^Original PDF:\s*(knowledge\/originals\/[a-f0-9]{64}\.pdf)[^\S\n]*$/im.exec(markdown)?.[1];
      if (original) assets.add(original);
      for (const [,asset] of markdown.matchAll(/^!\[[^\]\n]*\]\((knowledge\/pages\/[\w-]+\.png)\)[^\S\n]*$/gm)) assets.add(asset);
    } catch (error) {
      if (signal.aborted) throw error;
      issue(path,'Could not read the Markdown file.');
    } finally {
      finished++;
      if (finished % 25 === 0 || finished === bundled.length) progress('Checking Markdown '+finished+' / '+bundled.length+'…');
    }
  });
  for (const path of active.keys()) {
    if (root === 'knowledge' && !paths.has(path.toLowerCase())) issue(path,'Cached bundled document is absent from the index.');
  }
  progress('Checking bundled PDFs and page images…');
  await checkLibraryFiles([...assets],async path => {
    signal.throwIfAborted();
    try {
      const file = await fetch(path,{...options,method:'HEAD'});
      if (file.ok) inspect.assets++;
      else issue(path,'Bundled asset unavailable (HTTP '+file.status+').');
    } catch (error) {
      if (signal.aborted) throw error;
      issue(path,'Could not verify the bundled asset.');
    }
  });
  inspect.issues.sort((a,b) => a.path.localeCompare(b.path));
  return inspect;
}

async function openLibraryVerifier() {
  if (developerScan) return;
  const owner = session;
  const controller = new AbortController();
  developerScan = controller;
  openModal('Library verifier','<p>Checks the installation’s Markdown hashes, Ham’s active index and bundled PDF and page-image links. User-imported files are counted separately.</p>'+
    '<div id="developer-library-results" aria-live="polite">Waiting for the library…</div>');
  const dialog = $('modal');
  const target = $('developer-library-results');
  const current = () => session === owner && developerMode() && dialog.open && target.isConnected && !controller.signal.aborted;
  const progress = message => { if (current()) target.textContent = message; };
  const closeScan = () => { if (!dialog.open || !target.isConnected) controller.abort(); };
  dialog.addEventListener('close',closeScan);
  try {
    if (missionIndexing) await missionIndexing;
    if (!current()) return;
    const result = await scanDeveloperLibrary(library,controller.signal,progress);
    if (!current()) return;
    const {bundle,active,manual,checked,assets,issues} = result;
    target.innerHTML = '<p><strong>'+checked+' / '+bundle+' bundled Markdown files verified.</strong> '+
      active+' active documents, including '+manual+' imported without bundle hashes. '+assets+' bundled PDF or image links reachable.</p>'+
      (issues.length ? '<h3>'+issues.length+' findings</h3><ul class="developer-passages">'+issues.map(item =>
        '<li><strong>'+escape(item.path)+'</strong><br>'+escape(item.problem)+'</li>').join('')+'</ul>' :
        '<p>No integrity or local-link issues found.</p>');
  } catch (error) {
    if (current()) target.textContent = error.message;
  } finally {
    dialog.removeEventListener('close',closeScan);
    if (developerScan === controller) developerScan = undefined;
  }
}

function developerTool(control) {
  const action = control.dataset.action;
  if (!action.startsWith('developer-')) return false;
  if (!developerMode()) return true;
  if (action === 'developer-inspector') openResponseInspector();
  if (action === 'developer-inspect-response') openResponseInspector(control.dataset.id);
  if (action === 'developer-bench') openTestBench();
  if (action === 'developer-library') void openLibraryVerifier();
  if (action === 'developer-open-passage') {
    $('modal').close();
    openDocument(control.dataset);
  }
  return true;
}
