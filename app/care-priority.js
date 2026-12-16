'use strict';

globalThis.CarePriority = (() => {
  const labels = {monitor:'Monitor',review:'Medical review',immediate:'Immediate help'};

  function get(record, activeIncident) {
    if (!record || record.symptom === 'resolved') return '';
    if (record.sourceTurn && record.sourceTurn === activeIncident?.concernTurn) return 'immediate';
    if (record.symptom === 'injury' || record.symptom === 'weakness' || record.symptom === 'tingling') return 'review';
    const notes = HamLanguage.fold(record.notes || '');
    if (record.symptom === 'pain' && /\b(?:getting worse|worsening|sigue empeorando|cada vez peor)\b/.test(notes) &&
        !/\b(?:not|isnt|wasnt|never|no|if|hypothetically)\b/.test(notes)) return 'review';
    return 'monitor';
  }

  function badge(level) {
    return Object.hasOwn(labels,level) ? '<span class="care-priority priority-'+level+'" title="'+note(level)+'">'+labels[level]+'</span>' : '';
  }

  function forReport(records, turn, pending) {
    const record = records.find(item => item.sourceTurn === turn.id) || records.find(item => item.id === pending?.id);
    return get(record);
  }

  function note(level) {
    return {
      monitor:'Track this concern and report any worsening or new symptoms.',
      review:'Share this concern and any changes with the crew medical officer.',
      immediate:'Follow the current mission’s approved procedure and contact the crew medical officer.'
    }[level] || '';
  }

  return {get,badge,forReport};
})();
