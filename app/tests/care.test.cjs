const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {randomUUID} = require('node:crypto');
const {test} = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname,'..');
const catalog = JSON.parse(fs.readFileSync(path.join(root,'medical-catalog.json'),'utf8'));
const source = name => fs.readFileSync(path.join(root,name),'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function load(respond) {
  const calls = [];
  let receive;
  const preferences = new Map();
  const context = vm.createContext({setTimeout,clearTimeout,structuredClone,crypto:{randomUUID},
    fetch:async () => ({ok:true,json:async()=>catalog}),
    localStorage:{getItem:key=>preferences.get(key),setItem:(key,value)=>preferences.set(key,value)},
    chrome:{webview:{addEventListener(_name,listener){ receive=listener; },postMessage(raw){
      if (!raw.startsWith('astra-ai\n')) { calls.push({export:raw}); return; }
      const {id,body} = JSON.parse(raw.slice('astra-ai\n'.length));
      calls.push(body);
      queueMicrotask(()=>{
        const result = respond?.(body);
        receive({data:{channel:'astra-ai',id,result:result && JSON.stringify(result),error:result ? undefined : 'Offline'}});
      });
    }}}});
  for(const name of ['engine.js','ham-language.js','check-in.js','care.js','care-priority.js','assistant.js']) {
    let code = source(name);
    if (name === 'assistant.js') code = code.replace('return { model, clinicalModel:','return { markdownEntry, model, clinicalModel:');
    vm.runInContext(code,context);
  }
  return {context,calls,CI:context.NetinCheckIn,Care:context.MissionCare,AI:context.AstraAssistant};
}

function appFunction(name) {
  const code = source('app.js');
  const start = code.search(new RegExp('^(?:async )?function '+name+'\\(','m'));
  const next = /\n(?:async )?function /g;
  next.lastIndex=start+1;
  assert.ok(start>=0,name);
  return code.slice(start,next.exec(code)?.index ?? code.length);
}

function workspace(context) {
  vm.runInContext(`
    const E=AstraEngine, AI=AstraAssistant, CI=NetinCheckIn;
    let state={env:'orbit',body:[],records:[],conversations:[],profile:{name:'Crew',medical:'Officer'},drafts:{}};
    const session={key:'test'};
    let saveSucceeds=true;
    const save=next=>{if(!saveSucceeds)return false;state=next;return true;};
    const render=()=>{};
    const notify=()=>{};
    let sampleToday;
    const today=()=>sampleToday;
    const formatDay=value=>value;
    const escape=(value='')=>String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    const button=(label,action)=>'<button data-action="'+action+'">'+label+'</button>';
    const FormData=function(form){this.get=key=>form[key];this[Symbol.iterator]=function*(){for(const [key,value] of Object.entries(form))if(typeof value==='string')yield [key,value];};};
  `,context);
  vm.runInContext(source('workspace.js'),context);
}

test('saving a body-map symptom clears selection only after a successful save',()=>{
  const {context}=load();workspace(context);
  vm.runInContext(`bodySelection.set('front:rarm',{side:'front',region:'rarm'});
    workspaceSubmit({id:'body-form',symptom:'pain',intensity:'7',notes:'Right arm after lifting'});`,context);
  assert.equal(vm.runInContext('bodySelection.size',context),0);
  vm.runInContext(`bodySelection.set('front:larm',{side:'front',region:'larm'});
    workspaceSubmit({id:'body-form',symptom:'pain',intensity:'2',notes:'Left arm'});`,context);
  const body=plain(vm.runInContext('state.body',context));
  assert.equal(body.length,2);
  assert.equal(body.find(item=>item.region==='rarm').intensity,7);
  vm.runInContext(`saveSucceeds=false;bodySelection.set('front:head',{side:'front',region:'head'});
    workspaceSubmit({id:'body-form',symptom:'pain',intensity:'3',notes:'Head'});`,context);
  assert.equal(vm.runInContext('bodySelection.size',context),1);
  assert.equal(vm.runInContext('state.body.length',context),2);
});

test('body records appear in follow-ups before a daily check-in exists',()=>{
  const {context}=load();workspace(context);
  vm.runInContext(`state.body=[{env:'orbit',date:'2026-11-19',region:'rarm',side:'front',symptom:'injury',intensity:null,notes:'I broke my right arm'}];`,context);
  const html=vm.runInContext('medicalFlags(null)',context);
  assert.match(html,/Right arm/);
  assert.match(html,/I broke my right arm/);
  assert.match(html,/Medical review/);
  assert.doesNotMatch(html,/null\/10/);
});

test('a drill clarification retires its matching chat alert and preserves real emergencies and the original report',()=>{
  const {context}=load();workspace(context);
  vm.runInContext(`const alert={incidentId:'incident',id:'incident',urgent:true,urgentKind:'unresponsive',date:E.dateKey(),env:'orbit',mode:'chat',role:'assistant',content:'Emergency instructions'};
    state.urgentAlert=alert;state.conversations=[alert];state.dailyFlow={date:E.dateKey(),check:'urgent'};`,context);
  vm.runInContext(`reclassifyDrillAlert('This is a drill. But right now he cannot breathe.','medical','chat',[alert])`,context);
  assert.ok(vm.runInContext('activeEmergency()',context));
  vm.runInContext(`reclassifyDrillAlert('its just a drill','','mental',[alert])`,context);
  assert.ok(vm.runInContext('activeEmergency()',context));
  vm.runInContext(`reclassifyDrillAlert('its just a drill','','chat',[alert])`,context);
  assert.equal(vm.runInContext('activeEmergency()',context),undefined);
  assert.equal(vm.runInContext('state.dailyFlow.check',context),'pending');
  assert.equal(vm.runInContext('state.conversations.length',context),1);
  assert.equal(vm.runInContext('state.dismissedAlerts[0].reason',context),'Clarified as a drill');
});

test('a legacy check-in and its matching incident share one urgent priority',()=>{
  const {context}=load(); workspace(context);
  vm.runInContext(`sampleToday={env:state.env,values:{impact:'urgent'}};
    state.urgentAlert={mode:'check',env:state.env,date:E.dateKey(),incidentId:'one'};
    state.dailyFlow={date:E.dateKey(),check:'urgent'};`,context);
  const alerts=vm.runInContext('emergencyAlerts()',context);
  assert.deepEqual(plain(alerts.map(alert=>alert.id)),['one']);
});


test('Body map questions distinguish saved pain from an unrecorded discomfort in the same area',()=>{
  const {Care}=load();
  const state={env:'orbit',body:[]};
  const report=(id,content)=>({role:'user',content,env:'orbit',date:'2026-11-25',id,mode:'physical'});
  const pain=report('pain','I have pain in my stomach, 4/10.');
  const captured=Care.captureBodyStatus(state,pain.content,pain);
  state.body=captured.body;
  pain.bodyMapActivity=captured.activity;
  assert.deepEqual(plain(pain.bodyMapActivity.recordIds),[state.body[0].id]);
  assert.deepEqual(plain(Care.captureBodyStatus(state,pain.content,pain).activity.recordIds),[state.body[0].id]);

  const discomfort=report('discomfort','I feel discomfort in my stomach.');
  const skipped=Care.captureBodyStatus(state,discomfort.content,discomfort);
  assert.equal(skipped.body,state.body);
  assert.equal(skipped.activity.reason,'uncategorized');
  discomfort.bodyMapActivity=skipped.activity;
  state.conversations=[pain,discomfort];

  const question="Why didn't you record my stomach discomfort in Body map?";
  assert.equal(Care.bodyMapRequest(question,[]),'status');
  assert.match(Care.bodyMapReply(state,'status',question),/automatically.*Other.*What changed/);
  assert.equal(Care.bodyMapRequest("Didn't you record that?",[discomfort]),'status');
  assert.equal(Care.bodyMapRequest("Why didn't you record it?",[discomfort]),'status');
  const saved='Did you save my stomach pain in Body map?';
  assert.match(Care.bodyMapReply(state,'status',saved),/pain in the abdomen \(4\/10\)/);
  const spanish='¿Por qué no guardaste mi malestar en el mapa corporal?';
  assert.equal(Care.bodyMapRequest(spanish,[discomfort]),'status');
  assert.match(Care.bodyMapReply(state,'status',spanish,[discomfort]),/choose Other/);
  assert.equal(Care.bodyMapRequest('What issues do i have reported?',[]),'list');
  assert.equal(Care.bodyMapRequest('What symptoms have I logged in the Body map?',[]),'list');
  assert.match(Care.bodyMapReply(state,'list','What issues do I have reported?'),/pain in the abdomen \(4\/10\)/);
  assert.match(Care.bodyMapReply({...state,env:'transit'},'status',saved),/no matching entry/);
  assert.match(Care.bodyMapReply({...state,env:'transit'},'list','What issues do I have reported?'),/no active entries/);
  assert.equal(state.body.length,1);
});

test('Body map explains legacy reports without inventing a reason or linking an unrelated manual symptom',()=>{
  const {Care}=load();
  const message="Why didn't you log my headache in Body map?";
  const legacy={role:'user',content:'I have a headache.',env:'orbit'};
  const manual={id:'manual',date:'2026-11-25',env:'orbit',region:'head',side:'front',symptom:'pain',intensity:3};
  const state={env:'orbit',body:[manual],conversations:[legacy]};
  assert.match(Care.bodyMapReply(state,'status',message),/there is no saved reason/);
  assert.match(Care.bodyMapReply({...state,conversations:[]},'status',message),/headache \(3\/10\)/);
  assert.equal(Care.bodyMapRequest('Where can I find the Body map?',[]),'guide');
  assert.match(Care.bodyMapReply(state,'guide','Where can I find the Body map?'),/Select the body area.*\n.*Save symptom/);
  assert.equal(Care.bodyMapRequest('Can I use the Body map to diagnose a headache?',[]),'');
  assert.equal(Care.bodyMapRequest('What are the symptoms of radiation exposure?',[]),'');
});

test('chat capture keeps laterality, explicit intensity and resolution without logging another person or a drill',()=>{
  const {Care}=load();
  let state={env:'orbit',body:[]};
  const turn={id:'one',mode:'physical',date:'2026-11-19'};
  state={...state,body:Care.captureBody(state,'My right arm hurts, 7/10.',turn)};
  assert.equal(state.body[0].region,'rarm');
  assert.equal(state.body[0].intensity,7);
  state={...state,body:Care.captureBody(state,'My left arm hurts.',{...turn,id:'two'},'My right arm hurts.')};
  assert.equal(state.body[0].region,'larm');
  assert.equal(Care.activeBody(state).length,2);
  state={...state,body:Care.captureBody(state,'My right arm no longer hurts.',{...turn,id:'three'})};
  assert.deepEqual(plain(Care.activeBody(state).map(item=>item.region)),['larm']);
  for(const message of ['My crewmate has pain in his right arm.','This is a drill. My right arm hurts.','My arm hurts.','Yesterday my right arm hurt.']) {
    assert.equal(Care.captureBody(state,message,{...turn,id:message}).length,state.body.length,message);
  }
});

test('the sleep clarification keeps the pending question and does not become a reading or answer',()=>{
  const {CI}=load();
  let check=CI.create('orbit','2026-11-19',null);
  check=CI.apply(check,CI.question(check),'no',false);
  check=CI.apply(check,CI.question(check),'none',false);
  check=CI.apply(check,CI.question(check),'4',false);
  const question=CI.question(check);
  assert.equal(question.key,'context-sleep');
  const next=CI.apply(check,question,'what do you mean with waking up?',false);
  assert.deepEqual(plain(next.answers),plain(check.answers));
  assert.deepEqual(plain(next.values),plain(check.values));
  assert.equal(CI.question(next).key,question.key);
  assert.match(next.turns.at(-1).content,/becoming awake/);
  const answered=CI.apply(next,CI.question(next),'I woke up several times.',false);
  assert.equal(answered.clarificationFor,undefined);
  assert.equal(answered.answers['context-sleep'],'I woke up several times.');
  assert.equal(CI.asksQuestion('When I stand up.'),false);
});

test('the actual intake controller answers a clarification without planning the next question',async()=>{
  const {context}=load();workspace(context);
  vm.runInContext(`let current=CI.create('orbit','2026-11-19',null);
    for(const answer of ['no','none','4'])current=CI.apply(current,CI.question(current),answer,false);
    let busy=false,hamChatWork='',missionIndexing,planned=0;
    const draft=()=>current,view=()=> 'home',stopSpeech=()=>{},syncHamPresence=()=>{},developerMode=()=>false;
    const setDraft=next=>{current=next;return true;};
    const prepareIntakeQuestion=()=>{planned++;};
    AI.assessSafety=async()=>'';`,context);
  vm.runInContext(appFunction('submitIntake'),context);
  await vm.runInContext("submitIntake('what do you mean with waking up?')",context);
  assert.equal(vm.runInContext('planned',context),0);
  assert.equal(vm.runInContext('CI.question(current).key',context),'context-sleep');
  await vm.runInContext("submitIntake('I woke several times.')",context);
  assert.equal(vm.runInContext('planned',context),1);
});

test('catalog quantities are traceable reference quantities until onboard stock is confirmed',async()=>{
  const {Care}=load();await Care.loadCatalog();
  const item=Care.supplies({env:'orbit'}).find(entry=>entry.generic==='Ibuprofen');
  assert.equal(item.quantity,null);
  assert.equal(item.referenceQuantity,400);
  assert.match(item.referenceLocation,/White.*B3/);
  assert.equal(item.page,4);
});

test('recording a medication updates stock atomically and retries cannot consume it twice',async()=>{
  const {Care}=load();await Care.loadCatalog();
  const now=new Date('2026-11-19T12:00:00Z');
  const state={env:'orbit',medicalSupplies:[{id:'stock',env:'orbit',name:'Recorded medicine',quantity:3}]};
  const values={id:'dose',name:'Recorded medicine',amount:'One recorded unit',takenAt:'2026-11-19T11:00:00Z',supplyId:'stock',unitsUsed:1,durationHours:2,estimateSource:'Officer instruction'};
  const updated=Care.recordMedication(state,values,now);
  assert.equal(state.medicalSupplies[0].quantity,3);
  assert.equal(updated.medicalSupplies[0].quantity,2);
  assert.equal(updated.medications.length,1);
  assert.equal(updated.medications[0].expectedUntil,'2026-11-19T13:00:00.000Z');
  assert.equal(Care.recordMedication(updated,values,now),updated);
  for(const change of [{unitsUsed:4},{unitsUsed:-1},{durationHours:2,estimateSource:''},{takenAt:'2026-11-20T12:00:00Z'}]) {
    assert.throws(()=>Care.recordMedication(state,{...values,...change},now));
    assert.equal(state.medicalSupplies[0].quantity,3);
  }
});

test('medication notices respect the estimate, mission stage and previous notices',()=>{
  const {Care}=load();
  const state={env:'orbit',medications:[{id:'one',env:'orbit',expectedUntil:'2026-11-19T13:00:00Z'},
    {id:'other',env:'moon',expectedUntil:'2026-11-19T13:00:00Z'}]};
  assert.equal(Care.dueMedications(state,Date.parse('2026-11-19T12:00:00Z')).length,0);
  assert.equal(Care.dueMedications(state,Date.parse('2026-11-19T14:00:00Z')).length,1);
  assert.equal(Care.dueMedications({...state,medicationNotices:['one']},Date.parse('2026-11-19T14:00:00Z')).length,0);
  assert.match(Care.medicationTime(state.medications[0],Date.parse('2026-11-19T14:00:00Z')),/ended/);
});

test('the actual ibuprofen query is answered from its reference page',async()=>{
  const {AI,Care}=load();await Care.loadCatalog();
  const markdown=fs.readFileSync(path.join(root,'..','Investigation (.md)','First Aid','medical_kit_checklist_-_full_release.md'),'utf8');
  const document=AI.markdownEntry('First Aid/medical_kit_checklist_-_full_release.md',markdown,'test','test');
  const result=await AI.answer('tell me the possible side effects of using ibuprofen and the ingesting procedure',[],[document],{},'',false);
  assert.match(result.text,/2015.*oral use/);
  assert.match(result.text,/ringing in the ears/);
  assert.match(result.text,/Take with food/);
  assert.equal(result.sources[0].page,4);
  assert.ok(result.sources[0].start < result.sources[0].end);
});

test('the November 19 misspelled medication report gets intake questions and preserves real danger detection',async()=>{
  const {AI,Care,calls}=load(()=>({kind:'medical',evidence:'i took ibuprofrn'}));
  await Care.loadCatalog();
  assert.equal(await AI.assessSafety('i took ibuprofrn',[]),'');
  assert.equal(calls.length,0);
  assert.equal(AI.chatIntent('i took ibuprofrn',[]).health,true);
  const reply=await AI.answer('i took ibuprofrn',[],[],{});
  assert.match(reply.text,/How much Ibuprofen.*when.*unwanted effects/);
  assert.ok(reply.medicationIntake);
  assert.equal(await AI.assessSafety('I took ibuprofen and my throat is closing.',[]),'medical');
  assert.equal(Care.routineMedicationReport('I took 50 ibuprofen pills.'),null);
});

test('mild swelling and a simple nosebleed do not gain an invented emergency or an echoed answer',async()=>{
  const {AI,calls}=load(()=>({kind:'medical',evidence:'I have a little bit of swelling'}));
  assert.equal(await AI.assessSafety('I have a little bit of swelling',[]),'');
  assert.equal(await AI.assessSafety('my nose is bleeding',[]),'');
  assert.equal(calls.length,0);
  assert.equal(AI.chatIntent('my nose is bleeding',[]).health,true);
  const echo=load(()=>({paragraph:'my nose is bleeding',references:[1]}));
  const reply=await echo.AI.answer('my nose is bleeding',[],[{id:'nose',title:'Nosebleed',excerpts:[{text:'Contact the medical officer for a persistent nosebleed.'}]}],{},'',false,'physical');
  assert.notEqual(reply.text,'my nose is bleeding');
  assert.match(reply.text,/Did it start after an injury/);
  assert.doesNotMatch(AI.physicalFallback('I feel a bit dizzy, what can I take?',{}).text,/You reported|what can I take/);
  assert.equal(await AI.assessSafety('My nose is bleeding and I cannot breathe.',[]),'medical');
});

test('pain medication requests present documented options for officer review with confirmed stock',async()=>{
  const {AI,Care}=load();await Care.loadCatalog();
  const relative='First Aid/medical_kit_checklist_-_full_release.md';
  const markdown=fs.readFileSync(path.join(root,'..','Investigation (.md)',relative),'utf8');
  const document=AI.markdownEntry(relative,markdown,'kit-options','kit-options');
  const ibuprofen=Care.findMedication('ibuprofen');
  const question='I am with the medical officer, but what can I take to endure the pain?';
  assert.equal(AI.chatIntent(question,[]).health,true);
  const result=await AI.answer(question,[],[document],{
    reportedMedicalSupplies:[{name:ibuprofen.name,quantity:9,location:'Recorded locker'}]},'',false);
  assert.match(result.text,/Acetaminophen/);
  assert.match(result.text,/Ibuprofen · 9 units recorded/);
  assert.match(result.text,/medical officer.*review/);
  assert.ok(result.sources.every(source=>[3,4].includes(source.page)));
  assert.doesNotMatch(result.text,/dont take|do not take|\d+ mg/);
});

test('headache medication questions use the kit catalog without an extra pain word',async()=>{
  const {AI,Care,calls}=load();
  await Care.loadCatalog();
  const relative='First Aid/medical_kit_checklist_-_full_release.md';
  const markdown=fs.readFileSync(path.join(root,'..','Investigation (.md)',relative),'utf8');
  const document=AI.markdownEntry(relative,markdown,'kit-options','kit-options');
  const cases=[
    {question:'What can I take for a headache?'},
    {question:'What medicines can I take for a headache?'},
    {question:'What medicines can be taken for a headache?'},
    {question:'hey, im having a little bit of a heaadache, which medication should I take'},
    {question:'¿Qué medicinas se pueden tomar para el dolor de cabeza?'},
    {question:'I have a headache. What can I take?'},
    {question:'What can I take?',history:[{role:'user',content:'I have a headache.'}]},
  ];
  for (const {question,history=[]} of cases) {
    const intent=AI.chatIntent(question,history);
    assert.equal(intent.health,true,question);
    const result=await AI.answer(intent.current || question,history,[document],{},'',false);
    assert.equal(result.inventory,true,question);
    assert.ok(result.sources.length > 0,question);
  }
  assert.equal(calls.length,0);
  const historical = {id:'historical',title:'Historical checklist',excerpts:[{text:'Headache treatment was listed in the archived checklist.'}]};
  const missingKit = await AI.answer('Which medication should I take for a headache?',[],[historical],{},'',false);
  assert.match(missingKit.text,/couldn’t verify.*onboard kit/);
  assert.equal(missingKit.steps,undefined);
  assert.equal(calls.length,0);

  let searched=false;
  await assert.rejects(AI.answer('What medicine could cause headache pain?',[],[document],{},'',false,'',false,undefined,()=>{searched=true;}),/Offline/);
  assert.equal(searched,true);
});

test('a headache is visible before intensity is known and follow-up answers update that same body record',()=>{
  const {context,Care}=load();workspace(context);
  const state={env:'orbit',body:[]};
  const turn={id:'head-report',mode:'chat',date:'2026-11-19'};
  state.body=Care.captureBody(state,'I have a headache.',turn,'My right arm hurts.');
  assert.equal(state.body[0].region,'head');
  assert.equal(state.body[0].intensity,null);
  context.testBody=state.body;
  vm.runInContext('state.body=testBody;',context);
  assert.match(vm.runInContext("bodyFigure('front')",context),/region head reported/);
  const question=Care.bodyQuestion(state,'I have a headache.',turn);
  const clarified=Care.bodyFollowUp(state,'what do you mean?',{id:'clarify'},question);
  assert.deepEqual(plain(clarified.bodyFollowUp),plain(question.bodyFollowUp));
  const scored=Care.bodyFollowUp(state,'7',{id:'severity'},question);
  assert.equal(scored.body.length,1);
  assert.equal(scored.body[0].id,state.body[0].id);
  assert.equal(scored.body[0].intensity,7);
  const timed=Care.bodyFollowUp({...state,body:scored.body},'About an hour ago.',{id:'onset'},scored);
  assert.equal(timed.body[0].onset,'About an hour ago.');
  assert.equal(timed.bodyFollowUp,undefined);
});

test('a medical clarification stays in medical context and does not become ordinary companion chat',()=>{
  const {AI}=load();
  const history=[{role:'user',content:'My arm hurts.'},{role:'assistant',content:'The medical officer can review the pain.'}];
  assert.equal(AI.chatIntent('what do you mean?',history).health,true);
  assert.equal(AI.chatIntent('ok',history).health,true);
});

test('clarifying the wording of a previous first-aid question retrieves a definition even when MedGemma proposes steps',async()=>{
  const question='What do you mean with heavy bleeding?';
  const {AI,calls,CI}=load(body=>{
    if (body.format?.properties?.route) return {route:'medical',responseMode:'procedure',report:'I am bleeding',search:'Voltaren hazard checks',
      goal:{kind:'request_steps',term:''},ambiguity:{term:'',choices:[]}};
    if (body.format?.properties?.findings) {
      const {evidenceMenu}=JSON.parse(body.messages[1].content);
      const definition=evidenceMenu.find(item=>/comes out in spurts can indicate/.test(item.text));
      return {findings:definition ? [{evidenceId:definition.id,interpretation:'Continuous flow and spurting are observable signs.'}] : [],limitations:''};
    }
    return {paragraph:'Heavy bleeding can look like blood that keeps flowing or comes out in bursts.',references:[1]};
  });
  const relative='First Aid/Heavy bleeding and spurting - recognition.md';
  const libraryPath=path.resolve(root,'..','Investigation (.md)',relative);
  const markdown=fs.readFileSync(libraryPath,'utf8');
  const document=AI.markdownEntry(relative,markdown,'recognition','test');
  const previous='Where is the bleeding, and is it heavy or spurting? Follow the approved procedure.';
  const history=[{role:'user',content:'I am bleeding'},{role:'assistant',content:previous}];
  assert.equal(await AI.assessSafety(question,history,'Deep space'),'');
  assert.equal(calls.length,0);
  const handbook={id:'procedure',title:'Severe bleeding trauma and burns',excerpts:[{text:'Heavy bleeding procedure. Check for hazards to rescuers.'}]};
  const library=[handbook,document];
  const plan=await AI.interpretMessage(question,history,'Deep space',library);
  assert.equal(plan.route,'medical');
  assert.equal(plan.responseMode,'paragraph');
  assert.equal(plan.goal.kind,'explain_term');
  assert.equal(plan.goal.previousQuestion,'Where is the bleeding, and is it heavy or spurting?');
  assert.equal(plan.search,'heavy bleeding signs');
  const interpretationInput=JSON.parse(calls[0].messages[1].content);
  assert.equal(interpretationInput.explanationTerm,'heavy bleeding');
  assert.deepEqual(interpretationInput.recent,[{role:'assistant',content:plan.goal.previousQuestion}]);
  let sent;
  const reply=await AI.answer(question,history,library,{activeEnvironment:'Deep space'},'Voltaren hazard checks',true,'',false,
    {...plan,responseMode:'procedure'},(sources,terms)=>{sent={sources,terms};});
  assert.equal(sent.terms,'heavy bleeding signs');
  assert.equal(sent.sources[0].id,document.id);
  assert.equal(reply.steps,undefined);
  assert.equal(reply.localModel,'qwen3:4b');
  assert.equal(reply.sources[0].url,'https://www.redcross.org/take-a-class/resources/learn-first-aid/bleeding-life-threatening-external');
  assert.match(reply.text,/keeps flowing or comes out in bursts/);
  assert.match(reply.text,/Where is the blood coming from.*\?$/);
  assert.equal(calls.some(body=>body.format?.properties?.steps),false);
  assert.equal(CI.emergencyKind(question+' I cannot breathe.'),'medical');
});

test('an implicit explanation can use a term from the previous question, with no terms taken from its instructions',async()=>{
  const message='What do you mean?';
  const history=[{role:'user',content:'I am bleeding'},{role:'assistant',content:'Where is the bleeding, and is it heavy or spurting? Refer to the rest of the care notes about Voltaren.'}];
  for (const term of ['spurting','Voltaren']) {
    const {AI}=load(()=>({route:'medical',responseMode:'procedure',report:'I am bleeding',search:'Voltaren spurting',
      goal:{kind:'explain_term',term},ambiguity:{term:'',choices:[]}}));
    const plan=await AI.interpretMessage(message,history,'Deep space');
    assert.equal(plan.responseMode,'paragraph');
    assert.equal(plan.goal.term,term === 'spurting' ? 'spurting' : '');
    assert.doesNotMatch(plan.search,/Voltaren/i);
    if (term === 'Voltaren') {
      assert.equal((await AI.answer(message,history,[],{},'',true,'',false,plan)).text,
        'Which part of my question would you like me to explain?');
    }
  }
});

test('MedGemma is the default medical interpreter and passes supported findings to Qwen',async()=>{
  const {AI,calls}=load(body=>body.format?.properties?.ready ? {ready:true} : body.format?.properties?.findings ?
    {findings:[{evidenceId:0,interpretation:'Medical officer review is supported.'},
      {evidenceId:99,interpretation:'Unsupported'}],limitations:'No diagnosis established.'} :
    {paragraph:'Report the concern to the medical officer.',references:[1]});
  assert.equal(AI.clinicalModel(),'medgemma1.5:4b');
  const result=await AI.answer('What does this medical reference say?',[],[{id:'one',title:'Medical reference',excerpts:[{text:'Report the concern to the medical officer.'}]}],{},'',false);
  assert.equal(calls[0].model,'medgemma1.5:4b');
  assert.equal(calls[1].model,'qwen3:4b');
  const handoff=JSON.parse(calls[1].messages[1].content).clinicalReview;
  assert.equal(handoff.findings.length,1);
  assert.equal(handoff.findings[0].ref,1);
  assert.equal(handoff.findings[0].evidence,'Report the concern to the medical officer.');
  assert.equal(result.sources[0].id,'one');
  assert.equal(result.interpreter,'medgemma1.5:4b');
  assert.equal(result.localModel,'qwen3:4b');
});

test('the reported Deep Space question about causes keeps its full wording and paragraph route',async()=>{
  const message = "I need medical advice. I have been feeling a little bit of nausea, i've been having diharea and have been bomiting lately. what could be causing this?";
  const evidence = 'The report describes nausea, diarrhea and vomiting together.';
  const library = [{id:'gi',title:'Nausea, vomiting and diarrhea',excerpts:[{text:evidence}]}];
  const {AI,calls} = load(body => body.format?.properties?.route ? {route:'medical',responseMode:'procedure',report:message,search:'nausea diarrhea vomiting'} :
    body.format?.properties?.findings ? {findings:[{evidenceId:0,interpretation:'This source describes the symptom combination.'}],limitations:'No exposure was reported.'} :
    {paragraph:'The report describes that combination of symptoms. The cause remains uncertain.',references:[1]});
  const plan = await AI.interpretMessage(message,[],'Deep Space');
  assert.equal(plan.responseMode,'paragraph');
  const reply = await AI.answer(message,[],library,{activeEnvironment:'Deep Space'},plan.search,false,'current',false,{...plan,responseMode:'procedure'});
  const input = JSON.parse(calls.at(-1).messages[1].content);
  assert.match(input.latestMessage,/diarrhea.*vomiting.*what could be causing this\?/);
  assert.equal(reply.steps,undefined);
  assert.equal(reply.localModel,'qwen3:4b');
  assert.equal(reply.sources[0].id,'gi');
});

test('the inspector replay searches for diarrhea even if both model passes copy the previous medication instruction',async()=>{
  const message = 'I also seem to be having diharrea';
  const oldReply = 'Take Voltaren (Diclofenac Sodium) 1 tablet 2 to 3 times a day as needed.';
  const history = [
    {role:'user',content:'i feel just fine'},
    {role:'assistant',content:"Hello! I'm glad to hear you feel well."},
    {role:'user',content:'hey, im having a little bit of a heaadache, which medication should I take'},
    {role:'assistant',content:'Historical reference. Confirm the current mission procedure with the crew medical officer. '+oldReply}
  ];
  const library = [
    {id:'gi',title:'Gastroenteritis and acute diarrhea',excerpts:[{text:'The local reference covers acute diarrhea and the symptoms to report.'}]},
    {id:'old',title:'Historical medication checklist',excerpts:Array.from({length:9},(_,i)=>({text:oldReply+' Record '+i}))},
    {id:'cpr',title:'Microgravity CPR',excerpts:[{text:'A protocol covers resuscitation in microgravity.'}]}
  ];
  const {AI,calls} = load(body => body.format?.properties?.route ?
    {route:'medical',responseMode:'procedure',report:history[2].content,search:oldReply} : body.format?.properties?.terms ?
    {terms:oldReply+' diarrhea'} : body.format?.properties?.findings ?
    {findings:[{evidenceId:0,interpretation:'The reference covers acute diarrhea.'}],limitations:''} :
    {paragraph:'The local reference covers what to report when you have diarrhea.',references:[1]});
  const plan = await AI.interpretMessage(message,history,'Deep Space');
  assert.equal(plan.search,'diarrhea');
  assert.equal(plan.report,message);
  assert.equal(plan.responseMode,'paragraph');
  assert.equal(AI.chatIntent(message,history).search,'digestion');
  let sent;
  const reply = await AI.answer(message,history,library,{activeEnvironment:'Deep Space'},oldReply,true,'current',false,
    {...plan,responseMode:'procedure'},(sources,terms)=>{sent={sources,terms};});
  const expansion = calls.find(body=>body.format?.properties?.terms);
  assert.ok(expansion);
  assert.deepEqual(JSON.parse(expansion.messages[1].content).prior,'');
  assert.equal(sent.terms,'diarrhea');
  assert.deepEqual(plain(sent.sources.map(item=>item.id)),['gi']);
  assert.equal(reply.steps,undefined);
  assert.equal(reply.sources[0].id,'gi');

  const explicit = await AI.interpretMessage('Could Voltaren be causing this diarrhea?',history,'Deep Space');
  assert.match(explicit.search,/\bvoltaren\b/);
  assert.match(explicit.search,/\bdiarrhea\b/);
  assert.doesNotMatch(explicit.search,/diclofenac|tablet/);

  const kit = {id:'kit',title:'Medical kit',excerpts:[{text:'Diarrhea is listed among the possible medication effects.'}]};
  const ranked = AI.findPassages('diarrhea',[],[kit,library[0]],'','Deep Space');
  assert.equal(ranked[0].id,'gi');
});

test('the search filter preserves negation and numbers and validates model-proposed ambiguity',async()=>{
  const message='Can you find the reference about PT?';
  const {AI,context}=load(body=>{
    const {latest}=JSON.parse(body.messages[1].content);
    return {route:'conversation',responseMode:'paragraph',report:latest,search:'PT Voltaren',
      ambiguity:{term:'PT',choices:['physical training','physical therapy']}};
  });
  const language=context.HamLanguage;
  assert.equal(language.interpret('Tengo náuseas y diarea, pero no he bomitado. 37.5 °C.'),
    'Tengo náuseas y diarrea, pero no he vomitado. 37.5 °C.');
  assert.equal(language.interpret('I have a haedache and no vomitting. It started 2 hours ago.'),
    'I have a headache and no vomiting. It started 2 hours ago.');
  assert.equal(AI.searchClarification('Me duele la cabera.').term,'cabera');
  assert.equal(AI.resumeSearch(AI.searchClarification('Me duele la cabera.'),'my head').question,'Me duele la cabeza.');
  const plan=await AI.interpretMessage(message,[],'Deep space');
  assert.equal(plan.search,'');
  assert.equal(AI.clarificationPrompt(plan.clarification),'By “PT”, do you mean physical training or physical therapy?');
  assert.equal((await AI.interpretMessage('Find the reference about diarrhea.',[],'Deep space')).clarification,null);
  assert.equal(AI.searchClarification('What does Seal Service Checklist say about the seal?',
    [{title:'Seal Service Checklist'}]),null);
  const generic = {id:'generic',title:'Mission risk overview',excerpts:[{text:'The project logged hip pain.'}]};
  const exact = {id:'hip',title:'Hip reference',excerpts:[{text:'The reference describes hip pain.'}]};
  assert.equal(AI.findPassages('pain hip',[],[generic,exact],'','Deep Space')[0].id,'hip');
  let searched=false;
  const reply=await AI.answer(message,[],[],{},'',true,'',false,plan,()=>{searched=true;});
  assert.equal(searched,false);
  assert.equal(reply.searchClarification.term,'PT');
});

test('live chat pauses for a term, restores the pending clarification and searches the resolved original',async()=>{
  const {context,calls}=load(body=>{
    if (body.format?.properties?.kind) return {kind:'none',evidence:''};
    const input=JSON.parse(body.messages[1].content);
    if (body.format?.properties?.route) return {route:'medical',responseMode:'paragraph',report:input.latest,search:'hip pain Voltaren',ambiguity:{term:'',choices:[]}};
    if (body.format?.properties?.findings) return {findings:[{evidenceId:0,interpretation:'The reference discusses hip pain.'}],limitations:''};
    return {paragraph:'The reference discusses hip pain and what to report to the medical officer.',references:[1]};
  });
  vm.runInContext(`const E=AstraEngine,AI=AstraAssistant,CI=NetinCheckIn;
    let state={env:'transit',conversations:[],profile:{role:'Developer'}};
    let chat=[],busy=false,summaryPending=false,hamChatWork='',model='',missionIndexing;
    const session={},developerSignIn=0,developerMode=()=>true;
    let inspected;
    const rememberDeveloperResponse=value=>{inspected=value;};
    const datedTurns=turns=>turns.map(turn=>({id:crypto.randomUUID(),date:E.dateKey(),env:state.env,...turn}));
    const library=[{id:'hip',title:'Hip pain reference',excerpts:[{text:'The reference discusses hip pain and what to report to the medical officer.'}]}];
    const save=next=>{state=next;return true;};
    const stopSpeech=()=>{},activeEmergency=()=>null,view=()=> 'home',today=()=>undefined,syncHamPresence=()=>{};
    const showRoute=()=>{},addEmergencyHandoff=()=>{},addClinicalProcedure=()=>{},flow=()=>({check:'pending'});
    const emergencyAnswer=(kind,report)=>CI.emergencyReply(kind,report,state.env);
    const environment=()=>E.environments[state.env],physicalContext=()=>({activeEnvironment:environment().name}),crewContext=physicalContext;
    const chatMode='companion';`,context);
  vm.runInContext(appFunction('appNavigationReply'),context);
  vm.runInContext(appFunction('sendMessage'),context);
  await vm.runInContext("sendMessage('I have pain in my ip.')",context);
  assert.equal(vm.runInContext('inspected.route',context),'Search clarification');
  assert.match(vm.runInContext('chat.at(-1).content',context),/do you mean hip or lip/);
  assert.ok(calls.every(body=>body.format?.properties?.kind));

  await vm.runInContext("state=JSON.parse(JSON.stringify(state));chat=state.conversations.slice();sendMessage('yes')",context);
  assert.equal(vm.runInContext('inspected.route',context),'Search clarification');
  assert.ok(calls.every(body=>body.format?.properties?.kind));
  await vm.runInContext("sendMessage('I meant my hip')",context);
  const snapshot=plain(vm.runInContext('inspected',context));
  assert.equal(snapshot.preparedQuery,'I have pain in my hip.');
  assert.match(snapshot.search,/\bhip\b/);
  assert.doesNotMatch(snapshot.search,/voltaren|\bip\b/);
  assert.equal(snapshot.reply.sources[0].id,'hip');
  assert.equal(vm.runInContext("chat.filter(turn=>turn.role==='user').map(turn=>turn.content).join('|')",context),
    'I have pain in my ip.|yes|I meant my hip');

  await vm.runInContext("sendMessage('I feel sick')",context);
  assert.equal(vm.runInContext('chat.at(-1).content',context),'What are you feeling right now?');
  assert.equal(vm.runInContext("AI.resumeSearch(chat.at(-1).searchClarification,'I feel dizzy when I stand').question",context),
    'I feel dizzy when I stand');
  await vm.runInContext("sendMessage('I cannot breathe.')",context);
  assert.equal(vm.runInContext('inspected.route',context),'Emergency response');
});

test('a possible-cause response cannot introduce an unreported medicine from an unrelated passage',async()=>{
  const evidence = 'The reference describes vomiting and diarrhea together.';
  const current = {id:'gi',title:'Vomiting and diarrhea',excerpts:[{text:evidence+' Fluconazole is listed elsewhere in the document.'}]};
  const historical = {id:'old',title:'Vomiting protocol',status:'Historical ISS checklist, 2001',excerpts:[{text:'Fluconazole is in the inventory.'}]};
  const question = 'I have diarrhea and vomiting. What might be causing this?';
  const {AI,Care,calls} = load(body => body.format?.properties?.findings ?
    {findings:[{evidenceId:0,interpretation:'The reference covers both symptoms.'},
      {evidenceId:1,interpretation:'Possible medicine effect.'}],limitations:''} :
    {paragraph:'Fluconazole might be the cause.',references:[1]});
  await Care.loadCatalog();
  const reply = await AI.answer(question,[],[current,historical],{activeEnvironment:'Deep Space'},'',false);
  assert.equal(JSON.parse(calls[0].messages[1].content).excerpts.length,1);
  const writerInput = JSON.parse(calls[1].messages[1].content);
  assert.equal(writerInput.clinicalReview.findings.length,1);
  assert.doesNotMatch(JSON.stringify(writerInput),/fluconazole/i);
  assert.doesNotMatch(reply.text,/fluconazole/i);
  assert.equal(reply.sources.length,0);
});

test('a duration or unsupported cause does not become a diagnosis in a cited reply',async()=>{
  const library = [{id:'gi',title:'Digestive symptoms',excerpts:[{text:'The reference describes nausea and diarrhea together.'}]}];
  const {AI} = load(body => body.format?.properties?.findings ?
    {findings:[{evidenceId:0,interpretation:'The reference covers both symptoms.'}],limitations:''} :
    {paragraph:'Your symptoms are likely from space-adapted pathogens. To confirm, check whether the diarrhea lasted less than 14 days.',references:[1]});
  const reply = await AI.answer('I have nausea and diarrhea. What could be causing this?',[],library,{activeEnvironment:'Deep Space'},'',false,'current');
  assert.equal(reply.sources.length,0);
  assert.equal(reply.related[0].id,'gi');
  assert.doesNotMatch(reply.text,/confirm|pathogens|14 days/i);
});

test('a pain follow-up accepts the reported onset with timing and change in severity',()=>{
  const {Care} = load();
  const turn = {id:'pain',mode:'chat',date:'2026-11-24'};
  const state = {env:'orbit',body:[]};
  state.body = Care.captureBody(state,'My head hurts.',turn);
  const pending = Care.bodyQuestion(state,'My head hurts.',turn);
  const skipped = Care.bodyFollowUp(state,'Skip pain rating',{id:'skip'},pending);
  assert.equal(skipped.bodyFollowUp,undefined);
  assert.equal(skipped.body[0].intensity,null);
  const scored = Care.bodyFollowUp(state,'6',{id:'score'},pending);
  const reply = 'yesterday, but it was not that strong back then';
  const answered = Care.bodyFollowUp({...state,body:scored.body},reply,{id:'onset'},scored);
  assert.equal(answered.body[0].onset,reply);
  assert.equal(answered.bodyFollowUp,undefined);
});

test('the check-in renders a 1–10 mood slider and the chat pain slider offers a skip',()=>{
  const {context}=load();
  vm.runInContext(`const E=AstraEngine;
    const field=(label,input)=>'<label>'+label+input+'</label>';
    const escape=value=>value, preview=()=>'', button=()=>'';
    const UI={icon:()=>''}, metricNames={mood:'Mood'};
    const busy=false, summaryPending=false, draft=()=>({values:{}});`,context);
  for (const name of ['ratingRange','intakeComposer','pendingPainForm']) vm.runInContext(appFunction(name),context);
  const mood=vm.runInContext("intakeComposer({key:'mood',metric:E.metricByKey('mood'),optional:true})",context);
  assert.match(mood,/type="range" min="1" max="10"/);
  assert.match(mood,/Save mood rating/);
  assert.doesNotMatch(mood,/<textarea/);
  const pain=vm.runInContext("pendingPainForm([{bodyFollowUp:{id:'pain',field:'intensity'}}],'chat')",context);
  assert.match(pain,/type="range" min="0" max="10"/);
  assert.match(pain,/value="skip"[^>]*>Skip pain rating/);
});

test('Enter submits the chat composer and Shift+Enter leaves the newline available',()=>{
  const {context}=load();
  const handler=source('app.js').split("document.addEventListener('keydown',")[1].split("document.addEventListener('input',")[0];
  vm.runInContext(`let submitCount=0,prevented=0;
    let keydown;
    const document={addEventListener(_type,listener){keydown=listener;}};
    const target={matches:()=>true,form:{id:'chat-form',requestSubmit(){submitCount++;}}};
    const enter={key:'Enter',target,preventDefault(){prevented++;}};`,context);
  vm.runInContext("document.addEventListener('keydown',"+handler,context);
  vm.runInContext('keydown(enter);keydown({...enter,shiftKey:true});keydown({...enter,isComposing:true});',context);
  assert.equal(vm.runInContext('submitCount',context),1);
  assert.equal(vm.runInContext('prevented',context),1);
});

test('an explicitly named mission manual scopes retrieval to that document',async()=>{
  const {AI,calls}=load(body=>body.format?.properties?.reviewed ?
    {reviewed:[{index:0,text:'Ask the crew medical officer for assistance.'}]} :
    {paragraph:'',references:[],steps:[{text:'Ask the crew medical officer for assistance.',references:[1],evidence:'Contact the crew medical officer.'}]});
  const manual={id:'manual',title:'ISS-Medical-Checklist-2001',relative:'Historical/ISS-Medical-Checklist-2001.md',status:'Historical ISS checklist, 2001',
    excerpts:[{text:'Broken arm. Contact the crew medical officer.',page:350}]};
  const other={id:'other',title:'Arm fracture EVA',excerpts:[{text:'Arm fracture after EVA. Immobilize the arm.'}]};
  const response=await AI.answer('Using ISS-Medical-Checklist-2001, what steps should I take for a broken arm after EVA?',[],[other,manual],{},'',false);
  const input=JSON.parse(calls[0].messages[1].content);
  assert.ok(input.excerpts.every(entry=>entry.title===manual.title));
  assert.equal(response.sources[0].id,'manual');
  assert.match(response.introduction,/Historical reference/);
});

test('the CPR retrieval includes the beginning and continuation of the actual ISS procedure',async()=>{
  const {AI,calls}=load(()=>({paragraph:'',references:[],steps:[]}));
  const relative='specific situations/Medical Operations and Decision Support/Historical/ISS-Medical-Checklist-2001.md';
  const markdown=fs.readFileSync(path.join(root,'..','Investigation (.md)',relative),'utf8');
  const manual=AI.markdownEntry(relative,markdown,'iss-test','iss-test');
  await AI.answer('In this drill, what brief CPR steps does ISS-Medical-Checklist-2001 describe for microgravity?',[],[manual],{},'',false);
  const excerpts=JSON.parse(calls[0].messages[1].content).excerpts;
  assert.ok(excerpts.some(entry=>entry.page===145&&entry.text.includes('only after patient is restrained')),JSON.stringify({query:JSON.parse(calls[0].messages[1].content).scenario,headings:manual.excerpts.filter(entry=>entry.page===145).map(entry=>entry.heading),excerpts:excerpts.map(entry=>({page:entry.page,text:entry.text.slice(0,140)}))}));
  assert.ok(excerpts.some(entry=>entry.page===147));
  assert.ok(excerpts.findIndex(entry=>entry.page===145)<excerpts.findIndex(entry=>entry.page===147));
});

test('echoed social responses are retried and a continuing conflict gets concrete support',async()=>{
  const message='she says im too fat to fit in the spaceship and she says i look like a pig';
  const {AI,calls}=load(()=>({type:'conversation',reply:message}));
  const result=await AI.companion(message,[{role:'user',content:'Lina has been making fun of me.'}],'Earth orbit','Crew');
  assert.equal(calls.length,2);
  assert.notEqual(result.text,message);
  assert.match(result.text,/Ask the crewmate/);
});

test('mental support retrieves the imported NIMH publication and returns its original source',async()=>{
  const {AI,calls}=load(()=>({reply:'Ask a trusted crewmate for a check-in and arrange support with the crew medical officer.'}));
  const relative='specific situations/Behavioral Health and Sleep/NIMH/depression.md';
  const markdown=fs.readFileSync(path.join(root,'..','Investigation (.md)',relative),'utf8');
  const document=AI.markdownEntry(relative,markdown,'nimh-test','nimh-test');
  const result=await AI.mentalSupport('I have been feeling depressed and unable to concentrate.',[],{moodCheckIns:[],moodScores:[],activeEnvironment:'Earth orbit'},[document]);
  assert.ok(JSON.parse(calls[0].messages[1].content).excerpts.length>0);
  assert.equal(result.sources[0].id,document.id);
  assert.match(result.sources[0].url,/nimh.nih.gov\/health\/publications\/depression/);
});

test('selecting an unavailable clinical model leaves the current model selected',async()=>{
  const unavailable=load();
  await assert.rejects(()=>unavailable.AI.setClinicalModel('medgemma-local:4b'));
  assert.equal(unavailable.AI.clinicalModel(),'medgemma1.5:4b');
  const ready=load(()=>({ready:true}));
  await ready.AI.setClinicalModel('medgemma-local:4b');
  assert.equal(ready.AI.clinicalModel(),'medgemma-local:4b');
});

test('developer reporting is available only to the signed-in Developer role',async()=>{
  const {context}=load();workspace(context);
  vm.runInContext(`let opened=0, captures=0;
    const field=()=>'', view=()=> 'bot';
    const image={}, form={dataset:{},elements:{title:{focus(){}}}};
    const dialog={open:false,showModal(){opened++;},querySelector:tag=>tag==='img' ? image : form};
    const $=()=>dialog;`,context);
  vm.runInContext(source('care-ui.js'),context);
  vm.runInContext("developerReportRequest=async()=>{captures++;return 'fake-jpeg';};",context);
  await vm.runInContext('problemModal()',context);
  assert.equal(vm.runInContext('opened',context),0);
  assert.equal(vm.runInContext('captures',context),0);
  await vm.runInContext("state.profile.role='Developer';problemModal()",context);
  assert.equal(vm.runInContext('opened',context),1);
  assert.equal(vm.runInContext('captures',context),1);
});

test('medical report export keeps the reviewed snapshot, source pages and unfinished interview when the model is offline',async()=>{
  const {context,calls}=load();workspace(context);
  vm.runInContext(`let busy=false, missionIndexing, library=[],modalText='';
    const openModal=(_title,body)=>{modalText=body;};
    const crewContext=()=>({});
    const paragraphReply=report=>'<p>'+escape(report.text)+'</p>';
    state.profile.medicalEmail='officer@example.invalid';
    state.records=[{env:'orbit',date:'2026-11-19',values:{sleep:4,pulse:72},note:'Recorded check-in note'}];
    state.body=[{env:'orbit',date:'2026-11-19',region:'rarm',side:'front',symptom:'pain',intensity:null,notes:'Pain after lifting'}];
    state.drafts={check:{mode:'chat',date:'2026-11-19',env:'orbit',turns:[{role:'user',content:'I slept four hours.'}]}};
    AI.answer=async()=>{throw new Error('Offline');};`,context);
  vm.runInContext(source('care-ui.js'),context);
  await vm.runInContext('prepareCareReport()',context);
  assert.match(vm.runInContext('modalText',context),/document review is unavailable/);
  assert.match(vm.runInContext('modalText',context),/mailto:officer@example.invalid/);
  vm.runInContext(`state.body[0].notes='Changed after review';
    careReport.sources=[{title:'Reference checklist',page:4,url:'https://example.invalid/reference'}];
    saveCareReport();`,context);
  const exported=calls.find(call=>call.export)?.export;
  assert.match(exported,/Pain after lifting/);
  assert.doesNotMatch(exported,/Changed after review|null\/10|data-action=/);
  assert.match(exported,/PDF page 4/);
  assert.match(exported,/https:\/\/example.invalid\/reference/);
  assert.match(exported,/You:<\/strong>.*I slept four hours/);
  assert.match(exported,/unfinished check-in/);
  assert.match(exported,/Sleep duration · 4 h/);
  assert.match(exported,/Recorded check-in note/);
});
