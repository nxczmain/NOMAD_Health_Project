'use strict';

const CrewSosUI = (() => {
  const bridge = globalThis.chrome?.webview;
  const initial = document.getElementById('sos-launcher');
  const tray = document.getElementById('sos-tray');
  let owner, configuration, identity, connection, pendingJoin, outgoing, hold;
  const incoming = new Map();

  function post(operation, fields = {}) {
    if (!bridge) return false;
    try {
      bridge.postMessage('nomad-sos\n'+JSON.stringify({operation,...fields}));
      return true;
    } catch { return false; }
  }

  function readSettings(key) {
    try {
      const value = JSON.parse(localStorage.getItem('nomad-sos-v1:'+key));
      return value && /^[a-f0-9]{32}$/i.test(value.key) && typeof value.location === 'string' ?
        {key:value.key.toLowerCase(),location:value.location.slice(0,100)} : null;
    } catch { return null; }
  }

  function renderTray() {
    const cards = [...incoming.values()].filter(alert => !alert.hidden).reverse().map(alert =>
      '<section class="sos-card sos-incoming"><h2>SOS from '+escape(alert.name)+'</h2>'+
      '<p>'+escape(alert.stage)+' · '+escape(new Date(alert.at).toLocaleTimeString())+'</p>'+
      (alert.location ? '<p>Location · '+escape(alert.location)+'</p>' : '')+
      (alert.responding ? '<p>You marked yourself as responding.</p>'+button('Hide','sos-hide','compact','data-id="'+escape(alert.id)+'"') :
        button('I’m responding','sos-respond','primary compact','data-id="'+escape(alert.id)+'"'))+'</section>');
    if (outgoing) {
      const text = {
        sending:'Sending SOS…',
        delivered:'Delivered to '+outgoing.delivered+' crew terminal'+(outgoing.delivered === 1 ? '' : 's')+'.',
        responding:'Help acknowledged by '+(outgoing.responders || []).join(', ')+'.',
        'not-delivered':'Not delivered. Use your mission’s alternate way to call for help.'
      }[outgoing.status];
      cards.unshift('<section class="sos-card"><h2>SOS status</h2><p>'+escape(text)+'</p>'+
        (outgoing.status === 'sending' ? '' : button('Hide status','sos-hide-status','compact'))+'</section>');
    }
    tray.innerHTML = cards.join('');
    tray.hidden = !cards.length || !owner;
    initial.disabled = outgoing?.status === 'sending';
  }

  function connectionLabel() {
    if (!bridge) return 'Open the NOMAD desktop app to use the crew SOS channel.';
    if (!configuration) return 'Enter the same mission code on each crew terminal.';
    if (!connection) return 'Opening the crew SOS channel…';
    return connection.ready ? 'SOS channel ready on this terminal.' : connection.message;
  }

  function showConnection() {
    const status = $('sos-connection');
    if (status) status.textContent = connectionLabel();
  }

  function refresh() {
    const key = session?.key;
    if (owner !== key) {
      cancelHold();
      if (owner) post('leave');
      owner = key;
      identity = undefined;
      pendingJoin = undefined;
      outgoing = undefined;
      connection = undefined;
      incoming.clear();
      configuration = key ? readSettings(key) : null;
      renderTray();
    }
    initial.hidden = !key;
    if (!key || !configuration) return;
    const details = {name:state.profile.name.trim().slice(0,80),location:configuration.location,stage:environment().name};
    const signature = JSON.stringify(details)+configuration.key;
    if (signature === identity) return;
    identity = signature;
    if (connection?.ready) {
      post('identity',details);
    } else {
      pendingJoin = crypto.randomUUID().replaceAll('-','');
      if (!post('join',{id:pendingJoin,key:configuration.key,...details})) {
        connection = {ready:false,message:'Open the NOMAD desktop app to start SOS.'};
      }
    }
  }

  bridge?.addEventListener('message',({data}) => {
    if (data?.channel !== 'nomad-sos' || !owner) return;
    if (data.type === 'connection' && data.id === pendingJoin) {
      connection = data;
      showConnection();
    } else if (data.type === 'incoming' && !incoming.has(data.id)) {
      incoming.set(data.id,data);
      renderTray();
    } else if (data.type === 'delivery' && outgoing?.id === data.id) {
      outgoing = {...outgoing,...data};
      renderTray();
    }
  });

  function cancelHold() {
    if (!hold) return;
    clearTimeout(hold.timer);
    hold = undefined;
    initial.classList.remove('holding');
  }

  function activate() {
    cancelHold();
    if (!owner || outgoing?.status === 'sending') return;
    if (!connection?.ready) {
      showRoute('settings','sos-mission-code');
      notify(configuration ? 'The SOS channel is unavailable.' : 'Set up the mission SOS channel first.');
      return;
    }
    const id = crypto.randomUUID().replaceAll('-','');
    outgoing = {id,status:'sending'};
    if (!post('send',{id})) outgoing.status = 'not-delivered';
    renderTray();
  }

  function startHold(type,id) {
    if (!owner || initial.disabled || hold || initial.hidden) return;
    initial.classList.add('holding');
    hold = {type,id,timer:setTimeout(activate,1000)};
  }

  initial.addEventListener('pointerdown',event => {
    if (event.button !== 0 || !event.isPrimary) return;
    initial.setPointerCapture(event.pointerId);
    startHold('pointer',event.pointerId);
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) initial.addEventListener(type,event => {
    if (hold?.type === 'pointer' && hold.id === event.pointerId) cancelHold();
  });
  initial.addEventListener('keydown',event => {
    if (![' ','Enter'].includes(event.key)) return;
    event.preventDefault();
    if (!event.repeat) startHold('key',event.key);
  });
  initial.addEventListener('keyup',event => {
    if (![' ','Enter'].includes(event.key)) return;
    event.preventDefault();
    if (hold?.type === 'key' && hold.id === event.key) cancelHold();
  });
  initial.addEventListener('blur',() => { if (hold?.type === 'key') cancelHold(); });
  window.addEventListener('blur',cancelHold);

  function settings() {
    return card('Crew SOS','<p>Use the same mission code on each signed-in crew terminal on the same local network.</p>'+
      '<form id="sos-settings-form">'+field('Mission code','<input id="sos-mission-code" name="mission" type="password" minlength="32" maxlength="32" autocomplete="off" pattern="[0-9a-fA-F]{32}" value="'+escape(configuration?.key || '')+'" required>')+
      '<div class="actions">'+button('Generate mission code','sos-generate','compact')+button('Show code','sos-show','compact')+'</div>'+
      field('Location (optional)','<input name="location" maxlength="100" value="'+escape(configuration?.location || '')+'" placeholder="For example, habitat lab">')+
      '<div class="actions"><button class="button primary" type="submit">Connect SOS</button>'+
      (configuration ? button('Disconnect','sos-disconnect','compact') : '')+'</div></form><p id="sos-connection" role="status">'+escape(connectionLabel())+'</p>');
  }

  function configure(form) {
    if (!owner) return;
    const key = form.elements.mission.value.trim().toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(key)) return;
    const value = {key,location:form.elements.location.value.trim()};
    try { localStorage.setItem('nomad-sos-v1:'+owner,JSON.stringify(value)); }
    catch { notify('Could not save the SOS channel settings.'); return; }
    if (configuration?.key !== key) {
      outgoing = undefined;
      incoming.clear();
      renderTray();
    }
    const sameChannel = configuration?.key === key && connection?.ready;
    configuration = value;
    if (!sameChannel) connection = undefined;
    identity = undefined;
    refresh();
    render();
  }

  function click(control) {
    const {action,id} = control.dataset;
    if (!action.startsWith('sos-') || !owner) return false;
    if (action === 'sos-generate') {
      const input = $('sos-mission-code');
      input.value = [...crypto.getRandomValues(new Uint8Array(16))].map(value=>value.toString(16).padStart(2,'0')).join('');
      input.type = 'text';
      input.focus();
      input.select();
      const toggle = document.querySelector('[data-action="sos-show"]');
      toggle.textContent = 'Hide code';
    } else if (action === 'sos-show') {
      const input = $('sos-mission-code');
      input.type = input.type === 'password' ? 'text' : 'password';
      control.textContent = input.type === 'password' ? 'Show code' : 'Hide code';
    } else if (action === 'sos-disconnect') {
      try { localStorage.removeItem('nomad-sos-v1:'+owner); }
      catch { notify('Could not update the SOS channel settings.'); return true; }
      post('leave');
      configuration = identity = connection = pendingJoin = outgoing = undefined;
      incoming.clear();
      renderTray();
      render();
    } else if (action === 'sos-respond') {
      const alert = incoming.get(id);
      if (alert && post('respond',{id})) {
        alert.responding = true;
        renderTray();
      }
    } else if (action === 'sos-hide') {
      const alert = incoming.get(id);
      if (alert?.responding) {
        alert.hidden = true;
        renderTray();
      }
    } else if (action === 'sos-hide-status') {
      outgoing = undefined;
      renderTray();
    }
    return true;
  }

  return {refresh,settings,configure,click};
})();
