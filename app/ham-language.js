'use strict';

globalThis.HamLanguage = (() => {
  const reflexive = /\b(my|your|him|her|it|our|them)[\t -]+(self|slef|sellf|sef|sefl|selves)\b(?![\t -]+(?:esteem|care|control|worth|image|respect|confidence|discipline|defen[cs]e|awareness)\b)/gi;
  const selfWord = 'myself';
  const selfTypos = new Set();
  for (let index = 0; index < selfWord.length; index++) {
    const left = selfWord.slice(0,index);
    const right = selfWord.slice(index+1);
    const letter = selfWord[index];
    selfTypos.add(left+right);
    selfTypos.add(left+letter+letter+right);
    if (right) selfTypos.add(left+right[0]+letter+right.slice(1));
  }
  const spelling = [
    [/\b(?:hutr|hrut|huurt|hurrt)(ing)?\b/gi,'hurt$1'],
    [/\b(?:klil|kiil)\b/gi,'kill'],
    [/\b(?:hram|hamr)\b/gi,'harm'],
    [/\bstalb[\t ]+eand\b/gi,'stable and'],
    [/\b(?:stalbe|stabel)\b/gi,'stable'],
    [/\b(?:dizy|dizzi|dizzzy)\b/gi,'dizzy'],
    [/\b(?:head[\t -]+ache|heaadache)\b/gi,'headache'],
    [/\b(?:diharrea|diharea|diahrea|diarhea|diarrhoea)\b/gi,'diarrhea'],
    [/\bdiarea\b/gi,'diarrea'],
    [/\bbomit(ing|ed|s)?\b/gi,'vomit$1'],
    [/\bbomit(ar|ado|o|os|a)\b/gi,'vomit$1'],
    [/\b(?:ibuprofrn|ibuprofin|ibuprophen|ibuoprofen|ibuprofeno)\b/gi,'ibuprofen'],
    [/\bnauseus\b/gi,'nauseous'],
    [/\bradiaton\b/gi,'radiation'],
    [/\bmejo[r]{2,}\b/gi,'mejor']
  ];

  const searchWords = new Set(['headache','diarrhea','diarrea','nausea','nauseas','vomiting','vomitado','dizziness','dehydration',
    'microgravity','microgravedad','pressure','fracture','fractura','constipation','radiation','radiacion','palpitations']);
  const clearTypos = new Map();
  for (const word of searchWords) {
    for (let index = 0; index < word.length; index++) {
      const left = word.slice(0,index);
      const right = word.slice(index+1);
      const letter = word[index];
      const variants = [left+letter+letter+right];
      if (right) variants.push(left+right,left+right[0]+letter+right.slice(1));
      for (const variant of variants) {
        if (searchWords.has(variant)) continue;
        if (!clearTypos.has(variant)) clearTypos.set(variant,word);
        else if (clearTypos.get(variant) !== word) clearTypos.set(variant,null);
      }
    }
  }

  function interpret(text) {
    let value = String(text ?? '').normalize('NFKC').replace(/[\u200B\u200C\u200D\uFEFF]/g,'')
      .replace(reflexive,(_,owner,ending) => owner+(ending.toLowerCase() === 'selves' ? 'selves' : 'self'))
      .replace(/\b[a-z]{5,7}\b/gi,word => selfTypos.has(word.toLowerCase()) ? selfWord : word);
    for (const [pattern,replacement] of spelling) value = value.replace(pattern,replacement);
    return value.replace(/\b[a-z]{5,}\b/gi,word=>clearTypos.get(word.toLowerCase()) || word);
  }

  function fold(text) {
    return interpret(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f’']/g,'');
  }

  const vagueIllness = /^(?:i (?:just )?(?:feel|am feeling) (?:bad|sick|unwell|off|not well)|im (?:not feeling well|feeling (?:bad|sick|unwell|off))|i dont feel (?:well|good|right)|me siento (?:muy )?mal|no me siento bien)[.!? ]*$/;
  const vagueReply = /^(?:yes|no|yeah|nope|ok|okay|both|either|i dont know|not sure|something|no se|si|ambos|los dos)$/;
  const ordinaryTerms = new Set('headache diarrhea nausea vomiting dizzy dizziness tired pain hurt hurts sick blood fever sleep symptom symptoms help procedure checklist reference advice document'.split(' '));
  const termPattern = term => new RegExp('(?<![\\p{L}\\p{N}])'+term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?![\\p{L}\\p{N}])','iu');
  const termChoice = (label, value = label) => ({label,value});

  function searchClarification(text, proposal) {
    const question = interpret(text);
    const wording = fold(question).trim();
    if (vagueIllness.test(wording)) return {kind:'detail',question};
    const aboutBody = /\b(?:pain|hurt\w*|ache\w*|sore|dolor|duele)\b/.test(wording);
    if (aboutBody && /\bcabera\b/.test(wording)) {
      return {kind:'term',question,term:'cabera',choices:[termChoice('head','cabeza'),termChoice('hip','cadera')]};
    }
    if (aboutBody && /\bmy ip\b/.test(wording)) {
      return {kind:'term',question,term:'ip',choices:[termChoice('hip'),termChoice('lip')]};
    }
    if (/\bseal\b/.test(wording) && /\b(?:procedure|checklist|manual|instructions?|protocol)\b/.test(wording) &&
        !/\b(?:cabin|window|hatch|spacesuit|suit|helmet|airlock|bag|o[- ]?ring)\b/.test(wording)) {
      return {kind:'term',question,term:'seal',choices:[termChoice('hatch seal'),termChoice('spacesuit seal')]};
    }
    const term = typeof proposal?.term === 'string' ? proposal.term.trim() : '';
    if (!/^[\p{L}][\p{L}\p{N}-]*(?: [\p{L}][\p{L}\p{N}-]*){0,2}$/u.test(term) || term.length > 36 ||
        ordinaryTerms.has(fold(term)) || !termPattern(term).test(question) || !Array.isArray(proposal.choices)) return null;
    const choices = [...new Map(proposal.choices.filter(value => typeof value === 'string')
      .map(value => value.trim()).filter(value => /^[\p{L}][\p{L}\p{N} /-]{1,44}$/u.test(value) && fold(value) !== fold(term))
      .map(value => [fold(value),termChoice(value)])).values()].slice(0,2);
    if (choices.length !== 2 || choices.some(choice => termPattern(choice.value).test(question))) return null;
    return {kind:'term',question,term,choices};
  }

  function clarificationPrompt(pending) {
    if (pending.kind === 'detail') return 'What are you feeling right now?';
    const [first,second] = pending.choices;
    return 'By “'+pending.term+'”, do you mean '+first.label+' or '+second.label+'?';
  }

  function resumeSearch(pending, text) {
    if (!pending || typeof pending.question !== 'string') return null;
    const reply = interpret(text).trim();
    const answer = reply.replace(/^(?:i (?:meant|mean)|(?:me refiero a|quise decir))\s+/i,'').replace(/[.!?]+$/,'').trim();
    const wording = fold(answer);
    if (/^(?:never mind|forget it|new question|cancel|stop|skip|lets talk about something else|olvidalo|otra pregunta)\b/.test(wording)) return null;
    if (pending.kind === 'detail') {
      if (!wording || vagueReply.test(wording) || vagueIllness.test(wording)) return {clarification:pending};
      if (/^(?:hello|hi|hey|thanks|thank you)[.! ]*$/.test(wording) || /^(?:can|could|would|what|why|where|how|find|show)\b/.test(wording)) return null;
      return {question:reply};
    }
    if (pending.kind !== 'term' || !Array.isArray(pending.choices) || pending.choices.length !== 2) return null;
    const fragment = wording.replace(/^(?:its|it is) /,'').replace(/^(?:the|my|a|la|el) /,'');
    const choice = pending.choices.find(item => [fold(item.label),fold(item.value)].includes(fragment)) ||
      (/^(?:first(?: one| option)?|1)$/.test(fragment) ? pending.choices[0] : /^(?:second(?: one| option)?|2)$/.test(fragment) ? pending.choices[1] : null);
    if (choice) return {question:pending.question.replace(termPattern(pending.term),()=>choice.value)};
    if (/\?|^(?:i (?:have|feel|want|need|am)|im|hello|hi|thanks|thank you|find|show|what|how|why|where|can|could|would|tell|summarize|look up|explain)\b/.test(wording)) return null;
    return {clarification:pending};
  }

  return {interpret,fold,searchClarification,clarificationPrompt,resumeSearch};
})();
