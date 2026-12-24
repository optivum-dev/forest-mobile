(function () {
  const COSTS_KEY = 'forest_costs_v1';
  const REGION_KEY = 'forest_region_prefs_v1';
  const TRASH_KEY = 'forest_trash_threads_v1';
  const ADVISORS_KEY = 'forest_advisors_v1';
  const TRASH_TTL_DAYS = 30;

  const FB_PROJECT_ID = 'plan-lekcji-67743';
  const FB_FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FB_PROJECT_ID}/databases/(default)/documents`;

  const EU_COUNTRIES = [
    'Austria', 'Belgia', 'Bułgaria', 'Chorwacja', 'Cypr', 'Czechy', 'Dania',
    'Estonia', 'Finlandia', 'Francja', 'Grecja', 'Hiszpania', 'Holandia',
    'Irlandia', 'Litwa', 'Luksemburg', 'Łotwa', 'Malta', 'Niemcy', 'Polska',
    'Portugalia', 'Rumunia', 'Słowacja', 'Słowenia', 'Szwecja', 'Węgry', 'Włochy'
  ];

  const defaultCosts = {
    smsPrice: 0.39,
    mmsPrice: 0.99,
    minutePrice: 0.69,
    euDataMbPrice: 0.02,
    nonEuDataMbPrice: 1.50,
    trashAutoDeleteDays: TRASH_TTL_DAYS
  };

  function readLs(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }
  function writeLs(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
  }

  function normDigits(v) { return String(v || '').replace(/\D+/g, ''); }
  function toMoney(v) {
    const n = Number(String(v ?? 0).replace(',', '.'));
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }
  function fmtZl(n) { return `${toMoney(n).toFixed(2).replace('.', ',')} zł`; }
  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function toFsValue(val) {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
    if (typeof val === 'string') return { stringValue: val };
    if (Array.isArray(val)) return { arrayValue: { values: val.map(toFsValue) } };
    if (typeof val === 'object') {
      const fields = {};
      for (const [k, v] of Object.entries(val)) {
        if (v !== undefined) fields[k] = toFsValue(v);
      }
      return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
  }

  async function replicateConfigDoc(docId, payload) {
    try {
      const fields = {};
      for (const [k, v] of Object.entries(payload || {})) {
        if (v !== undefined) fields[k] = toFsValue(v);
      }
      fields.updatedAtMs = { integerValue: String(Date.now()) };
      await fetch(`${FB_FIRESTORE_BASE}/forest_config/${encodeURIComponent(docId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields })
      });
    } catch (_) {}
  }

  async function replicateMessageDoc(msg) {
    if (!msg || !msg.id) return;
    try {
      const fields = {};
      for (const [k, v] of Object.entries(msg)) {
        if (v !== undefined) fields[k] = toFsValue(v);
      }
      await fetch(`${FB_FIRESTORE_BASE}/forest_messages/${encodeURIComponent(String(msg.id))}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields })
      });
    } catch (_) {}
  }

  async function deleteFirestoreMessageDoc(msgId) {
    if (!msgId) return;
    try {
      await fetch(`${FB_FIRESTORE_BASE}/forest_messages/${encodeURIComponent(String(msgId))}`, {
        method: 'DELETE'
      });
    } catch (_) {}
  }

  function getCosts() { return { ...defaultCosts, ...readLs(COSTS_KEY, {}) }; }
  function setCosts(c) {
    const merged = { ...defaultCosts, ...c };
    writeLs(COSTS_KEY, merged);
    replicateConfigDoc('costs', merged);
  }

  function getRegionPrefs() { return readLs(REGION_KEY, {}); }
  function setRegionPrefs(p) {
    writeLs(REGION_KEY, p);
    replicateConfigDoc('region_prefs', { prefs: p });
  }

  function getTrashThreads() { return readLs(TRASH_KEY, []); }
  function setTrashThreads(t) {
    writeLs(TRASH_KEY, t);
    replicateConfigDoc('trash', { items: t });
  }

  function getAdvisors() { return readLs(ADVISORS_KEY, []); }
  function setAdvisors(a) {
    writeLs(ADVISORS_KEY, a);
    replicateConfigDoc('advisors', { items: a });
  }

  function purgeExpiredTrash() {
    const costs = getCosts();
    const ttlMs = (Number(costs.trashAutoDeleteDays) || TRASH_TTL_DAYS) * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const list = getTrashThreads();
    const kept = list.filter(item => (now - Number(item.deletedAtMs || 0)) < ttlMs);
    if (kept.length !== list.length) {
      setTrashThreads(kept);
    }
    return kept;
  }

  function syncAdvisorsToUsers() {
    try {
      const advisors = getAdvisors();
      const users = readLs('forest_users_v1', []);
      if (!Array.isArray(users)) return;
      let changed = false;
      for (const adv of advisors) {
        const idx = users.findIndex(u => String(u.id) === String(adv.id) || (u.login && String(u.login).toLowerCase() === String(adv.login).toLowerCase()));
        const record = {
          id: adv.id,
          name: adv.name,
          login: String(adv.login || '').toLowerCase(),
          email: adv.email || '',
          phone: adv.phone || '',
          phoneDigits: normDigits(adv.phone || ''),
          password: adv.password,
          role: 'ADMIN',
          advisorRole: true,
          simLines: [],
          ussdPromotions: []
        };
        if (idx >= 0) {
          users[idx] = { ...users[idx], ...record };
        } else {
          users.push(record);
        }
        changed = true;
      }
      if (changed) writeLs('forest_users_v1', users);
    } catch (_) {}
  }

  function chargeFromLineOrPackage(senderDigits, opts) {
    const { kind = 'sms', units = 1, sizeMb = 0, isMms = false, userId = null } = opts || {};
    const costs = getCosts();
    const regionPrefs = getRegionPrefs();
    const users = readLs('forest_users_v1', []);
    if (!Array.isArray(users) || !users.length) return { ok: true, charged: 0, source: 'brak_konta' };

    const uIdx = userId
      ? users.findIndex(u => String(u.id) === String(userId))
      : users.findIndex(u => Array.isArray(u.simLines) && u.simLines.some(l => normDigits(l.phone) === senderDigits));
    if (uIdx === -1) return { ok: true, charged: 0, source: 'brak_uzytkownika' };

    const user = users[uIdx];
    const lines = Array.isArray(user.simLines) ? user.simLines : [];
    const lIdx = lines.findIndex(l => normDigits(l.phone) === senderDigits);
    if (lIdx === -1) return { ok: true, charged: 0, source: 'brak_numeru' };

    const line = lines[lIdx];
    const reg = regionPrefs[String(user.id)] || { mode: 'eu', country: 'Polska' };
    const isOutsideEu = reg.mode === 'outside_eu';

    let charged = 0;
    let source = 'pakiet';

    if (kind === 'sms') {
      const unitPrice = isMms ? toMoney(costs.mmsPrice) : toMoney(costs.smsPrice);
      const balance = toMoney(line.balance || 0);
      if (balance >= unitPrice) {
        line.balance = toMoney(balance - unitPrice);
        charged = unitPrice;
        source = 'konto_sms_mms';
      }
    } else if (kind === 'minutes') {
      const totalCost = toMoney(Number(units || 1) * toMoney(costs.minutePrice));
      const balance = toMoney(line.balance || 0);
      if (balance >= totalCost) {
        line.balance = toMoney(balance - totalCost);
        charged = totalCost;
        source = 'konto_minuty';
      }
    } else if (kind === 'data' || kind === 'attachment') {
      const mb = Math.max(0.1, Number(sizeMb || 0.5));
      line.usage = { ...(line.usage || { smsSent: 0, rcsDataMb: 0 }), rcsDataMb: Math.round((Number(line.usage?.rcsDataMb || 0) + mb) * 10) / 10 };
      const bonuses = line.topupBonuses || { gb: 0, minutes: 0, sms: 0 };
      const gbNeeded = mb / 1024;
      if (!isOutsideEu && Number(bonuses.gb || 0) >= gbNeeded) {
        bonuses.gb = Math.max(0, Math.round((Number(bonuses.gb || 0) - gbNeeded) * 10000) / 10000);
        line.topupBonuses = bonuses;
        source = 'pakiet_ue';
      } else {
        const ratePerMb = isOutsideEu ? toMoney(costs.nonEuDataMbPrice) : toMoney(costs.euDataMbPrice);
        const cost = toMoney(mb * ratePerMb);
        const balance = toMoney(line.balance || 0);
        line.balance = toMoney(Math.max(0, balance - cost));
        charged = Math.min(balance, cost);
        source = isOutsideEu ? 'konto_poza_ue' : 'konto_ue';
      }
    }

    lines[lIdx] = line;
    users[uIdx].simLines = lines;
    writeLs('forest_users_v1', users);
    return { ok: true, charged, source, isOutsideEu, country: reg.country || 'Polska' };
  }

  function moveThreadToTrash(peerDigits, peerDisplay) {
    const cleanPeer = normDigits(peerDigits);
    if (!cleanPeer) return;
    const msgs = readLs('forest_messages_v1', []);
    const threadMsgs = msgs.filter(m => normDigits(m.fromPhone) === cleanPeer || normDigits(m.toPhone) === cleanPeer);
    const trash = getTrashThreads();
    trash.unshift({
      id: `trash_${Date.now()}_${cleanPeer}`,
      peerDigits: cleanPeer,
      peerDisplay: peerDisplay || cleanPeer,
      deletedAtMs: Date.now(),
      messages: threadMsgs
    });
    setTrashThreads(trash);

    const remaining = msgs.filter(m => !(normDigits(m.fromPhone) === cleanPeer || normDigits(m.toPhone) === cleanPeer));
    writeLs('forest_messages_v1', remaining);

    try {
      const prefs = readLs('forest_rcs_prefs_v1', {});
      if (prefs && prefs[cleanPeer]) {
        delete prefs[cleanPeer];
        writeLs('forest_rcs_prefs_v1', prefs);
      }
    } catch (_) {}

    for (const m of threadMsgs) {
      if (m && m.id) deleteFirestoreMessageDoc(m.id);
    }

    if (typeof window.__forestSetActiveThreadPeer === 'function') window.__forestSetActiveThreadPeer('');
    if (typeof window.__forestReloadMessagesCache === 'function') window.__forestReloadMessagesCache(remaining);
    renderTrashPanel();
    if (typeof window.renderMessagesTab === 'function') window.renderMessagesTab();
  }

  function injectClientExtensions() {
    const portalTabs = document.querySelector('#panel-klienta .flex.flex-wrap.gap-2.p-1\\.5');
    if (portalTabs && !document.getElementById('tab-region-btn')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'tab-region-btn';
      btn.className = 'portal-tab px-5 py-2.5 rounded-xl text-xs font-semibold text-neutral-400 hover:text-white';
      btn.dataset.tab = 'tab-region';
      btn.textContent = 'Ustawienia Regionu';
      portalTabs.appendChild(btn);

      const dashView = document.getElementById('portal-dashboard-view');
      if (dashView && !document.getElementById('tab-region')) {
        const pane = document.createElement('div');
        pane.id = 'tab-region';
        pane.className = 'portal-pane hidden space-y-6';
        pane.innerHTML = `
          <div class="forest-card rounded-3xl p-6 space-y-5">
            <div>
              <h3 class="text-xl font-bold text-white">Ustawienia Regionu i Roamingu</h3>
              <p class="text-xs text-neutral-400 mt-1">Wybierz kraj w Unii Europejskiej, aby korzystać z Pakietu UE (Roaming UE). Jeśli zaznaczysz „Poza regionem UE”, internet i załączniki będą rozliczane z konta według cennika administratora.</p>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label class="p-4 rounded-2xl bg-black border border-white/15 flex items-start gap-3 cursor-pointer">
                <input type="radio" name="forest-region-mode" id="region-mode-eu" value="eu" class="mt-1 accent-white">
                <div class="text-xs">
                  <div class="font-bold text-white">W Unii Europejskiej (Pakiet UE / Roaming UE)</div>
                  <div class="text-neutral-400 mt-0.5">Zużycie danych i załączników idzie z pakietu UE, a po wyczerpaniu według cennika UE.</div>
                </div>
              </label>
              <label class="p-4 rounded-2xl bg-black border border-white/15 flex items-start gap-3 cursor-pointer">
                <input type="radio" name="forest-region-mode" id="region-mode-outside" value="outside_eu" class="mt-1 accent-white">
                <div class="text-xs">
                  <div class="font-bold text-white">Poza regionem UE</div>
                  <div class="text-neutral-400 mt-0.5">Pobiera środki z konta numeru według cennika poza UE ustalonego przez administratora.</div>
                </div>
              </label>
            </div>
            <div id="region-eu-country-wrap" class="space-y-1.5">
              <label for="region-eu-country" class="block text-xs font-semibold text-neutral-300">Wybierz kraj w UE</label>
              <select id="region-eu-country" class="w-full max-w-md px-4 py-3 rounded-xl bg-black border border-white/15 text-sm text-white">
                ${EU_COUNTRIES.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
              </select>
            </div>
            <div class="flex items-center gap-3">
              <button type="button" id="region-save-btn" class="px-6 py-3 rounded-full bg-white text-black text-xs font-semibold hover:bg-neutral-200">Zapisz ustawienia regionu</button>
              <span id="region-save-feedback" class="text-xs text-emerald-300 hidden"></span>
            </div>
          </div>
        `;
        dashView.appendChild(pane);
      }

      btn.addEventListener('click', () => {
        document.querySelectorAll('.portal-tab').forEach(t => { t.classList.remove('active'); t.classList.add('text-neutral-400'); });
        btn.classList.add('active');
        btn.classList.remove('text-neutral-400');
        document.querySelectorAll('.portal-pane').forEach(p => p.classList.add('hidden'));
        document.getElementById('tab-region')?.classList.remove('hidden');
        syncRegionUi();
      });
    }

    const messagesTab = document.getElementById('tab-messages');
    if (messagesTab && !document.getElementById('forest-trash-panel')) {
      const replyForm = document.getElementById('thread-reply-form');
      const replyInput = document.getElementById('thread-reply-input');
      if (replyInput) replyInput.removeAttribute('required');

      if (replyForm && !document.getElementById('thread-attach-input')) {
        const attachLabel = document.createElement('label');
        attachLabel.className = 'px-3 py-2.5 rounded-xl border border-white/15 bg-black hover:bg-white/10 text-xs text-neutral-200 cursor-pointer inline-flex items-center gap-1 shrink-0';
        attachLabel.title = 'Dodaj załącznik (możesz wysłać sam załącznik bez tekstu)';
        attachLabel.innerHTML = `<span class="material-symbols-rounded text-[18px]">attach_file</span><span id="thread-attach-name" class="hidden sm:inline max-w-[110px] truncate">Plik</span><input type="file" id="thread-attach-input" class="hidden">`;
        replyForm.insertBefore(attachLabel, replyForm.firstChild);
      }

      const headerDropdown = document.getElementById('thread-menu-dropdown');
      if (headerDropdown && !document.getElementById('thread-move-to-trash-btn')) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.id = 'thread-move-to-trash-btn';
        delBtn.className = 'w-full mt-2 pt-2 border-t border-white/10 text-left text-rose-300 hover:text-rose-200 font-semibold flex items-center gap-1.5';
        delBtn.innerHTML = `<span class="material-symbols-rounded text-[16px]">delete</span>Przenieś konwersację do kosza`;
        headerDropdown.appendChild(delBtn);

        delBtn.addEventListener('click', () => {
          const peerEl = document.getElementById('active-thread-peer');
          const peerDisplay = peerEl?.textContent || '';
          const peer = normDigits(peerDisplay);
          if (!peer) return;
          headerDropdown.classList.add('hidden');
          moveThreadToTrash(peer, peerDisplay);
        });
      }

      const trashSection = document.createElement('div');
      trashSection.id = 'forest-trash-panel';
      trashSection.className = 'forest-card rounded-3xl p-5 sm:p-6 space-y-3';
      trashSection.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 class="text-base font-bold text-white flex items-center gap-2"><span class="material-symbols-rounded text-[20px]">delete_sweep</span>Kosz konwersacji</h4>
            <p class="text-xs text-neutral-400">Usunięte rozmowy znikają z historii i trafiają do kosza. Możesz je przywrócić lub usunąć trwale — po <span id="trash-ttl-days">${TRASH_TTL_DAYS}</span> dniach zostaną usunięte automatycznie.</p>
          </div>
          <button type="button" id="trash-empty-all-btn" class="px-3.5 py-1.5 rounded-full border border-rose-400/40 text-rose-200 text-xs font-semibold hover:bg-rose-500/20">Opróżnij kosz</button>
        </div>
        <div id="forest-trash-list" class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs"></div>
      `;
      messagesTab.appendChild(trashSection);

      document.getElementById('trash-empty-all-btn')?.addEventListener('click', () => {
        const trash = getTrashThreads();
        for (const item of trash) {
          for (const m of (item.messages || [])) {
            if (m && m.id) deleteFirestoreMessageDoc(m.id);
          }
        }
        setTrashThreads([]);
        renderTrashPanel();
      });
    }
  }

  function syncRegionUi() {
    const sess = (() => { try { const c = document.cookie.split('; ').find(p => p.startsWith('forest_session_v1=')); return c ? JSON.parse(decodeURIComponent(c.split('=')[1])) : null; } catch (_) { return null; } })();
    const uid = sess?.userId || 'default';
    const prefs = getRegionPrefs()[uid] || { mode: 'eu', country: 'Polska' };
    const euRadio = document.getElementById('region-mode-eu');
    const outRadio = document.getElementById('region-mode-outside');
    const countrySel = document.getElementById('region-eu-country');
    if (euRadio) euRadio.checked = prefs.mode !== 'outside_eu';
    if (outRadio) outRadio.checked = prefs.mode === 'outside_eu';
    if (countrySel) countrySel.value = prefs.country || 'Polska';
    document.getElementById('region-eu-country-wrap')?.classList.toggle('hidden', prefs.mode === 'outside_eu');

    document.querySelectorAll('input[name="forest-region-mode"]').forEach(r => {
      r.onchange = () => {
        document.getElementById('region-eu-country-wrap')?.classList.toggle('hidden', r.value === 'outside_eu');
      };
    });

    const saveBtn = document.getElementById('region-save-btn');
    if (saveBtn) {
      saveBtn.onclick = () => {
        const mode = document.getElementById('region-mode-outside')?.checked ? 'outside_eu' : 'eu';
        const country = document.getElementById('region-eu-country')?.value || 'Polska';
        const all = getRegionPrefs();
        all[uid] = { mode, country };
        setRegionPrefs(all);
        const fb = document.getElementById('region-save-feedback');
        if (fb) {
          fb.textContent = mode === 'outside_eu' ? 'Zapisano: Poza regionem UE (rozliczenie z konta wg cennika).' : `Zapisano: Pakiet UE (${country}).`;
          fb.classList.remove('hidden');
        }
      };
    }
  }

  function renderTrashPanel() {
    purgeExpiredTrash();
    const listEl = document.getElementById('forest-trash-list');
    const ttlEl = document.getElementById('trash-ttl-days');
    const costs = getCosts();
    if (ttlEl) ttlEl.textContent = String(costs.trashAutoDeleteDays || TRASH_TTL_DAYS);
    if (!listEl) return;
    const trash = getTrashThreads();
    if (!trash.length) {
      listEl.innerHTML = '<div class="text-neutral-500 p-3 rounded-xl bg-black border border-white/10 col-span-full">Kosz jest pusty.</div>';
      return;
    }
    listEl.innerHTML = trash.map((item, idx) => {
      const daysLeft = Math.max(0, Math.ceil(((Number(item.deletedAtMs || Date.now()) + (Number(costs.trashAutoDeleteDays || TRASH_TTL_DAYS) * 86400000)) - Date.now()) / 86400000));
      return `
        <div class="p-3.5 rounded-2xl bg-black border border-white/15 space-y-2">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-white">${esc(item.peerDisplay || item.peerDigits)}</span>
            <span class="text-[10px] text-neutral-400">Auto-usunięcie za ${daysLeft} dni</span>
          </div>
          <div class="text-[11px] text-neutral-400">Wiadomości: ${(item.messages || []).length}</div>
          <div class="flex items-center gap-2">
            <button type="button" data-trash-restore="${idx}" class="px-3 py-1 rounded-lg bg-white text-black font-semibold">Przywróć</button>
            <button type="button" data-trash-delete="${idx}" class="px-3 py-1 rounded-lg border border-rose-400/40 text-rose-200 font-semibold">Usuń trwale</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-trash-restore]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.trashRestore);
        const trash = getTrashThreads();
        const item = trash[idx];
        if (!item) return;
        const msgs = readLs('forest_messages_v1', []);
        const restored = [...msgs, ...(item.messages || [])].sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
        writeLs('forest_messages_v1', restored);
        for (const m of (item.messages || [])) replicateMessageDoc(m);
        trash.splice(idx, 1);
        setTrashThreads(trash);
        if (typeof window.__forestReloadMessagesCache === 'function') window.__forestReloadMessagesCache(restored);
        renderTrashPanel();
        if (typeof window.renderMessagesTab === 'function') window.renderMessagesTab();
      });
    });

    listEl.querySelectorAll('[data-trash-delete]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.trashDelete);
        const trash = getTrashThreads();
        const item = trash[idx];
        if (item) {
          for (const m of (item.messages || [])) {
            if (m && m.id) deleteFirestoreMessageDoc(m.id);
          }
        }
        trash.splice(idx, 1);
        setTrashThreads(trash);
        renderTrashPanel();
      });
    });
  }

  function injectAdminExtensions() {
    const adminTabs = document.querySelector('#panel-administratora .flex.flex-wrap.gap-2.p-1\\.5');
    const adminContent = document.getElementById('admin-full-content');
    if (!adminTabs || !adminContent || document.getElementById('admin-tab-costs-btn')) return;

    const addTab = (id, label, paneId) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.id = id;
      b.className = 'admin-subtab px-4 py-2.5 rounded-xl text-xs font-semibold text-neutral-400 hover:text-white';
      b.dataset.adminPane = paneId;
      b.textContent = label;
      adminTabs.appendChild(b);
      b.addEventListener('click', () => {
        document.querySelectorAll('.admin-subtab').forEach(x => { x.classList.remove('active'); x.classList.add('text-neutral-400'); });
        b.classList.add('active'); b.classList.remove('text-neutral-400');
        document.querySelectorAll('.admin-pane').forEach(p => p.classList.add('hidden'));
        document.getElementById(paneId)?.classList.remove('hidden');
        if (paneId === 'admin-costs') renderCostsPane();
        if (paneId === 'admin-broadcast') renderBroadcastPane();
        if (paneId === 'admin-advisors') renderAdvisorsPane();
      });
    };

    addTab('admin-tab-costs-btn', 'Koszty', 'admin-costs');
    addTab('admin-tab-broadcast-btn', 'Komunikaty sieci (SMS/MMS)', 'admin-broadcast');
    addTab('admin-tab-advisors-btn', 'Doradcy (Admin)', 'admin-advisors');

    const costsPane = document.createElement('div');
    costsPane.id = 'admin-costs';
    costsPane.className = 'admin-pane hidden space-y-6';
    costsPane.innerHTML = `
      <form id="admin-costs-form" class="forest-card rounded-3xl p-6 space-y-4">
        <div>
          <h2 class="text-xl font-bold text-white">Koszty i cennik pobierania środków z konta</h2>
          <p class="text-xs text-neutral-400 mt-1">Ustal stawki pobierane z konta numeru po wykorzystaniu pakietów, dla załączników oraz dla roamingu w UE i poza UE.</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
          <div><label class="block text-neutral-300 mb-1">SMS (zł / szt.)</label><input type="number" step="0.01" id="cost-sms" class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white"></div>
          <div><label class="block text-neutral-300 mb-1">MMS (zł / szt.)</label><input type="number" step="0.01" id="cost-mms" class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white"></div>
          <div><label class="block text-neutral-300 mb-1">Minuta połączenia (zł / min)</label><input type="number" step="0.01" id="cost-minute" class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white"></div>
          <div><label class="block text-neutral-300 mb-1">Internet / załącznik UE (zł / MB)</label><input type="number" step="0.01" id="cost-eu-mb" class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white"></div>
          <div><label class="block text-neutral-300 mb-1">Internet / załącznik poza UE (zł / MB)</label><input type="number" step="0.01" id="cost-noneu-mb" class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white"></div>
          <div><label class="block text-neutral-300 mb-1">Auto-usuwanie z kosza (dni)</label><input type="number" min="1" max="365" id="cost-trash-days" class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white"></div>
        </div>
        <button type="submit" class="px-7 py-3 rounded-full bg-white text-black text-xs font-semibold hover:bg-neutral-200">Zapisz cennik kosztów</button>
        <div id="admin-costs-feedback" class="hidden text-xs text-emerald-300"></div>
      </form>
    `;
    adminContent.appendChild(costsPane);

    const broadcastPane = document.createElement('div');
    broadcastPane.id = 'admin-broadcast';
    broadcastPane.className = 'admin-pane hidden space-y-6';
    broadcastPane.innerHTML = `
      <form id="admin-broadcast-form" class="forest-card rounded-3xl p-6 space-y-4">
        <div>
          <h2 class="text-xl font-bold text-white">Wyślij wiadomość SMS/MMS do klientów sieci</h2>
          <p class="text-xs text-neutral-400 mt-1">Wiadomość zostanie wysłana jako nadawca <strong class="text-white">FOREST Mobile</strong> do wszystkich klientów, wybranego numeru lub zaznaczonych abonentów.</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <select id="broadcast-target" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
            <option value="ALL">Wszyscy klienci sieci</option>
            <option value="SELECTED">Tylko wybrani abonenci (z listy poniżej)</option>
          </select>
          <select id="broadcast-type" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
            <option value="SMS">SMS sieciowy</option>
            <option value="MMS">MMS sieciowy</option>
          </select>
        </div>
        <div id="broadcast-subscribers-box" class="hidden p-4 rounded-2xl bg-black border border-white/15 space-y-2.5 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-semibold text-neutral-200">Wybierz abonentów sieci:</span>
            <div class="flex items-center gap-3">
              <button type="button" id="broadcast-select-all" class="text-neutral-300 hover:text-white underline">Zaznacz wszystkich</button>
              <button type="button" id="broadcast-clear-all" class="text-neutral-400 hover:text-white underline">Odznacz</button>
            </div>
          </div>
          <div id="broadcast-subscribers-list" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-52 overflow-y-auto pr-1"></div>
        </div>
        <textarea id="broadcast-text" rows="3" required placeholder="Treść komunikatu od FOREST Mobile..." class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-sm text-white"></textarea>
        <button type="submit" class="px-7 py-3 rounded-full bg-white text-black text-xs font-semibold hover:bg-neutral-200">Wyślij do klientów</button>
        <div id="admin-broadcast-feedback" class="hidden text-xs text-emerald-300"></div>
      </form>
    `;
    adminContent.appendChild(broadcastPane);

    const advisorsPane = document.createElement('div');
    advisorsPane.id = 'admin-advisors';
    advisorsPane.className = 'admin-pane hidden space-y-6';
    advisorsPane.innerHTML = `
      <form id="admin-advisor-form" class="forest-card rounded-3xl p-6 space-y-4">
        <div>
          <h2 class="text-xl font-bold text-white">Konta doradców z uprawnieniami administratora</h2>
          <p class="text-xs text-neutral-400 mt-1">Dodawaj kolejnych doradców, którzy będą mogli logować się do Panelu Administratora.</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <input type="text" id="adv-name" required placeholder="Imię i nazwisko doradcy" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <input type="text" id="adv-login" required placeholder="Login doradcy" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <input type="tel" id="adv-phone" placeholder="Telefon (opcjonalnie)" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <input type="password" id="adv-password" required placeholder="Silne hasło" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
        </div>
        <button type="submit" class="px-7 py-3 rounded-full bg-white text-black text-xs font-semibold hover:bg-neutral-200">Dodaj konto doradcy (Admin)</button>
        <div id="admin-advisor-feedback" class="hidden text-xs text-emerald-300"></div>
      </form>
      <div id="admin-advisors-list" class="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs"></div>
    `;
    adminContent.appendChild(advisorsPane);

    document.getElementById('broadcast-target')?.addEventListener('change', (e) => {
      document.getElementById('broadcast-subscribers-box')?.classList.toggle('hidden', e.target.value !== 'SELECTED');
    });
    document.getElementById('broadcast-select-all')?.addEventListener('click', () => {
      document.querySelectorAll('#broadcast-subscribers-list input[type="checkbox"]').forEach(cb => { cb.checked = true; });
    });
    document.getElementById('broadcast-clear-all')?.addEventListener('click', () => {
      document.querySelectorAll('#broadcast-subscribers-list input[type="checkbox"]').forEach(cb => { cb.checked = false; });
    });

    document.getElementById('admin-costs-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      setCosts({
        smsPrice: toMoney(document.getElementById('cost-sms')?.value),
        mmsPrice: toMoney(document.getElementById('cost-mms')?.value),
        minutePrice: toMoney(document.getElementById('cost-minute')?.value),
        euDataMbPrice: toMoney(document.getElementById('cost-eu-mb')?.value),
        nonEuDataMbPrice: toMoney(document.getElementById('cost-noneu-mb')?.value),
        trashAutoDeleteDays: Math.max(1, Number(document.getElementById('cost-trash-days')?.value || TRASH_TTL_DAYS))
      });
      const fb = document.getElementById('admin-costs-feedback');
      if (fb) { fb.textContent = 'Zapisano cennik kosztów i zreplikowano do Firestore.'; fb.classList.remove('hidden'); }
    });

    document.getElementById('admin-broadcast-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const target = document.getElementById('broadcast-target')?.value || 'ALL';
      const bType = document.getElementById('broadcast-type')?.value || 'SMS';
      const text = (document.getElementById('broadcast-text')?.value || '').trim();
      if (!text) return;

      const selectedSet = new Set(
        Array.from(document.querySelectorAll('#broadcast-subscribers-list input[type="checkbox"]:checked')).map(cb => normDigits(cb.value))
      );
      if (target === 'SELECTED' && !selectedSet.size) {
        const fb = document.getElementById('admin-broadcast-feedback');
        if (fb) { fb.textContent = 'Zaznacz przynajmniej jednego abonenta na liście.'; fb.classList.remove('hidden'); }
        return;
      }

      const users = readLs('forest_users_v1', []);
      const clients = users.filter(u => u && u.role !== 'ADMIN');
      const msgs = readLs('forest_messages_v1', []);
      let count = 0;

      for (const c of clients) {
        const lines = Array.isArray(c.simLines) && c.simLines.length ? c.simLines : (c.phone ? [{ phone: c.phone }] : []);
        for (const l of lines) {
          const d = normDigits(l.phone);
          if (!d) continue;
          if (target === 'SELECTED' && !selectedSet.has(d)) continue;
          if (target !== 'ALL' && target !== 'SELECTED' && target !== d) continue;

          const record = {
            id: `net_${Date.now()}_${count}_${Math.random().toString(36).slice(2, 6)}`,
            fromPhone: 'FOREST Mobile',
            senderName: 'FOREST Mobile',
            toPhone: l.phone,
            text: `[${bType} sieciowy] ${text}`,
            isRcs: false,
            isNetworkBroadcast: true,
            createdAtMs: Date.now() + count
          };
          msgs.push(record);
          replicateMessageDoc(record);
          count++;
        }
      }
      writeLs('forest_messages_v1', msgs);
      if (typeof window.__forestReloadMessagesCache === 'function') window.__forestReloadMessagesCache(msgs);
      const fb = document.getElementById('admin-broadcast-feedback');
      if (fb) { fb.textContent = `Wysłano komunikat ${bType} jako FOREST Mobile do ${count} numerów.`; fb.classList.remove('hidden'); }
      (e.target).reset();
      document.getElementById('broadcast-subscribers-box')?.classList.add('hidden');
    });

    document.getElementById('admin-advisor-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = (document.getElementById('adv-name')?.value || '').trim();
      const login = (document.getElementById('adv-login')?.value || '').trim().toLowerCase();
      const phone = (document.getElementById('adv-phone')?.value || '').trim();
      const password = (document.getElementById('adv-password')?.value || '').trim();
      if (!name || !login || !password) return;

      const advisors = getAdvisors();
      advisors.push({ id: `adv_${Date.now()}`, name, login, phone, password, role: 'ADMIN' });
      setAdvisors(advisors);
      syncAdvisorsToUsers();
      renderAdvisorsPane();
      (e.target).reset();
      const fb = document.getElementById('admin-advisor-feedback');
      if (fb) { fb.textContent = `Dodano konto doradcy ${name} (${login}) z uprawnieniami administratora.`; fb.classList.remove('hidden'); }
    });
  }

  function renderCostsPane() {
    const c = getCosts();
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
    setVal('cost-sms', c.smsPrice);
    setVal('cost-mms', c.mmsPrice);
    setVal('cost-minute', c.minutePrice);
    setVal('cost-eu-mb', c.euDataMbPrice);
    setVal('cost-noneu-mb', c.nonEuDataMbPrice);
    setVal('cost-trash-days', c.trashAutoDeleteDays);
  }

  function renderBroadcastPane() {
    const sel = document.getElementById('broadcast-target');
    const subList = document.getElementById('broadcast-subscribers-list');
    if (!sel) return;
    const users = readLs('forest_users_v1', []).filter(u => u && u.role !== 'ADMIN');
    const opts = [
      '<option value="ALL">Wszyscy klienci sieci</option>',
      '<option value="SELECTED">Tylko wybrani abonenci (z listy poniżej)</option>'
    ];
    const items = [];
    for (const u of users) {
      const lines = Array.isArray(u.simLines) && u.simLines.length ? u.simLines : (u.phone ? [{ phone: u.phone }] : []);
      for (const l of lines) {
        const d = normDigits(l.phone);
        if (!d) continue;
        opts.push(`<option value="${esc(d)}">${esc(l.phone)} — ${esc(u.name || 'Klient')}</option>`);
        items.push(`
          <label class="flex items-center gap-2 p-2.5 rounded-xl bg-[#0e0e0e] border border-white/10 cursor-pointer">
            <input type="checkbox" value="${esc(d)}" class="accent-white">
            <span class="truncate"><strong class="text-white">${esc(l.phone)}</strong> · ${esc(u.name || 'Klient')}</span>
          </label>
        `);
      }
    }
    const prevVal = sel.value;
    sel.innerHTML = opts.join('');
    if (prevVal) sel.value = prevVal;
    if (subList) subList.innerHTML = items.length ? items.join('') : '<div class="text-neutral-500">Brak abonentów w sieci.</div>';
  }

  function renderAdvisorsPane() {
    const list = document.getElementById('admin-advisors-list');
    if (!list) return;
    const advisors = getAdvisors();
    if (!advisors.length) {
      list.innerHTML = '<div class="p-4 rounded-2xl bg-black border border-white/10 text-neutral-400 col-span-full">Brak dodatkowych kont doradców.</div>';
      return;
    }
    list.innerHTML = advisors.map((a, idx) => `
      <div class="p-4 rounded-2xl bg-black border border-white/15 space-y-1.5">
        <div class="flex justify-between gap-2"><span class="font-bold text-white text-sm">${esc(a.name)}</span><span class="px-2.5 py-0.5 rounded-full bg-white text-black font-bold">ADMIN</span></div>
        <div class="text-neutral-300">Login: <code class="text-white">${esc(a.login)}</code> · Tel: ${esc(a.phone || '—')}</div>
        <button type="button" data-adv-del="${idx}" class="mt-2 px-3 py-1.5 rounded-lg border border-white/20 text-neutral-300 hover:bg-white/10">Usuń konto doradcy</button>
      </div>
    `).join('');
    list.querySelectorAll('[data-adv-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.advDel);
        const advisors = getAdvisors();
        const removed = advisors[idx];
        advisors.splice(idx, 1);
        setAdvisors(advisors);
        if (removed) {
          const users = readLs('forest_users_v1', []).filter(u => String(u.id) !== String(removed.id));
          writeLs('forest_users_v1', users);
        }
        renderAdvisorsPane();
      });
    });
  }

  function hookAttachments() {
    const fileInput = document.getElementById('thread-attach-input');
    const nameSpan = document.getElementById('thread-attach-name');
    const replyForm = document.getElementById('thread-reply-form');
    const replyInput = document.getElementById('thread-reply-input');
    if (!fileInput || !replyForm || !replyInput) return;

    fileInput.addEventListener('change', () => {
      const f = fileInput.files && fileInput.files[0];
      if (nameSpan) {
        nameSpan.textContent = f ? `${f.name} (${Math.max(0.1, f.size / (1024 * 1024)).toFixed(1)} MB)` : 'Plik';
        nameSpan.classList.toggle('hidden', !f);
      }
    });

    replyForm.addEventListener('submit', (e) => {
      const f = fileInput.files && fileInput.files[0];
      const textVal = (replyInput.value || '').trim();
      if (!f) return;

      e.preventDefault();
      e.stopImmediatePropagation();

      const sizeMb = Math.max(0.1, Math.round((f.size / (1024 * 1024)) * 10) / 10);
      const peerDisplay = document.getElementById('active-thread-peer')?.textContent || 'Odbiorca';
      const peer = normDigits(peerDisplay);
      const users = readLs('forest_users_v1', []);
      const firstLine = users.find(u => u && u.role !== 'ADMIN')?.simLines?.[0];
      const senderDigits = normDigits(firstLine?.phone || '');
      const charge = chargeFromLineOrPackage(senderDigits, { kind: 'attachment', sizeMb, isMms: true });

      const attachNote = `[Załącznik: ${f.name}, ${sizeMb} MB · rozliczenie: ${charge.source}${charge.charged > 0 ? `, pobrano ${fmtZl(charge.charged)}` : ''}]`;
      const finalText = textVal ? `${textVal}\n${attachNote}` : attachNote;

      const record = {
        id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        fromPhone: firstLine?.phone || 'Klient',
        toPhone: peer || peerDisplay,
        text: finalText,
        isRcs: false,
        hasAttachment: true,
        attachmentName: f.name,
        attachmentSizeMb: sizeMb,
        createdAtMs: Date.now()
      };

      const msgs = readLs('forest_messages_v1', []);
      msgs.push(record);
      writeLs('forest_messages_v1', msgs);
      replicateMessageDoc(record);

      if (typeof window.__forestReloadMessagesCache === 'function') window.__forestReloadMessagesCache(msgs);
      replyInput.value = '';
      fileInput.value = '';
      if (nameSpan) { nameSpan.textContent = 'Plik'; nameSpan.classList.add('hidden'); }
      if (typeof window.renderMessagesTab === 'function') window.renderMessagesTab();
    }, true);
  }

  window.ForestMobileExtensions = {
    getCosts, setCosts, getRegionPrefs, setRegionPrefs,
    getTrashThreads, purgeExpiredTrash, chargeFromLineOrPackage,
    getAdvisors, syncAdvisorsToUsers, moveThreadToTrash,
    replicateConfigDoc, replicateMessageDoc
  };

  document.addEventListener('DOMContentLoaded', () => {
    purgeExpiredTrash();
    syncAdvisorsToUsers();
    injectClientExtensions();
    injectAdminExtensions();
    hookAttachments();
    renderTrashPanel();
  });
})();


(function(){
  const CARRIERS_KEY = 'forest_carriers_v1';
  const SPECIAL_KEY = 'forest_special_codes_v1';
  const DEFAULT_CARRIERS = [
    { id: 'inpost', name: 'InPost Paczkomaty 24/7', price: 0, eta: '1-2 dni robocze', active: true },
    { id: 'dpd', name: 'DPD Kurier', price: 12.99, eta: '1-2 dni robocze', active: true },
    { id: 'dhl', name: 'DHL Express', price: 16.99, eta: '1 dzień roboczy', active: true }
  ];
  const DEFAULT_SPECIAL = [
    { number: '8010', keyword: 'FOREST10', rewardType: 'GB', rewardValue: 10, minTopup: 0, label: '10 GB darmowego internetu' },
    { number: '8020', keyword: 'SMS500', rewardType: 'SMS', rewardValue: 500, minTopup: 20, label: '500 SMS po doładowaniu min. 20 zł' },
    { number: '8030', keyword: 'MMS100', rewardType: 'MMS', rewardValue: 100, minTopup: 30, label: '100 MMS po doładowaniu min. 30 zł' },
    { number: '8040', keyword: 'MIN300', rewardType: 'MIN', rewardValue: 300, minTopup: 25, label: '300 bonusowych minut po doładowaniu min. 25 zł' }
  ];

  function loadJson(key, fallback){
    try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return Array.isArray(v) && v.length ? v : fallback; }
    catch (_) { return fallback; }
  }
  function saveJson(key, val){
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
  }

  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    renderInstallButton();
  });

  function renderInstallButton(){
    if (document.getElementById('forest-pwa-install-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'forest-pwa-install-btn';
    btn.className = 'fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-full bg-emerald-400 text-black text-xs font-bold shadow-xl hover:bg-emerald-300 flex items-center gap-1.5';
    btn.innerHTML = '<span class="material-symbols-rounded text-[18px]">install_mobile</span>Zainstaluj aplikację';
    btn.addEventListener('click', async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice.catch(() => {});
        deferredInstallPrompt = null;
        btn.remove();
      } else {
        alert('W przeglądarce Google Chrome otwórz menu (⋮) i wybierz „Zainstaluj aplikację” / „Zainstaluj FOREST Mobile”.');
      }
    });
    document.body.appendChild(btn);
  }

  function injectCarriersAdminTab(){
    const adminTabs = document.querySelector('#panel-administratora .flex.flex-wrap.gap-2.p-1\.5');
    const adminContent = document.getElementById('admin-full-content');
    if (!adminTabs || !adminContent || document.getElementById('admin-tab-carriers-btn')) return;

    const tabBtn = document.createElement('button');
    tabBtn.type = 'button';
    tabBtn.id = 'admin-tab-carriers-btn';
    tabBtn.className = 'admin-subtab px-4 py-2.5 rounded-xl text-xs font-semibold text-neutral-400 hover:text-white';
    tabBtn.textContent = 'Przewoźnicy';
    adminTabs.appendChild(tabBtn);

    const pane = document.createElement('div');
    pane.id = 'admin-carriers';
    pane.className = 'admin-pane hidden space-y-6';
    pane.innerHTML = `
      <form id="admin-carrier-form" class="forest-card rounded-3xl p-6 space-y-4">
        <h2 class="text-xl font-bold text-white">Przewoźnicy — dostawa fizycznych kart SIM</h2>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <input type="text" id="carrier-name" required placeholder="Nazwa przewoźnika (np. Orlen Paczka)" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <input type="number" step="0.01" min="0" id="carrier-price" value="0" placeholder="Koszt (zł)" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <input type="text" id="carrier-eta" value="1-2 dni robocze" placeholder="Czas dostawy" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
        </div>
        <button type="submit" class="px-6 py-2.5 rounded-full bg-white text-black text-xs font-semibold">Dodaj przewoźnika</button>
      </form>
      <div id="admin-carriers-list" class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs"></div>
    `;
    adminContent.appendChild(pane);

    const renderCarriers = () => {
      const list = loadJson(CARRIERS_KEY, DEFAULT_CARRIERS);
      const el = document.getElementById('admin-carriers-list');
      if (!el) return;
      el.innerHTML = list.map((c, i) => `
        <div class="p-4 rounded-2xl bg-black border border-white/15 flex items-center justify-between gap-3">
          <div>
            <div class="font-bold text-white">${c.name}</div>
            <div class="text-neutral-400">${Number(c.price || 0).toFixed(2)} zł • ${c.eta || '1-2 dni'}</div>
          </div>
          <button type="button" data-del-carrier="${i}" class="px-3 py-1 rounded-lg border border-rose-400/40 text-rose-200">Usuń</button>
        </div>
      `).join('');
      el.querySelectorAll('[data-del-carrier]').forEach(b => {
        b.onclick = () => {
          const cur = loadJson(CARRIERS_KEY, DEFAULT_CARRIERS);
          cur.splice(Number(b.dataset.delCarrier), 1);
          saveJson(CARRIERS_KEY, cur);
          renderCarriers();
          injectCourierSelectInCart();
        };
      });
    };

    tabBtn.addEventListener('click', () => {
      document.querySelectorAll('.admin-subtab').forEach(x => { x.classList.remove('active'); x.classList.add('text-neutral-400'); });
      tabBtn.classList.add('active'); tabBtn.classList.remove('text-neutral-400');
      document.querySelectorAll('.admin-pane').forEach(p => p.classList.add('hidden'));
      pane.classList.remove('hidden');
      renderCarriers();
    });

    document.getElementById('admin-carrier-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = (document.getElementById('carrier-name')?.value || '').trim();
      const price = Number(document.getElementById('carrier-price')?.value || 0);
      const eta = (document.getElementById('carrier-eta')?.value || '1-2 dni robocze').trim();
      if (!name) return;
      const cur = loadJson(CARRIERS_KEY, DEFAULT_CARRIERS);
      cur.push({ id: 'c_' + Date.now(), name, price, eta, active: true });
      saveJson(CARRIERS_KEY, cur);
      e.target.reset();
      renderCarriers();
      injectCourierSelectInCart();
    });
  }

  function injectCourierSelectInCart(){
    const cartModal = document.querySelector('#cart-modal, [id*="koszyk"], [id*="cart"]');
    if (!cartModal || document.getElementById('forest-courier-select')) return;
    const carriers = loadJson(CARRIERS_KEY, DEFAULT_CARRIERS);
    const wrap = document.createElement('div');
    wrap.id = 'forest-courier-wrap';
    wrap.className = 'my-3 p-3 rounded-2xl bg-black/70 border border-white/15 text-xs space-y-1.5';
    wrap.innerHTML = `
      <label for="forest-courier-select" class="block font-semibold text-white">Kurier dla fizycznej karty SIM</label>
      <select id="forest-courier-select" class="w-full px-3 py-2 rounded-xl bg-black border border-white/15 text-white">
        ${carriers.map(c => `<option value="${c.id}" data-price="${c.price}">${c.name} (${Number(c.price||0).toFixed(2)} zł, ${c.eta})</option>`).join('')}
      </select>
    `;
    cartModal.appendChild(wrap);
  }

  function injectSpecialNumbersBox(){
    const target = document.getElementById('tab-messages') || document.getElementById('panel-klienta');
    if (!target || document.getElementById('forest-special-codes-box')) return;
    const codes = loadJson(SPECIAL_KEY, DEFAULT_SPECIAL);
    const box = document.createElement('div');
    box.id = 'forest-special-codes-box';
    box.className = 'forest-card rounded-3xl p-5 sm:p-6 space-y-3 mt-4';
    box.innerHTML = `
      <h4 class="text-base font-bold text-white flex items-center gap-2"><span class="material-symbols-rounded text-[20px]">confirmation_number</span>Numery specjalne i kody bonusowe</h4>
      <p class="text-xs text-neutral-400">Wyślij SMS pod numer specjalny o podanej treści. Część bonusów wymaga wcześniejszego lub jednoczesnego doładowania konta.</p>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
        ${codes.map(c => `
          <div class="p-3 rounded-2xl bg-black border border-white/15 flex items-center justify-between gap-2">
            <div>
              <div class="font-bold text-emerald-300">${c.number} • treść: ${c.keyword}</div>
              <div class="text-neutral-300">${c.label}</div>
            </div>
            <button type="button" data-special-send="${c.number}|${c.keyword}" class="px-3 py-1.5 rounded-full bg-white text-black font-semibold shrink-0">Wyślij</button>
          </div>
        `).join('')}
      </div>
      <div id="forest-special-feedback" class="hidden text-xs text-emerald-300"></div>
    `;
    target.appendChild(box);
    box.querySelectorAll('[data-special-send]').forEach(btn => {
      btn.addEventListener('click', () => {
        const [num, kw] = btn.dataset.specialSend.split('|');
        const rule = codes.find(x => x.number === num && x.keyword === kw);
        const fb = document.getElementById('forest-special-feedback');
        if (!fb || !rule) return;
        const topup = Number(localStorage.getItem('forest_last_topup_v1') || 0);
        if (rule.minTopup > 0 && topup < rule.minTopup) {
          fb.className = 'text-xs text-amber-300';
          fb.textContent = `SMS ${kw} na ${num}: wymagane doładowanie min. ${rule.minTopup} zł (ostatnie doładowanie: ${topup} zł).`;
          return;
        }
        fb.className = 'text-xs text-emerald-300';
        fb.textContent = `Aktywowano bonus z numeru ${num} (${kw}): ${rule.label}!`;
      });
    });
  }

  function injectSummaryIcons(){
    const summary = document.querySelector('#panel-klienta [id*="podsum"], #panel-klienta .summary, #panel-klienta .space-y-2');
    if (!summary) return;
    const iconMap = [
      ['internet', 'language'], ['gb', 'language'], ['sms', 'sms'], ['mms', 'perm_media'],
      ['minut', 'call'], ['rozm', 'call'], ['roaming', 'public'], ['abonament', 'receipt_long'], ['kart', 'sim_card']
    ];
    summary.querySelectorAll('li, .flex.items-center.justify-between, p').forEach(row => {
      if (row.dataset.forestIconDone) return;
      const txt = (row.textContent || '').toLowerCase();
      const match = iconMap.find(([k]) => txt.includes(k));
      if (match) {
        const ic = document.createElement('span');
        ic.className = 'material-symbols-rounded text-[16px] text-emerald-300 mr-1.5 align-middle';
        ic.textContent = match[1];
        row.prepend(ic);
        row.dataset.forestIconDone = '1';
      }
    });
  }

  const origRenderMessages = window.renderMessagesTab;
  window.renderMessagesTab = function(){
    if (typeof origRenderMessages === 'function') origRenderMessages();
    const trash = loadJson('forest_message_trash_v1', []);
    const trashedPeers = new Set(trash.map(t => String(t.peerDigits || '').replace(/\D+/g, '')));
    if (!trashedPeers.size) return;
    document.querySelectorAll('#messages-threads-list [data-peer], .message-thread-item').forEach(el => {
      const p = String(el.dataset.peer || el.textContent || '').replace(/\D+/g, '');
      if (Array.from(trashedPeers).some(tp => tp && p.includes(tp))) {
        el.remove();
      }
    });
  };

  const boot = () => {
    renderInstallButton();
    injectCarriersAdminTab();
    injectCourierSelectInCart();
    injectSpecialNumbersBox();
    injectSummaryIcons();
    if (typeof window.renderMessagesTab === 'function') window.renderMessagesTab();
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  setInterval(injectSummaryIcons, 2500);
})();
