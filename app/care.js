'use strict';

globalThis.MissionCare = (() => {
  let catalog = [];
  const fold = value => (globalThis.HamLanguage?.interpret(value) ?? String(value || '')).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f’']/g,'');
  const key = item => item.env+'|'+item.side+'|'+item.region;

  async function loadCatalog() {
    const response = await fetch('medical-catalog.json',{cache:'no-store'});
    if (!response.ok) throw new Error('The medical reference catalog could not be loaded.');
    const data = await response.json();
    if (!Array.isArray(data.items) || data.items.some(item => !item.id || !item.name || !item.document || !Number.isInteger(item.page))) {
      throw new Error('The medical catalog has invalid entries.');
    }
    catalog = data.items;
    return catalog;
  }

  function supplies(state) {
    const recorded = (state.medicalSupplies || []).filter(item => item.env === state.env);
    const linked = new Set(recorded.map(item => item.catalogId));
    return [...recorded,...catalog.filter(item => !linked.has(item.id) && !recorded.some(record => fold(record.name) === fold(item.name)))
      .map(item => ({...item,id:'catalog:'+item.id,catalogId:item.id,env:state.env,quantity:null,expires:'',location:''}))];
  }

  function reference(item) {
    return catalog.find(entry => entry.id === item.catalogId) || item;
  }

  function mentionedMedications(question) {
    const text = fold(question).replace(/\bibuprofeno\b/g,'ibuprofen');
    const matching = catalog.filter(item => item.route && [item.generic,...(item.name.match(/\(([^)]+)\)/)?.slice(1) || [])]
      .some(name => name && new RegExp('\\b'+fold(name).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b').test(text)));
    return matching.filter((item,index) => index === matching.findIndex(other => fold(other.generic) === fold(item.generic)));
  }

  function findMedication(question) {
    const matching = mentionedMedications(question);
    return matching.length === 1 ? matching[0] : null;
  }

  function routineMedicationReport(message) {
    const text = fold(message).trim();
    const medicine = findMedication(text);
    if (!medicine) return null;
    const names = [medicine.generic,...(medicine.name.match(/\(([^)]+)\)/)?.slice(1) || [])].map(name=>fold(name).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|');
    const ordinary = new RegExp('^(i (?:just )?(?:took|have taken)|tome|acabo de tomar|(?:i am|im) (?:going to|gonna) take|i (?:will|plan to) take|(?:me )?voy a tomar|my (?:doctor|crew medical officer) (?:told|advised) me to take|mi (?:medico|doctor) me (?:dijo|recomendo) tomar)\\s+(?:(?:some|a|an|one|1)\\s+)?(?:'+names+')(?:\\s+(?:tablet|pill))?[.! ]*$').exec(text);
    if (!ordinary) return null;
    const directed = /doctor|medico|officer/.test(ordinary[1]);
    return {...medicine,directed,planned:directed || /going to|gonna|will|plan to|voy a/.test(ordinary[1])};
  }

  function alternatives(state, item) {
    const original = reference(item);
    if (!original.group) return [];
    return supplies(state).filter(entry => entry.id !== item.id && reference(entry).group === original.group &&
      fold(reference(entry).generic || entry.name) !== fold(original.generic || item.name) && entry.quantity > 0 &&
      (!entry.expires || entry.expires >= AstraEngine.dateKey())).slice(0,4);
  }

  const referenceOptions = group => catalog.filter(item => item.group === group && item.route);

  function activeBody(state) {
    const active = new Map();
    const items = (state.body || []).filter(item => item.env === state.env)
      .slice().sort((a,b) => (b.reportedAt || b.date).localeCompare(a.reportedAt || a.date));
    for (const item of items) if (!active.has(key(item))) active.set(key(item),item);
    return [...active.values()].filter(item => item.symptom !== 'resolved');
  }

  function correctBodyRegions(entries = []) {
    return entries.map(item => {
      const text = fold(item.notes);
      return item.origin === 'chat' && item.region === 'head' && item.symptom === 'injury' &&
        /\b(?:rib|costilla)s?\b/.test(text) && !/\b(?:head|headache|cabeza|skull)\b/.test(text) ?
        {...item,region:'torso'} : item;
    });
  }

  function checkInBody(state, draft) {
    const message = draft.answers?.symptoms;
    if (!message || !['headache','pain'].includes(NetinCheckIn.symptomTopic(draft))) return {draft,body:state.body};
    const id = draft.bodyTurnId || crypto.randomUUID();
    const captured = draft.bodyTurnId ? state.body : captureBody({...state,env:draft.env},message,{mode:'check',date:draft.date,id});
    const intensity = draft.answers.painIntensity;
    const onset = draft.answers.onset;
    const body = (captured || []).map(item=>item.sourceTurn === id ? {...item,
      intensity:Number.isInteger(intensity) ? intensity : item.intensity,onset:onset || item.onset} : item);
    return {draft:{...draft,bodyTurnId:id},body};
  }

  function bodyRegions(location) {
    const left = /\b(?:left|izquierd\w*)\b/.test(location);
    const right = /\b(?:right|derech\w*)\b/.test(location);
    const both = /\b(?:both|amb[oa]s|los dos|las dos)\b/.test(location);
    const anatomy = [
      [/\b(?:shoulder|hombro)s?\b/,'shoulder'],[/\b(?:wrist|hand|finger|muneca|mano|dedo)s?\b/,'hand'],
      [/\b(?:arm|brazo)s?\b/,'arm'],[/\b(?:ankle|foot|feet|tobillo|pie)s?\b/,'foot'],
      [/\b(?:leg|knee|pierna|rodilla)s?\b/,'leg']
    ].find(([pattern]) => pattern.test(location));
    let regions = [];
    if (anatomy && (left || right || both)) {
      if (left || both) regions.push('l'+anatomy[1]);
      if (right || both) regions.push('r'+anatomy[1]);
    } else if (/\b(?:head|headaches?|cabeza)\b/.test(location)) regions = ['head'];
    else if (/\b(?:neck|cuello)\b/.test(location)) regions = ['neck'];
    else if (/\b(?:chest|pecho|ribs?|costillas?|upper back|espalda alta)\b/.test(location)) regions = ['torso'];
    else if (/\b(?:abdomen|stomach|estomago|lower back|espalda baja)\b/.test(location)) regions = ['abdomen'];
    return regions;
  }

  function captureBody(state, message, turn, previous = '') {
    return captureBodyStatus(state,message,turn,previous).body;
  }

  function captureBodyStatus(state, message, turn, previous = '') {
    const text = fold(message);
    const body = state.body || [];
    const symptomWords = /\b(?:pain|hurts?|ache\w*|headache|discomfort|nause\w*|vomit\w*|dizz\w*|diarr\w*|weak\w*|tingl\w*|numb\w*|fractur\w*|broke|broken|dolor|duele|malestar|mare\w*)\b/.test(text);
    const skipped = reason => ({body,activity:symptomWords && reason ? {reason} : undefined});
    if (!['chat','physical','check'].includes(turn.mode || 'chat')) return skipped();
    if (NetinCheckIn.trainingScenario(message) || /\b(?:what if|if i)\b/.test(text)) return skipped('practice');
    if (/\b(?:my crew ?mate|my friend|mi companer[oa]|mi amig[oa])\b/.test(text)) return skipped('other-person');
    if (!/\b(?:i|ive|im|my|me|tengo|siento|mi|mis)\b/.test(text)) return skipped();
    if (/\b(?:yesterday|last week|ayer|semana pasada)\b/.test(text) && !/\b(?:still|now|today|sigo|ahora|hoy)\b/.test(text)) return skipped('past');
    const resolved = /\b(?:resolved|no longer|doesnt hurt|does not hurt|no pain|pain is gone|ya no|resuelto|sin dolor)\b/.test(text);
    const symptom = resolved ? 'resolved' : /\b(?:broke|broken|fractur\w*|rot[oa])\b/.test(text) ? 'injury' :
      /\b(?:tingl\w*|numb\w*|hormigue\w*|entumec\w*)\b/.test(text) ? 'tingling' :
      /\b(?:weak\w*|debil\w*)\b/.test(text) ? 'weakness' :
      /\b(?:stiff\w*|rigid\w*)\b/.test(text) ? 'stiffness' :
      /\b(?:irritat\w*|irrita\w*)\b/.test(text) ? 'irritation' :
      /\b(?:pain|hurt\w*|ache\w*|headaches?|dolor|duele\w*)\b/.test(text) ? 'pain' : '';
    if (!symptom) return skipped('uncategorized');
    if (message.includes('?') && !/\b(?:i (?:have|broke|think i broke)|ive broken|my .{0,25}(?:hurts|is broken)|tengo|me duele)\b/.test(text)) return skipped();
    const hasAnatomy = /\b(?:arm|brazo|hand|wrist|muneca|mano|shoulder|hombro|head|headache|cabeza|neck|cuello|chest|pecho|rib|costilla|back|espalda|abdomen|stomach|estomago|leg|pierna|foot|feet|pie|ankle|tobillo|knee|rodilla|finger|dedo)s?\b/.test(text);
    const refersBack = /^(?:it|that|the pain|its|the injury|eso|el dolor)\b/.test(text.trim());
    const location = !hasAnatomy && refersBack ? text+' '+fold(previous) : text;
    const regions = bodyRegions(location);
    if (!regions.length) return skipped('area');
    const side = /\b(?:back|espalda)\b/.test(location) ? 'back' : 'front';
    const date = turn.date || AstraEngine.dateKey();
    const score = /\b(10|[0-9])\s*\/\s*10\b/.exec(text);
    const current = activeBody(state);
    const entries = regions.map(region => {
      const prior = current.find(item => item.region === region && item.side === side);
      return {id:crypto.randomUUID(),date,env:state.env,side,region,symptom,
        intensity:resolved ? 0 : score ? Number(score[1]) : prior?.intensity ?? null,
        notes:message.trim(),origin:'chat',sourceTurn:turn.id,reportedAt:new Date().toISOString()};
    });
    const previouslySaved = body.filter(item => turn.id && item.sourceTurn === turn.id);
    if (entries.some(entry => previouslySaved.some(item => key(item) === key(entry)))) {
      return {body,activity:{recordIds:previouslySaved.map(item => item.id)}};
    }
    return {body:[...entries,...body],activity:{recordIds:entries.map(item => item.id)}};
  }

  function bodyFollowUp(state, message, turn, priorReply) {
    const pending = priorReply?.bodyFollowUp;
    const record = pending && (state.body || []).find(item => item.id === pending.id && item.env === state.env && item.symptom !== 'resolved');
    if (!record) return null;
    const text = fold(message).trim();
    if (/^(?:what do you mean|what does that mean|can you explain|que quieres decir|que significa)/.test(text)) {
      return {body:state.body,text:pending.field === 'intensity' ? 'Use 0 for no pain and 10 for the strongest pain you can imagine. What number fits now?' : 'Tell me when you first noticed this concern, for example this shift or yesterday.',bodyFollowUp:pending};
    }
    if (pending.field === 'intensity' && text === 'skip pain rating') {
      return {body:state.body,text:'You can tell me more about how you’re feeling whenever you’re ready.'};
    }
    const score = /^(?:(?:the )?(?:pain|intensity) is )?(10|[0-9])(?:\s*\/\s*10| out of 10)?[.! ]*$/.exec(text);
    if (pending.field === 'intensity' && !score) return null;
    const onsetText = text.replace(/,? but (?:it was (?:not that strong|milder|less intense|less painful)(?: back then| then)?|it (?:got|is) (?:worse|stronger) (?:today|now))[.! ]*$/,'');
    if (pending.field === 'onset' && !/^(?:(?:it started|i first noticed it|empezo) )?(?:(?:about|around|roughly|hace|desde) )?(?:(?:a|an|one|two|three|\d+) (?:minutes?|hours?|days?|weeks?) ago|\d+ (?:minutos?|horas?|dias?|semanas?)|this (?:shift|morning|afternoon|evening)|today|yesterday|last (?:night|week)|just now|hoy|ayer|ahora)[.! ]*$/.test(onsetText)) return null;
    const updated = {...record,reportedAt:new Date().toISOString(),sourceTurns:[...(record.sourceTurns || [record.sourceTurn]).filter(Boolean),turn.id]};
    if (pending.field === 'intensity') updated.intensity = Number(score[1]);
    else updated.onset = message.trim().slice(0,500);
    const body = (state.body || []).map(item => item.id === record.id ? updated : item);
    const timingKnown = record.onset || /\b(?:just|today|yesterday|since|hours?|minutes?|days?|hoy|ayer|desde|hace)\b/i.test(record.notes || '');
    return {body,text:pending.field === 'intensity' && !timingKnown ? 'I saved that intensity. When did this concern first start?' : 'I updated the concern in your body map.',
      ...(pending.field === 'intensity' && !timingKnown ? {bodyFollowUp:{id:record.id,field:'onset'}} : {})};
  }

  function bodyQuestion(state, message, turn) {
    const record = activeBody(state).find(item => item.sourceTurn === turn.id && item.intensity == null);
    if (!record || message.includes('?') || /\b(?:what|how|why|can i|should i|que hago|como)\b/i.test(message)) return null;
    return {text:'I saved the concern in your body map. On a scale from 0 to 10, how strong is it now?',bodyFollowUp:{id:record.id,field:'intensity'}};
  }

  const bodyMapWords = /\b(?:body[\s-]*map|mapa corporal)\b/;
  const bodyLabels = {head:'head',neck:'neck',torso:'chest',abdomen:'abdomen',hip:'hip',lshoulder:'left shoulder',
    rshoulder:'right shoulder',larm:'left arm',rarm:'right arm',lhand:'left hand',rhand:'right hand',
    lleg:'left leg',rleg:'right leg',lfoot:'left foot',rfoot:'right foot'};
  const reportSubjects = [
    ['pain',/\b(?:pain|hurt\w*|ache\w*|headaches?|dolor|duele\w*)\b/],
    ['discomfort',/\b(?:discomfort|malestar\w*|molestia\w*)\b/],
    ['nausea',/\b(?:nause\w*|vomit\w*)\b/],
    ['injury',/\b(?:injur\w*|broke|broken|fractur\w*|lesion\w*)\b/],
    ['tingling',/\b(?:tingl\w*|numb\w*|hormigue\w*|entumec\w*)\b/],
    ['weakness',/\b(?:weak\w*|debil\w*)\b/],
    ['stiffness',/\b(?:stiff\w*|rigid\w*)\b/],
    ['irritation',/\b(?:irritat\w*|irrita\w*)\b/]
  ];
  const activityExplanations = {
    area:'I needed a more specific body area to save it. Where did you feel it?',
    uncategorized:'The wording did not match an automatic Body map category. To add it, choose Other and describe it under What changed.',
    practice:'The report was phrased as a drill or hypothetical case.',
    'other-person':'The concern was reported for someone else. Body map belongs to your signed-in profile.',
    past:'The report described a past symptom without saying it was still present.',
    clarification:'I was waiting for you to clarify the symptom or body area.'
  };
  const bodyMapSubject = (text) => reportSubjects.find(([,pattern]) => pattern.test(text));

  function bodyMapRequest(message,timeline) {
    const text = fold(message).trim().replace(/^[¿¡]+/,'');
    if (!/^(?:please\s+)?(?:why|how come|how|where|did(?:nt)?|have|is|can|could|what(?:s)?|which|show|puedes|por que|como|donde|que|cual(?:es)?|revisa|muestra)\b/.test(text)) return '';
    const mapped = bodyMapWords.test(text);
    const saved = /\b(?:record\w*|report\w*|log(?:ged|ging)?|sav(?:e|ed)|register\w*|track\w*|add\w*|miss\w*|show\w*|see|guard\w*|anot\w*|registr\w*|aparece|esta)\b/.test(text);
    const listing = /^(?:please )?(?:what|which|show(?: me)?|que|cuales|muestra)(?:\s+\w+){0,5}\s+(?:issues?|symptoms?|concerns?|entries|molestias|sintomas|registros)\b/.test(text);
    if (mapped) {
      if (/^(?:please )?(?:where|how (?:do|can) i|how to|donde|como puedo|como agrego)\b/.test(text)) return 'guide';
      if (listing || /^(?:whats|what is) (?:in|on)\b/.test(text) ||
          /\b(?:show(?: me)?|see|view|open) (?:the |my )?(?:body[\s-]*map|mapa corporal)[.?! ]*$/.test(text)) return 'list';
      if (/^(?:(?:what is|whats) (?:the )?|how does (?:the )?)(?:body[\s-]*map|mapa corporal)(?: work)?[.?! ]*$/.test(text)) return 'guide';
      return saved || /\b(?:why|how come|did(?:nt)?|por que)\b/.test(text) ? 'status' : '';
    }
    if (listing && /\b(?:reported|recorded|saved|logged|registrad\w*|reporte|guarde)\b/.test(text) &&
        /\b(?:i|my|me|you|tengo|mis|he|te)\b/.test(text)) return 'list';
    const recent = timeline.at(-1);
    const recentReport = timeline.findLast(turn => turn.role === 'user' && !turn.bodyMapRequest);
    const inContext = recent?.bodyFollowUp || recent?.openBodyMap || recentReport?.bodyMapActivity;
    return inContext && saved && /^(?:why|how come|where|did(?:nt)?|have|is|por que|donde)\b/.test(text) &&
      (bodyMapSubject(text) || /\b(?:it|that|the symptom|the concern|eso|la molestia)\b/.test(text)) ? 'status' : '';
  }

  function bodyMapReply(state, request, message, timeline = []) {
    const active = activeBody(state);
    const label = record => {
      const area = record.region === 'abdomen' && record.side === 'back' ? 'lower back' : bodyLabels[record.region];
      if (record.region === 'head' && record.symptom === 'pain') return 'headache';
      if (!area) return 'a recorded concern';
      if (record.symptom === 'other' || record.symptom === 'resolved') return 'concern in the '+area;
      return record.symptom+' in the '+area;
    };
    const summary = record => label(record)+(record.intensity == null ? '' : ' ('+record.intensity+'/10)');
    if (request === 'guide') return '1. Open Health → Physical → Body map.\n2. Select the body area and symptom.\n3. Set the intensity, add any details, and select Save symptom.';
    if (request === 'list') return active.length ?
      'Your active Body map entries for this mission stage are '+active.slice(0,5).map(summary).join(', ')+
      (active.length > 5 ? '. Open Body map to see the full list.' : '.') :
      'I checked Body map. You have no active entries for this mission stage. You can open it to review your recorded history.';

    const text = fold(message);
    const mentionedAreas = bodyRegions(text);
    const [symptom,pattern] = bodyMapSubject(text) || [];
    const stageRecords = (state.body || []).filter(item => item.env === state.env);
    const linkedRecords = turn => stageRecords.filter(item => turn.id &&
      (item.sourceTurn === turn.id || item.sourceTurns?.includes(turn.id) ||
      turn.bodyMapActivity?.recordIds?.includes(item.id)));
    const matchesReport = turn => {
      if (turn.role !== 'user' || turn.env !== state.env || turn.bodyMapRequest ||
          !['chat','physical','check',undefined].includes(turn.mode)) return false;
      const reportText = fold(turn.content);
      const linked = linkedRecords(turn);
      if (pattern && !pattern.test(reportText) && !linked.some(item => item.symptom === symptom)) return false;
      if (!mentionedAreas.length) return turn.bodyMapActivity || linked.length;
      return [...bodyRegions(reportText),...linked.map(item => item.region)].some(area => mentionedAreas.includes(area));
    };
    const related = timeline.findLast(matchesReport) || ((mentionedAreas.length || symptom) ?
      (state.conversations || []).findLast(matchesReport) : undefined);
    if (related) {
      const saved = linkedRecords(related).sort((a,b) => (b.reportedAt || b.date).localeCompare(a.reportedAt || a.date));
      if (saved.length) {
        const live = active.find(item => key(item) === key(saved[0]));
        return live?.id === saved[0].id ? 'I found your active Body map entry for '+summary(live)+'.' :
          'I found the Body map record for '+label(saved[0])+'. Open that area to see its latest status and history.';
      }
      if (related.bodyMapActivity?.recordIds?.length) {
        return 'I saved that report at the time. Open Body map to see the latest entry for that area.';
      }
      const reason = related.bodyMapActivity?.reason;
      if (Object.hasOwn(activityExplanations,reason)) {
        return 'I checked Body map. That report was not added automatically. '+activityExplanations[reason];
      }
      return 'I checked Body map for this mission stage. I could not link a saved entry to that report, and there is no saved reason.';
    }
    if (mentionedAreas.length || symptom) {
      const known = active.find(item => (!mentionedAreas.length || mentionedAreas.includes(item.region)) &&
        (!symptom || item.symptom === symptom || pattern.test(fold(item.notes))));
      if (known) return 'I found an active Body map entry for '+summary(known)+'. Open the entry to check its details.';
      return 'I checked Body map. I found no matching entry for this mission stage.';
    }
    return 'I checked Body map for this mission stage. I could not link a saved entry to that report. Which symptom and body area should I check?';
  }

  function recordMedication(state, values, now = new Date()) {
    const id = values.id;
    if (!id || (state.medications || []).some(item => item.id === id)) return state;
    const name = String(values.name || '').trim();
    const amount = String(values.amount || '').trim();
    const taken = new Date(values.takenAt);
    if (!name || !amount || !Number.isFinite(taken.getTime()) || taken.getTime() > now.getTime()+60000) throw new Error('Enter the medication, amount and the time it was taken.');
    const duration = values.durationHours === '' || values.durationHours == null ? null : Number(values.durationHours);
    const basis = String(values.estimateSource || '').trim();
    if (duration != null && (!Number.isFinite(duration) || duration <= 0 || duration > 8760 || !basis)) {
      throw new Error('Enter a positive estimated duration and its medical reference or officer instruction.');
    }
    const used = values.unitsUsed === '' || values.unitsUsed == null ? 0 : Number(values.unitsUsed);
    if (!Number.isFinite(used) || used < 0) throw new Error('Enter a valid quantity used from stock.');
    const allSupplies = supplies(state);
    const item = allSupplies.find(entry => entry.id === values.supplyId);
    if (used && (!item || !Number.isFinite(item.quantity))) throw new Error('Confirm the supply’s stock before recording consumption.');
    if (used && (item.quantity < used || item.expires && item.expires < AstraEngine.dateKey())) throw new Error('The selected supply is expired or has insufficient stock.');
    const medicalSupplies = used ? [...(state.medicalSupplies || []).filter(entry => entry.id !== item.id),{...item,quantity:item.quantity-used}] : state.medicalSupplies;
    const entry = {id,env:state.env,name,amount,takenAt:taken.toISOString(),
      recordedAt:now.toISOString(),supplyId:item?.id,unitsUsed:used,estimateSource:basis,
      expectedUntil:duration == null ? null : new Date(taken.getTime()+duration*3600000).toISOString(),notes:String(values.notes || '').trim()};
    return {...state,medicalSupplies,medications:[entry,...(state.medications || [])]};
  }

  function medicationTime(item, now = Date.now()) {
    if (!item.expectedUntil) return 'Effect interval not recorded';
    const remaining = Date.parse(item.expectedUntil)-now;
    if (remaining <= 0) return 'Estimated interval ended';
    const minutes = Math.ceil(remaining/60000);
    return 'Estimated interval · '+(minutes >= 60 ? Math.floor(minutes/60)+' h '+minutes%60+' min' : minutes+' min')+' remaining';
  }

  function dueMedications(state, now = Date.now()) {
    const notified = new Set(state.medicationNotices || []);
    return (state.medications || []).filter(item => item.env === state.env && item.expectedUntil &&
      Date.parse(item.expectedUntil) <= now && !notified.has(item.id));
  }

  return {loadCatalog,supplies,reference,findMedication,mentionedMedications,routineMedicationReport,referenceOptions,alternatives,activeBody,correctBodyRegions,checkInBody,captureBody,captureBodyStatus,bodyFollowUp,bodyQuestion,bodyMapRequest,bodyMapReply,recordMedication,medicationTime,dueMedications};
})();
