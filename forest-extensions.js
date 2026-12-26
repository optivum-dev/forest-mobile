(function () {
  const COSTS_KEY = 'forest_costs_v1';
  const REGION_KEY = 'forest_region_prefs_v1';
  const TRASH_KEY = 'forest_trash_threads_v1';
  const TRASH_MIRROR_KEY = 'forest_message_trash_v1';
  const ADVISORS_KEY = 'forest_advisors_v1';
  const CALLS_KEY = 'forest_call_logs_v1';
  const SPECIAL_RULES_KEY = 'forest_special_sms_rules_v1';
  const PROMOS_KEY = 'forest_ussd_promotions_v1';
  const TIMED_PROMOS_KEY = 'forest_timed_promotions_v1';
  const NETWORK_CHANNEL_ID = 'FOREST_MOBILE_NET';
  const NETWORK_CHANNEL_LABEL = 'FOREST Mobile (Komunikaty sieci)';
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
    smsPrice: 0,
    mmsPrice: 0,
    minutePrice: 0,
    euDataMbPrice: 0,
    nonEuDataMbPrice: 0,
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
  function isNetworkPeer(peer) {
    const s = String(peer || '').trim().toLowerCase();
    return s === 'forest mobile' || s === 'forest_mobile_net' || s === 'komunikaty sieci' || normDigits(s) === '';
  }
  function toMoney(v) {
    const n = Number(String(v ?? 0).replace(',', '.'));
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }
  function fmtZl(n) { return `${toMoney(n).toFixed(2).replace('.', ',')} zł`; }
  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  function getSessionUser() {
    try {
      const rawLs = localStorage.getItem('forest_session_v1');
      let sess = rawLs ? JSON.parse(rawLs) : null;
      if (!sess) {
        const c = document.cookie.split('; ').find(p => p.startsWith('forest_session_v1='));
        if (c) sess = JSON.parse(decodeURIComponent(c.split('=')[1]));
      }
      if (!sess?.userId && !sess?.id) return null;
      const uid = sess.userId || sess.id;
      const users = readLs('forest_users_v1', []);
      return users.find(u => String(u.id) === String(uid)) || null;
    } catch (_) {
      return null;
    }
  }

  function getUserLines(user) {
    if (!user) return [];
    if (Array.isArray(user.simLines) && user.simLines.length) return user.simLines;
    if (Array.isArray(user.assignedNumbers) && user.assignedNumbers.length) {
      return user.assignedNumbers.map(p => ({ phone: p, tariffName: user.packageName || '', balance: 0, topupBonuses: { gb: 0, minutes: 0, sms: 0 }, usage: { smsSent: 0, rcsDataMb: 0, minutesUsed: 0 } }));
    }
    return user.phone ? [{ phone: user.phone, tariffName: user.packageName || '', balance: 0, topupBonuses: { gb: 0, minutes: 0, sms: 0 }, usage: { smsSent: 0, rcsDataMb: 0, minutesUsed: 0 } }] : [];
  }

  function isPrepaidLine(line) {
    const t = String(line?.tariffName || '').toLowerCase();
    const m = String(line?.mode || '').toLowerCase();
    return m === 'prepaid' || t.includes('na kart') || t.includes('start') || t.includes('max');
  }

  function getLineTypeLabel(line) {
    return isPrepaidLine(line) ? 'Na kartę' : 'Na abonament';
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

  async function replicateUserDoc(user) {
    try {
      if (!user || !user.id) return;
      const fields = {
        id: { stringValue: String(user.id) },
        email: { stringValue: String(user.email || '') },
        role: { stringValue: String(user.role || 'CLIENT') },
        simLinesJson: { stringValue: JSON.stringify(Array.isArray(user.simLines) ? user.simLines : []) },
        ussdPromotionsJson: { stringValue: JSON.stringify(Array.isArray(user.ussdPromotions) ? user.ussdPromotions : []) },
        updatedAt: { integerValue: String(Date.now()) }
      };
      const url = `${FB_FIRESTORE_BASE}/forest_users/${encodeURIComponent(String(user.id))}`;
      await fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields })
      });
    } catch (_) {}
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

  async function deleteFirestoreUserDoc(userId) {
    if (!userId) return;
    try {
      await fetch(`${FB_FIRESTORE_BASE}/forest_users/${encodeURIComponent(String(userId))}`, {
        method: 'DELETE'
      });
    } catch (_) {}
  }

  function fromFsValue(v) {
    if (!v || typeof v !== 'object') return null;
    if ('nullValue' in v) return null;
    if ('booleanValue' in v) return Boolean(v.booleanValue);
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('stringValue' in v) return String(v.stringValue);
    if ('arrayValue' in v) {
      const vals = v.arrayValue?.values || [];
      return vals.map(fromFsValue);
    }
    if ('mapValue' in v) {
      const out = {};
      const fields = v.mapValue?.fields || {};
      for (const [k, fv] of Object.entries(fields)) {
        out[k] = fromFsValue(fv);
      }
      return out;
    }
    return null;
  }

  function decodeFsDoc(doc) {
    const out = {};
    const fields = doc?.fields || {};
    for (const [k, fv] of Object.entries(fields)) {
      out[k] = fromFsValue(fv);
    }
    return out;
  }

  async function fetchFsDoc(path) {
    try {
      const res = await fetch(`${FB_FIRESTORE_BASE}/${path}`);
      if (!res.ok) return null;
      const json = await res.json();
      return decodeFsDoc(json);
    } catch (_) {
      return null;
    }
  }

  async function fetchFsCollection(collectionName) {
    try {
      const res = await fetch(`${FB_FIRESTORE_BASE}/${collectionName}?pageSize=200`);
      if (!res.ok) return null;
      const json = await res.json();
      const docs = Array.isArray(json?.documents) ? json.documents : [];
      return docs.map(d => {
        const idFromName = String(d.name || '').split('/').pop();
        const decoded = decodeFsDoc(d);
        return { id: decoded.id || idFromName, ...decoded };
      });
    } catch (_) {
      return null;
    }
  }

  let __forestHydrating = false;
  async function hydrateFromFirestore() {
    if (__forestHydrating) return;
    __forestHydrating = true;
    try {
      const [costsDoc, regionDoc, trashDoc, advisorsDoc, rulesDoc, carriersDoc, promosDoc, timedPromosDoc, msgsList] = await Promise.all([
        fetchFsDoc('forest_config/costs'),
        fetchFsDoc('forest_config/region_prefs'),
        fetchFsDoc('forest_config/trash'),
        fetchFsDoc('forest_config/advisors'),
        fetchFsDoc('forest_config/special_sms_rules'),
        fetchFsDoc('forest_config/carriers'),
        fetchFsDoc('forest_config/ussd_promotions'),
        fetchFsDoc('forest_config/timed_promotions'),
        fetchFsCollection('forest_messages')
      ]);

      if (costsDoc) {
        const { updatedAtMs, ...cleanCosts } = costsDoc;
        writeLs(COSTS_KEY, { ...defaultCosts, ...cleanCosts });
      }
      if (regionDoc && regionDoc.prefs && typeof regionDoc.prefs === 'object') {
        writeLs(REGION_KEY, regionDoc.prefs);
      }
      if (trashDoc && Array.isArray(trashDoc.items)) {
        writeLs(TRASH_KEY, trashDoc.items);
        writeLs(TRASH_MIRROR_KEY, trashDoc.items);
      }
      if (advisorsDoc && Array.isArray(advisorsDoc.items)) {
        writeLs(ADVISORS_KEY, advisorsDoc.items);
        syncAdvisorsToUsers();
      }
      if (rulesDoc && Array.isArray(rulesDoc.items)) {
        writeLs(SPECIAL_RULES_KEY, rulesDoc.items);
      }
      if (carriersDoc && Array.isArray(carriersDoc.items)) {
        writeLs('forest_carriers_v1', carriersDoc.items);
      }
      if (promosDoc && promosDoc.byUser && typeof promosDoc.byUser === 'object') {
        writeLs(PROMOS_KEY, promosDoc.byUser);
        syncPromotionsToUsers(promosDoc.byUser);
      }
      if (timedPromosDoc && Array.isArray(timedPromosDoc.items)) {
        writeLs(TIMED_PROMOS_KEY, timedPromosDoc.items);
      }
      if (Array.isArray(msgsList)) {
        const sorted = msgsList.sort((a, b) => Number(a.createdAtMs || 0) - Number(b.createdAtMs || 0));
        writeLs('forest_messages_v1', sorted);
        if (typeof window.__forestReloadMessagesCache === 'function') {
          window.__forestReloadMessagesCache(sorted);
        }
      }

      purgeExpiredTimedPromotions();
      cleanupDuplicateSummariesInDom();
      renderAccountSummaryWidget();
      syncAccordionLineUsageInDom();
      renderPromotionsTabPanel();
      renderVoiceCallsPanel();
      renderSpecialSmsRulesPane();
      renderSpecialSmsClientBox();
      renderCostsPane();
      renderBroadcastPane();
      renderTimedPromosPane();
      renderAdvisorsPane();
      renderTrashPanel();
      injectNetworkBroadcastThreadInDom();
      removeTrashedThreadNodesFromDom();
      if (typeof window.__forestRenderCarriersFromFirestore === 'function') {
        window.__forestRenderCarriersFromFirestore();
      }
    } finally {
      __forestHydrating = false;
    }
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

  function getTrashThreads() {
    const primary = readLs(TRASH_KEY, null);
    if (Array.isArray(primary)) return primary;
    const mirror = readLs(TRASH_MIRROR_KEY, []);
    return Array.isArray(mirror) ? mirror : [];
  }
  function setTrashThreads(t) {
    const arr = Array.isArray(t) ? t : [];
    writeLs(TRASH_KEY, arr);
    writeLs(TRASH_MIRROR_KEY, arr);
    replicateConfigDoc('trash', { items: arr });
  }

  function getTrashedMessageIdsSet() {
    const ids = new Set();
    for (const item of getTrashThreads()) {
      for (const m of (item.messages || [])) {
        if (m && m.id) ids.add(String(m.id));
      }
    }
    return ids;
  }

  function getAdvisors() { return readLs(ADVISORS_KEY, []); }
  function setAdvisors(a) {
    writeLs(ADVISORS_KEY, a);
    replicateConfigDoc('advisors', { items: a });
  }

  function getCallLogs() { return readLs(CALLS_KEY, []); }
  function setCallLogs(logs) { writeLs(CALLS_KEY, logs); }

  function getSpecialSmsRules() { return readLs(SPECIAL_RULES_KEY, []); }
  function setSpecialSmsRules(rules) {
    const arr = Array.isArray(rules) ? rules : [];
    writeLs(SPECIAL_RULES_KEY, arr);
    replicateConfigDoc('special_sms_rules', { items: arr });
  }

  function getTimedPromotions() {
    const raw = readLs(TIMED_PROMOS_KEY, []);
    return Array.isArray(raw) ? raw : [];
  }

  function setTimedPromotions(items) {
    const arr = Array.isArray(items) ? items : [];
    writeLs(TIMED_PROMOS_KEY, arr);
    replicateConfigDoc('timed_promotions', { items: arr });
  }

  function parsePromoEndsAtMs(promo) {
    if (!promo) return 0;
    if (Number(promo.endsAtMs || 0) > 0) return Number(promo.endsAtMs);
    const raw = promo.endsAt || promo.expiresAt || '';
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function isTimedPromoActive(promo, nowMs = Date.now()) {
    if (!promo || promo.active === false) return false;
    const endsAtMs = parsePromoEndsAtMs(promo);
    if (!endsAtMs) return true;
    return endsAtMs > nowMs;
  }

  function formatRemainingDuration(endsAtMs, nowMs = Date.now()) {
    const diff = Math.max(0, endsAtMs - nowMs);
    const totalMin = Math.floor(diff / 60000);
    const days = Math.floor(totalMin / (60 * 24));
    const hours = Math.floor((totalMin % (60 * 24)) / 60);
    const mins = totalMin % 60;
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${Math.max(1, mins)}m`;
  }

  function applyTimedPromoBonusToUser(user, promo, sign = 1) {
    if (!user || !promo) return;
    const val = Number(promo.rewardValue || 0) || 0;
    if (!val) return;
    const users = readLs('forest_users_v1', []);
    const uIdx = users.findIndex(u => String(u.id) === String(user.id));
    if (uIdx < 0) return;
    const lines = Array.isArray(users[uIdx].simLines) ? [...users[uIdx].simLines] : [];
    const targetDigitsSet = new Set((Array.isArray(promo.targetPhones) ? promo.targetPhones : []).map(normDigits).filter(Boolean));
    let changed = false;

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const d = normDigits(l.phone);
      if (promo.targetScope === 'SELECTED' && targetDigitsSet.size && !targetDigitsSet.has(d)) continue;
      if (promo.targetScope === 'PREPAID' && !isPrepaidLine(l)) continue;
      if (promo.targetScope === 'POSTPAID' && isPrepaidLine(l)) continue;

      const bon = {
        gb: Number(l.topupBonuses?.gb || 0) || 0,
        minutes: Number(l.topupBonuses?.minutes || 0) || 0,
        sms: Number(l.topupBonuses?.sms || 0) || 0,
        roamGb: Number(l.topupBonuses?.roamGb || 0) || 0
      };
      if (promo.rewardType === 'GB') bon.gb = Math.max(0, Math.round((bon.gb + sign * val) * 100) / 100);
      if (promo.rewardType === 'MIN') bon.minutes = Math.max(0, Math.round((bon.minutes + sign * val) * 100) / 100);
      if (promo.rewardType === 'SMS') bon.sms = Math.max(0, Math.round((bon.sms + sign * val) * 100) / 100);
      if (promo.rewardType === 'ROAM_GB') bon.roamGb = Math.max(0, Math.round((bon.roamGb + sign * val) * 100) / 100);
      lines[i] = { ...l, topupBonuses: bon };
      changed = true;
    }

    if (changed) {
      users[uIdx] = { ...users[uIdx], simLines: lines };
      writeLs('forest_users_v1', users);
      replicateUserDoc(users[uIdx]);
    }
  }

  function purgeExpiredTimedPromotions() {
    const now = Date.now();
    const promos = getTimedPromotions();
    if (!promos.length) return [];
    let changed = false;
    const users = readLs('forest_users_v1', []);

    const kept = promos.map(p => {
      const endsAtMs = parsePromoEndsAtMs(p);
      if (p.active !== false && endsAtMs && endsAtMs <= now) {
        changed = true;
        if (p.bonusApplied) {
          for (const u of users) {
            if (u && u.role !== 'ADMIN') applyTimedPromoBonusToUser(u, p, -1);
          }
        }
        return { ...p, active: false, bonusApplied: false, expiredAtMs: now };
      }
      return p;
    });

    if (changed) {
      writeLs(TIMED_PROMOS_KEY, kept);
      replicateConfigDoc('timed_promotions', { items: kept });
    }
    return kept;
  }

  function getUserPromotions(user) {
    if (!user) return [];
    const byUser = readLs(PROMOS_KEY, {});
    const fromStore = Array.isArray(byUser?.[String(user.id)]) ? byUser[String(user.id)] : [];
    const fromUser = Array.isArray(user.ussdPromotions) ? user.ussdPromotions : [];
    const map = new Map();
    for (const p of [...fromUser, ...fromStore]) {
      if (!p || p.active === false) continue;
      const key = String(p.id || p.code || `${p.name || ''}_${p.phone || ''}`);
      map.set(key, p);
    }
    return Array.from(map.values());
  }

  function syncPromotionsToUsers(byUserMap) {
    try {
      const users = readLs('forest_users_v1', []);
      if (!Array.isArray(users) || !byUserMap || typeof byUserMap !== 'object') return;
      let changed = false;
      for (let i = 0; i < users.length; i++) {
        const u = users[i];
        if (!u || !u.id) continue;
        const list = byUserMap[String(u.id)];
        if (Array.isArray(list)) {
          users[i] = { ...u, ussdPromotions: list };
          changed = true;
        }
      }
      if (changed) writeLs('forest_users_v1', users);
    } catch (_) {}
  }

  function setUserPromotions(user, promos) {
    if (!user || !user.id) return;
    const clean = (Array.isArray(promos) ? promos : []).filter(p => p && p.active !== false);
    const byUser = readLs(PROMOS_KEY, {});
    byUser[String(user.id)] = clean;
    writeLs(PROMOS_KEY, byUser);

    const users = readLs('forest_users_v1', []);
    const uIdx = users.findIndex(u => String(u.id) === String(user.id));
    if (uIdx >= 0) {
      users[uIdx] = { ...users[uIdx], ussdPromotions: clean };
      writeLs('forest_users_v1', users);
      replicateUserDoc(users[uIdx]);
    }
    replicateConfigDoc('ussd_promotions', { byUser });
  }

  function disableUserPromotion(user, promoId) {
    if (!user || !user.id) return;
    const current = getUserPromotions(user);
    const target = current.find(p => String(p.id || p.code) === String(promoId));
    const remaining = current.filter(p => String(p.id || p.code) !== String(promoId));

    if (target) {
      const users = readLs('forest_users_v1', []);
      const uIdx = users.findIndex(u => String(u.id) === String(user.id));
      if (uIdx >= 0) {
        const lines = Array.isArray(users[uIdx].simLines) ? users[uIdx].simLines : [];
        const targetDigits = normDigits(target.phone || target.linePhone || '');
        const lIdx = targetDigits ? lines.findIndex(l => normDigits(l.phone) === targetDigits) : (lines.length ? 0 : -1);
        const m = String(target.benefitValue || '').match(/(\d+(?:[.,]\d+)?)/);
        const val = m ? Number(m[1].replace(',', '.')) : 0;
        if (lIdx >= 0 && val > 0) {
          const bon = {
            gb: Number(lines[lIdx].topupBonuses?.gb || 0) || 0,
            minutes: Number(lines[lIdx].topupBonuses?.minutes || 0) || 0,
            sms: Number(lines[lIdx].topupBonuses?.sms || 0) || 0
          };
          if (target.benefitType === 'internet') bon.gb = Math.max(0, Math.round((bon.gb - val) * 100) / 100);
          if (target.benefitType === 'minutes') bon.minutes = Math.max(0, Math.round((bon.minutes - val) * 100) / 100);
          if (target.benefitType === 'sms') bon.sms = Math.max(0, Math.round((bon.sms - val) * 100) / 100);
          lines[lIdx] = { ...lines[lIdx], topupBonuses: bon };
          users[uIdx] = { ...users[uIdx], simLines: lines };
          writeLs('forest_users_v1', users);
          replicateUserDoc(users[uIdx]);
        }
      }
    }

    setUserPromotions(user, remaining);
    renderAccountSummaryWidget();
    syncAccordionLineUsageInDom();
    renderPromotionsTabPanel();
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

  function findPlanForLine(line, offers) {
    const tariffClean = String(line?.tariffName || '')
      .replace(/^(Abonament|Na kartę|Na karte)\s*[—-]\s*/i, '')
      .trim()
      .toLowerCase();
    if (!offers || typeof offers !== 'object') return null;
    const order = isPrepaidLine(line) ? ['prepaid', 'postpaid'] : ['postpaid', 'prepaid'];
    for (const m of order) {
      const hit = (offers[m] || []).find(p => String(p.name || '').trim().toLowerCase() === tariffClean);
      if (hit) return hit;
    }
    return null;
  }

  function computeAccountSummary(user) {
    const lines = getUserLines(user);
    const promos = getUserPromotions(user);
    const callLogs = typeof getCallLogs === 'function' ? getCallLogs() : readLs('forest_call_logs_v1', []);

    let totalBalance = 0;
    let bonusGb = 0;
    let bonusMinutes = 0;
    let bonusSms = 0;
    let bonusRoamGb = 0;

    let packageGb = 0;
    let packageMinutes = 0;
    let packageSms = 0;
    let packageRoamGb = 0;

    let smsSent = 0;
    let minutesUsed = 0;
    let rcsDataMb = 0;
    let roamUsedGb = 0;

    let unlimitedLines = 0;
    let unlimitedMinutesLines = 0;
    let unlimitedSmsLines = 0;
    let unlimitedRoamLines = 0;

    const offers = readLs('forest_offers_v1', null);
    const lineDigitsSet = new Set(lines.map(l => normDigits(l.phone)).filter(Boolean));

    for (const line of lines) {
      totalBalance = toMoney(totalBalance + toMoney(line.balance || 0));
      const bon = line.topupBonuses || {};
      bonusGb += Number(bon.gb || 0) || 0;
      bonusMinutes += Number(bon.minutes || 0) || 0;
      bonusSms += Number(bon.sms || 0) || 0;
      bonusRoamGb += Number(bon.roamGb || 0) || 0;

      smsSent += Number(line.usage?.smsSent || 0) || 0;
      minutesUsed += Number(line.usage?.minutesUsed || 0) || 0;
      rcsDataMb += Number(line.usage?.rcsDataMb || 0) || 0;

      const lineRoamMb = Number(line.usage?.roamDataMb || 0) || 0;
      const lineRoamGbUsed = Number(line.usage?.roamUsedGb || 0) || 0;
      roamUsedGb += lineRoamGbUsed + (lineRoamMb / 1024);

      const foundPlan = findPlanForLine(line, offers);
      const allow = foundPlan?.allowances;
      const dis = line.disabledUnlimited || {};
      if (allow) {
        if (allow.internet?.mode === 'unlimited' && !dis.internet) unlimitedLines++;
        else if (allow.internet?.mode === 'custom') packageGb += allow.internet.unit === 'MB' ? (Number(allow.internet.value || 0) / 1024) : Number(allow.internet.value || 0);

        if (allow.minutes?.mode === 'unlimited' && !dis.minutes) {
          unlimitedMinutesLines++;
          packageMinutes += 0;
        } else if (allow.minutes?.mode === 'custom') {
          packageMinutes += Number(allow.minutes.value || 0);
        }

        if (allow.sms?.mode === 'unlimited' && !dis.sms) unlimitedSmsLines++;
        else if (allow.sms?.mode === 'custom') packageSms += Number(allow.sms.value || 0);
      } else {
        if (!dis.minutes && !isPrepaidLine(line)) unlimitedMinutesLines++;
      }

      const roamText = String(foundPlan?.roam || foundPlan?.packageInfo?.roam || '');
      if (/bez limitu/i.test(roamText)) {
        unlimitedRoamLines++;
      } else {
        const mRoam = roamText.match(/(\d+(?:[.,]\d+)?)\s*GB/i);
        if (mRoam) packageRoamGb += Number(mRoam[1].replace(',', '.'));
      }
    }

    if (minutesUsed === 0 && Array.isArray(callLogs) && callLogs.length) {
      const loggedMin = callLogs
        .filter(c => lineDigitsSet.has(normDigits(c.fromPhone)))
        .reduce((acc, c) => acc + (Number(c.minutes || 0) + Number(c.seconds || 0) / 60), 0);
      minutesUsed = Math.round(loggedMin * 100) / 100;
    }

    let promoGb = 0;
    let promoMinutes = 0;
    let promoSms = 0;
    let promoRoamGb = 0;
    for (const p of promos) {
      const m = String(p.benefitValue || '').match(/(\d+(?:[.,]\d+)?)/);
      const val = m ? Number(m[1].replace(',', '.')) : 0;
      if (!val) continue;
      if (p.benefitType === 'internet') promoGb += val;
      if (p.benefitType === 'minutes') promoMinutes += val;
      if (p.benefitType === 'sms') promoSms += val;
      if (p.benefitType === 'roaming' || /roaming/i.test(String(p.label || ''))) promoRoamGb += val;
    }

    const totalBonusGb = Math.round((bonusGb + promoGb) * 100) / 100;
    const totalBonusMinutes = Math.round((bonusMinutes + promoMinutes) * 100) / 100;
    const totalBonusSms = Math.round((bonusSms + promoSms) * 100) / 100;
    const totalRoamGb = Math.round((packageRoamGb + bonusRoamGb + promoRoamGb) * 100) / 100;
    const remainingRoamGb = Math.max(0, Math.round((totalRoamGb - roamUsedGb) * 100) / 100);

    const dataUsedGb = Math.round((rcsDataMb / 1024) * 100) / 100;
    const totalGb = Math.round((packageGb + totalBonusGb) * 100) / 100;
    const remainingGb = Math.max(0, Math.round((totalGb - dataUsedGb) * 100) / 100);

    const activeTimedPromos = getTimedPromotions().filter(p => isTimedPromoActive(p));

    return {
      linesCount: lines.length,
      totalBalance: toMoney(totalBalance),
      packageGb: Math.round(packageGb * 100) / 100,
      bonusGb: totalBonusGb,
      totalGb,
      remainingGb,
      dataUsedGb,
      packageMinutes,
      bonusMinutes: totalBonusMinutes,
      minutesUsed: Math.round(minutesUsed * 100) / 100,
      totalMinutes: (unlimitedMinutesLines > 0 && packageMinutes === 0)
        ? Math.max(0, Math.round(totalBonusMinutes * 100) / 100)
        : Math.max(0, Math.round((packageMinutes + totalBonusMinutes - minutesUsed) * 100) / 100),
      unlimitedMinutesLines,
      unlimitedSmsLines,
      packageSms,
      bonusSms: totalBonusSms,
      smsSent,
      totalSms: Math.max(0, packageSms + totalBonusSms - smsSent),
      rcsDataMb: Math.round(rcsDataMb * 10) / 10,
      unlimitedLines,
      unlimitedRoamLines,
      totalRoamGb,
      remainingRoamGb,
      roamUsedGb: Math.round(roamUsedGb * 100) / 100,
      activePromotionsCount: promos.length + activeTimedPromos.length
    };
  }

  function formatCallSourceLabel(sourceCode, charged) {
    const parts = String(sourceCode || '').split('+').filter(Boolean);
    const map = {
      pakiet: 'Pakiet',
      bonusy: 'Bonus',
      konto_minuty: 'Środki na koncie',
      konto_sms_mms: 'Środki na koncie (SMS/MMS)',
      bonusy_ue: 'Bonus UE',
      konto_ue: 'Środki na koncie (UE)',
      konto_poza_ue: 'Środki na koncie (poza UE)'
    };
    const labels = parts.map(p => map[p] || p);
    const base = labels.length ? labels.join(' → ') : 'Pakiet';
    return charged > 0 ? `${base} (${fmtZl(charged)})` : base;
  }

  function chargeFromLineOrPackage(senderDigits, opts) {
    const { kind = 'sms', units = 1, sizeMb = 0, isMms = false, userId = null } = opts || {};
    const costs = getCosts();
    const regionPrefs = getRegionPrefs();
    const users = readLs('forest_users_v1', []);
    if (!Array.isArray(users) || !users.length) {
      return { ok: true, charged: 0, fromPackage: 0, fromBonus: 0, fromBalance: 0, source: 'brak_konta', sourceLabel: 'Brak konta' };
    }

    const cleanSender = normDigits(senderDigits);
    const uIdx = userId
      ? users.findIndex(u => String(u.id) === String(userId))
      : users.findIndex(u => Array.isArray(u.simLines) && u.simLines.some(l => normDigits(l.phone) === cleanSender));
    if (uIdx === -1) {
      return { ok: true, charged: 0, fromPackage: 0, fromBonus: 0, fromBalance: 0, source: 'brak_uzytkownika', sourceLabel: 'Brak użytkownika' };
    }

    const user = users[uIdx];
    const lines = Array.isArray(user.simLines) ? user.simLines : [];
    const lIdx = cleanSender
      ? lines.findIndex(l => normDigits(l.phone) === cleanSender)
      : (lines.length ? 0 : -1);
    if (lIdx === -1) {
      return { ok: true, charged: 0, fromPackage: 0, fromBonus: 0, fromBalance: 0, source: 'brak_numeru', sourceLabel: 'Brak numeru' };
    }

    const line = lines[lIdx];
    const offers = readLs('forest_offers_v1', null);
    const plan = findPlanForLine(line, offers);
    const allow = plan?.allowances || {};

    const reg = regionPrefs[String(user.id)] || { mode: 'eu', country: 'Polska' };
    const isOutsideEu = reg.mode === 'outside_eu';

    const bonuses = {
      gb: Number(line.topupBonuses?.gb || 0) || 0,
      minutes: Number(line.topupBonuses?.minutes || 0) || 0,
      sms: Number(line.topupBonuses?.sms || 0) || 0
    };
    const usage = {
      smsSent: Number(line.usage?.smsSent || 0) || 0,
      rcsDataMb: Number(line.usage?.rcsDataMb || 0) || 0,
      minutesUsed: Number(line.usage?.minutesUsed || 0) || 0
    };

    let charged = 0;
    let fromPackage = 0;
    let fromBonus = 0;
    let fromBalance = 0;
    const sources = [];

    if (kind === 'sms') {
      const need = Math.max(1, Number(units || 1));
      const disSms = Boolean(line.disabledUnlimited?.sms);
      const hasUnlimitedSms = allow.sms?.mode === 'unlimited' && !disSms;

      let remNeed = need;
      if (hasUnlimitedSms) {
        fromPackage = remNeed;
        remNeed = 0;
        sources.push('pakiet');
      } else if (allow.sms?.mode === 'custom') {
        const baseSms = Math.max(0, Number(allow.sms.value || 0));
        const remPkgSms = Math.max(0, baseSms - usage.smsSent);
        if (remPkgSms > 0) {
          const takePkg = Math.min(remPkgSms, remNeed);
          fromPackage += takePkg;
          remNeed -= takePkg;
          sources.push('pakiet');
        }
      }

      if (remNeed > 0 && bonuses.sms > 0) {
        const takeBonus = Math.min(bonuses.sms, remNeed);
        bonuses.sms -= takeBonus;
        fromBonus += takeBonus;
        remNeed -= takeBonus;
        sources.push('bonusy');
      }
      usage.smsSent += need;

      if (remNeed > 0) {
        const unitPrice = isMms ? toMoney(costs.mmsPrice) : toMoney(costs.smsPrice);
        const totalCost = toMoney(remNeed * unitPrice);
        const balance = toMoney(line.balance || 0);
        const paid = Math.min(balance, totalCost);
        line.balance = toMoney(balance - paid);
        fromBalance = paid;
        charged = paid;
        sources.push('konto_sms_mms');
      }
    } else if (kind === 'minutes') {
      const needMin = Math.max(0.01, Number(units || 1));
      const disMin = Boolean(line.disabledUnlimited?.minutes);
      const hasUnlimitedMin = allow.minutes?.mode === 'unlimited' && !disMin;

      let remMin = needMin;
      if (hasUnlimitedMin) {
        fromPackage = needMin;
        remMin = 0;
        sources.push('pakiet');
      } else if (allow.minutes?.mode === 'custom') {
        const baseMin = Math.max(0, Number(allow.minutes.value || 0));
        const remPkgMin = Math.max(0, baseMin - usage.minutesUsed);
        if (remPkgMin > 0) {
          const takePkg = Math.min(remPkgMin, remMin);
          fromPackage = Math.round(takePkg * 100) / 100;
          remMin = Math.max(0, Math.round((remMin - takePkg) * 100) / 100);
          sources.push('pakiet');
        }
      }

      if (remMin > 0 && bonuses.minutes > 0) {
        const takeBonus = Math.min(bonuses.minutes, remMin);
        bonuses.minutes = Math.max(0, Math.round((bonuses.minutes - takeBonus) * 100) / 100);
        fromBonus = Math.round(takeBonus * 100) / 100;
        remMin = Math.max(0, Math.round((remMin - takeBonus) * 100) / 100);
        sources.push('bonusy');
      }

      usage.minutesUsed = Math.round((usage.minutesUsed + needMin) * 100) / 100;

      if (remMin > 0) {
        const totalCost = toMoney(remMin * toMoney(costs.minutePrice));
        const balance = toMoney(line.balance || 0);
        const paid = Math.min(balance, totalCost);
        line.balance = toMoney(balance - paid);
        fromBalance = paid;
        charged = paid;
        sources.push('konto_minuty');
      }
    } else if (kind === 'data' || kind === 'attachment') {
      const mb = Math.max(0.1, Number(sizeMb || 0.5));
      usage.rcsDataMb = Math.round((usage.rcsDataMb + mb) * 10) / 10;
      const gbNeeded = mb / 1024;

      if (!isOutsideEu && bonuses.gb >= gbNeeded) {
        bonuses.gb = Math.max(0, Math.round((bonuses.gb - gbNeeded) * 10000) / 10000);
        fromBonus = gbNeeded;
        sources.push('bonusy_ue');
      } else {
        const ratePerMb = isOutsideEu ? toMoney(costs.nonEuDataMbPrice) : toMoney(costs.euDataMbPrice);
        const cost = toMoney(mb * ratePerMb);
        const balance = toMoney(line.balance || 0);
        const paid = Math.min(balance, cost);
        line.balance = toMoney(balance - paid);
        fromBalance = paid;
        charged = paid;
        sources.push(isOutsideEu ? 'konto_poza_ue' : 'konto_ue');
      }
    }

    line.topupBonuses = bonuses;
    line.usage = usage;
    lines[lIdx] = line;
    users[uIdx].simLines = lines;
    writeLs('forest_users_v1', users);
    try {
      const updatedUser = users[uIdx];
      if (updatedUser) {
        const curSession = readLs('forest_session_v1', null) || readLs('forest_current_user_v1', null);
        if (curSession && String(curSession.id) === String(updatedUser.id)) {
          const mergedSession = Object.assign({}, curSession, { simLines: updatedUser.simLines, balance: updatedUser.balance });
          try { localStorage.setItem('forest_session_v1', JSON.stringify(mergedSession)); } catch (_) {}
        }
        replicateUserDoc(updatedUser);
      }
    } catch (_) {}

    const sourceCode = sources.join('+') || 'pakiet';
    return {
      ok: true,
      charged,
      fromPackage,
      fromBonus,
      fromBalance,
      source: sourceCode,
      sourceLabel: formatCallSourceLabel(sourceCode, charged),
      isOutsideEu,
      country: reg.country || 'Polska',
      phone: line.phone
    };
  }

  function isMsgInTrash(msg, trashList) {
    if (!msg) return false;
    const trashedIds = new Set();
    let hasNet = false;
    for (const item of trashList) {
      if (item.isNetwork || item.peerDigits === NETWORK_CHANNEL_ID) hasNet = true;
      for (const m of (item.messages || [])) {
        if (m && m.id) trashedIds.add(String(m.id));
      }
    }
    if (msg.id && trashedIds.has(String(msg.id))) return true;
    const isNetMsg = Boolean(msg.isNetworkBroadcast || String(msg.fromPhone || '').toLowerCase() === 'forest mobile');
    return hasNet && isNetMsg;
  }

  function moveThreadToTrash(peerDigits, peerDisplay) {
    const isNet = isNetworkPeer(peerDisplay) || String(peerDigits || '').toUpperCase() === NETWORK_CHANNEL_ID;
    const cleanPeer = isNet ? NETWORK_CHANNEL_ID : normDigits(peerDigits);
    if (!cleanPeer) return;

    const msgs = readLs('forest_messages_v1', []);
    const threadMsgs = isNet
      ? msgs.filter(m => m.isNetworkBroadcast || String(m.fromPhone || '').toLowerCase() === 'forest mobile')
      : msgs.filter(m => !m.isNetworkBroadcast && (normDigits(m.fromPhone) === cleanPeer || normDigits(m.toPhone) === cleanPeer));

    const trash = getTrashThreads();
    trash.unshift({
      id: `trash_${Date.now()}_${cleanPeer}`,
      peerDigits: cleanPeer,
      peerDisplay: isNet ? NETWORK_CHANNEL_LABEL : (peerDisplay || cleanPeer),
      isNetwork: isNet,
      deletedAtMs: Date.now(),
      messages: threadMsgs
    });
    setTrashThreads(trash);

    const remaining = isNet
      ? msgs.filter(m => !(m.isNetworkBroadcast || String(m.fromPhone || '').toLowerCase() === 'forest mobile'))
      : msgs.filter(m => m.isNetworkBroadcast || !(normDigits(m.fromPhone) === cleanPeer || normDigits(m.toPhone) === cleanPeer));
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
    removeTrashedThreadNodesFromDom();
    const peerEl = document.getElementById('active-thread-peer');
    const metaEl = document.getElementById('active-thread-meta');
    const msgsBox = document.getElementById('thread-messages-list');
    if (peerEl) peerEl.textContent = 'Wybierz konwersację';
    if (metaEl) metaEl.textContent = 'Brak wybranej rozmowy';
    if (msgsBox) msgsBox.innerHTML = '';
    syncConversationsCountInDom();
  }

  function removeTrashedThreadNodesFromDom() {
    const trash = getTrashThreads();
    const trashedIds = new Set(trash.map(t => String(t.peerDigits || '').trim().toUpperCase()));
    const trashedDigits = new Set(trash.map(t => normDigits(t.peerDigits)).filter(Boolean));
    const hasTrashedNet = trash.some(t => t.isNetwork || t.peerDigits === NETWORK_CHANNEL_ID);

    document.querySelectorAll('#threads-list > *, #messages-threads-list > *, .message-thread-item').forEach(el => {
      const attrPeer = String(el.dataset?.threadPeer || el.dataset?.peer || '').trim();
      const attrUpper = attrPeer.toUpperCase();
      const attrDigits = normDigits(attrPeer);
      const txt = (el.textContent || '').toLowerCase();

      if (hasTrashedNet && (attrUpper === NETWORK_CHANNEL_ID || txt.includes('forest mobile') || txt.includes('komunikaty sieci'))) {
        el.remove();
        return;
      }
      if (trashedIds.has(attrUpper) || (attrDigits && trashedDigits.has(attrDigits))) {
        el.remove();
      }
    });
  }

  function cleanupDuplicateSummariesInDom() {
    const servicesPane = document.getElementById('tab-services');
    if (!servicesPane) return;

    const allWidgets = Array.from(servicesPane.querySelectorAll('#forest-account-summary-widget'));
    allWidgets.slice(1).forEach(w => w.remove());

    servicesPane.querySelectorAll('div, section, h3, h4').forEach(node => {
      if (node.id === 'forest-account-summary-widget') return;
      if (node.closest('[data-line-phone], details')) return;
      const txt = (node.textContent || '').trim();
      const lower = txt.toLowerCase();

      if (lower.startsWith('zasoby wg numeru') && txt.length < 3500) {
        const card = node.closest('.forest-card, .rounded-3xl, section') || node;
        if (card && card !== servicesPane && card.id !== 'forest-account-summary-widget') {
          card.remove();
        }
      }
    });

    servicesPane.querySelectorAll('h3, h4').forEach(h => {
      const t = (h.textContent || '').trim().toLowerCase();
      if (t === 'podsumowanie konta') {
        const card = h.closest('.forest-card, .rounded-3xl, section');
        if (card && card.id !== 'forest-account-summary-widget') card.remove();
      }
    });
  }

  function syncAccordionLineUsageInDom() {
    const servicesPane = document.getElementById('tab-services');
    const user = getSessionUser();
    if (!servicesPane || !user || user.role === 'ADMIN') return;
    const lines = getUserLines(user);
    const offers = readLs('forest_offers_v1', null);
    const callLogs = typeof getCallLogs === 'function' ? getCallLogs() : readLs('forest_call_logs_v1', []);

    const cards = Array.from(servicesPane.querySelectorAll('details, .forest-card, [data-line-phone]'));
    lines.forEach((line, idx) => {
      const digits = normDigits(line.phone);
      const card = cards.find(el => normDigits(el.dataset?.linePhone || '').includes(digits) || (el.textContent || '').includes(line.phone)) || cards[idx];
      if (!card) return;

      const plan = findPlanForLine(line, offers);
      const allow = plan?.allowances || {};
      const bon = line.topupBonuses || {};
      const dis = line.disabledUnlimited || {};

      const baseGb = allow.internet?.unit === 'MB' ? (Number(allow.internet?.value || 0) / 1024) : Number(allow.internet?.value || 0);
      const totalGb = Math.round((baseGb + Number(bon.gb || 0)) * 100) / 100;
      const usedMb = Number(line.usage?.rcsDataMb || 0);
      const usedGb = Math.round((usedMb / 1024) * 100) / 100;
      const remGb = Math.max(0, Math.round((totalGb - usedGb) * 100) / 100);

      let minUsed = Number(line.usage?.minutesUsed || 0);
      if (minUsed === 0 && Array.isArray(callLogs) && callLogs.length) {
        minUsed = Math.round(callLogs.filter(c => normDigits(c.fromPhone) === digits)
          .reduce((a, c) => a + Number(c.minutes || 0) + Number(c.seconds || 0) / 60, 0) * 100) / 100;
      }
      const totalMin = Number(allow.minutes?.value || 0) + Number(bon.minutes || 0);
      const remMin = Math.max(0, Math.round((totalMin - minUsed) * 100) / 100);

      const smsSent = Number(line.usage?.smsSent || 0);
      const totalSms = Number(allow.sms?.value || 0) + Number(bon.sms || 0);
      const remSms = Math.max(0, totalSms - smsSent);

      const roamText = String(plan?.roam || plan?.packageInfo?.roam || '');
      const mRoam = roamText.match(/(\d+(?:[.,]\d+)?)\s*GB/i);
      const baseRoamGb = mRoam ? Number(mRoam[1].replace(',', '.')) : 0;
      const totalRoamGb = Math.round((baseRoamGb + Number(bon.roamGb || 0)) * 100) / 100;
      const roamUsedGb = Math.round((Number(line.usage?.roamUsedGb || 0) + Number(line.usage?.roamDataMb || 0) / 1024) * 100) / 100;
      const remRoamGb = Math.max(0, Math.round((totalRoamGb - roamUsedGb) * 100) / 100);

      let badge = card.querySelector('[data-forest-line-usage-badge]');
      if (!badge) {
        badge = document.createElement('div');
        badge.dataset.forestLineUsageBadge = '1';
        badge.className = 'mt-2 pt-2 border-t border-white/10 flex flex-wrap gap-2 text-[11px] text-neutral-300';
        card.appendChild(badge);
      }
      const minTxt = (allow.minutes?.mode === 'unlimited' && !dis.minutes) ? `Bez limitu (wyk. ${minUsed} min)` : `${remMin} / ${totalMin} min (wyk. ${minUsed})`;
      const smsTxt = (allow.sms?.mode === 'unlimited' && !dis.sms) ? `Bez limitu (wys. ${smsSent})` : `${remSms} szt. (wys. ${smsSent})`;
      const netTxt = (allow.internet?.mode === 'unlimited' && !dis.internet) ? `Bez limitu (zuż. ${usedGb} GB)` : `${remGb} / ${totalGb} GB (zuż. ${usedGb} GB)`;
      const roamTxt = /bez limitu/i.test(roamText) ? `Bez limitu (zuż. ${roamUsedGb} GB)` : (totalRoamGb > 0 ? `${remRoamGb} / ${totalRoamGb} GB UE (zuż. ${roamUsedGb} GB)` : `${roamUsedGb} GB UE`);

      badge.innerHTML = `
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-black/70 border border-white/10"><span class="material-symbols-rounded text-[14px] text-emerald-300">call</span>${esc(minTxt)}</span>
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-black/70 border border-white/10"><span class="material-symbols-rounded text-[14px] text-emerald-300">sms</span>${esc(smsTxt)}</span>
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-black/70 border border-white/10"><span class="material-symbols-rounded text-[14px] text-emerald-300">data_usage</span>${esc(netTxt)}</span>
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-black/70 border border-white/10"><span class="material-symbols-rounded text-[14px] text-emerald-300">public</span>${esc(roamTxt)}</span>
      `;
    });
  }

  function renderAccountSummaryWidget() {
    const servicesPane = document.getElementById('tab-services');
    const user = getSessionUser();
    if (!servicesPane || !user || user.role === 'ADMIN') return;

    cleanupDuplicateSummariesInDom();

    const s = computeAccountSummary(user);

    let box = document.getElementById('forest-account-summary-widget');
    if (!box) {
      box = document.createElement('div');
      box.id = 'forest-account-summary-widget';
      box.className = 'forest-card rounded-3xl p-5 sm:p-6 space-y-3 mb-4';
      servicesPane.prepend(box);
    }

    const minLabel = s.unlimitedMinutesLines > 0
      ? `${s.unlimitedMinutesLines}× bez limitu${s.totalMinutes > 0 ? ` + ${s.totalMinutes} min` : ''}`
      : `${s.totalMinutes} min`;

    const smsLabel = s.unlimitedSmsLines > 0
      ? `${s.unlimitedSmsLines}× bez limitu`
      : `${s.totalSms} szt.`;

    const roamLabel = s.unlimitedRoamLines > 0
      ? `${s.unlimitedRoamLines}× bez limitu`
      : `${s.remainingRoamGb} / ${s.totalRoamGb} GB`;

    box.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="text-[11px] uppercase tracking-wider text-emerald-300 font-semibold flex items-center gap-1.5">
            <span class="material-symbols-rounded text-[16px]">summarize</span>
            Podsumowanie konta (łącznie)
          </div>
          <h4 class="text-lg font-bold text-white">Pakiety, bonusy, roaming UE i środki na koncie</h4>
        </div>
        <span class="text-xs text-neutral-400 inline-flex items-center gap-1.5">
          <span class="material-symbols-rounded text-[16px] text-emerald-300">sim_card</span>
          Numery: <strong class="text-white">${s.linesCount}</strong> · Promocje: <strong class="text-emerald-300">${s.activePromotionsCount}</strong>
        </span>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3 text-xs">
        <div class="p-3.5 rounded-2xl bg-black border border-white/15">
          <div class="text-neutral-400 flex items-center gap-1.5"><span class="material-symbols-rounded text-[18px] text-emerald-300">data_usage</span>Internet (pakiet + bonus)</div>
          <div class="text-base font-extrabold text-white mt-0.5">${s.unlimitedLines > 0 ? `${s.unlimitedLines}× bez limitu` : `${s.remainingGb} / ${s.totalGb} GB`}</div>
          <div class="text-[10px] text-neutral-400">Pakiet: ${s.packageGb} GB · Bonus: ${s.bonusGb} GB · Zużyto: ${s.dataUsedGb} GB (${s.rcsDataMb} MB)</div>
        </div>
        <div class="p-3.5 rounded-2xl bg-black border border-white/15">
          <div class="text-neutral-400 flex items-center gap-1.5"><span class="material-symbols-rounded text-[18px] text-emerald-300">call</span>Minuty (pakiet + bonus)</div>
          <div class="text-base font-extrabold text-white mt-0.5">${esc(minLabel)}</div>
          <div class="text-[10px] text-neutral-400">Pakiet: ${s.packageMinutes} · Bonus: ${s.bonusMinutes} · Wykorzystane: ${s.minutesUsed}</div>
        </div>
        <div class="p-3.5 rounded-2xl bg-black border border-white/15">
          <div class="text-neutral-400 flex items-center gap-1.5"><span class="material-symbols-rounded text-[18px] text-emerald-300">sms</span>SMS/MMS pozostałe</div>
          <div class="text-base font-extrabold text-white mt-0.5">${esc(smsLabel)}</div>
          <div class="text-[10px] text-neutral-400">Pakiet: ${s.packageSms} · Bonus: ${s.bonusSms} · Wysłane: ${s.smsSent}</div>
        </div>
        <div class="p-3.5 rounded-2xl bg-black border border-white/15">
          <div class="text-neutral-400 flex items-center gap-1.5"><span class="material-symbols-rounded text-[18px] text-emerald-300">public</span>Roaming UE</div>
          <div class="text-base font-extrabold text-white mt-0.5">${esc(roamLabel)}</div>
          <div class="text-[10px] text-neutral-400">Wykorzystane: ${s.roamUsedGb} GB</div>
        </div>
        <div class="p-3.5 rounded-2xl bg-black border border-emerald-500/30">
          <div class="text-emerald-300 flex items-center gap-1.5"><span class="material-symbols-rounded text-[18px]">account_balance_wallet</span>Środki na koncie</div>
          <div class="text-base font-extrabold text-emerald-300 mt-0.5">${esc(fmtZl(s.totalBalance))}</div>
          <div class="text-[10px] text-neutral-400">Kolejność: pakiet → bonus → konto</div>
        </div>
      </div>
    `;
  }

  function renderPromotionsTabPanel() {
    const user = getSessionUser();
    if (!user || user.role === 'ADMIN') return;
    const promosPane = document.getElementById('tab-promos') || document.getElementById('tab-promotions');
    if (!promosPane) return;

    Array.from(promosPane.children).forEach(el => {
      if (el.id !== 'forest-active-promotions-panel' && el.id !== 'forest-timed-promotions-client-panel') el.remove();
    });

    let box = document.getElementById('forest-active-promotions-panel');
    if (!box) {
      box = document.createElement('div');
      box.id = 'forest-active-promotions-panel';
      box.className = 'forest-card rounded-3xl p-5 sm:p-6 space-y-3';
      promosPane.prepend(box);
    }

    const promos = getUserPromotions(user);
    const lines = getUserLines(user);
    const defaultPhone = lines[0]?.phone || '';

    box.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h4 class="text-lg font-bold text-white">Aktywowane pakiety i promocje USSD</h4>
        <span class="text-xs text-neutral-400">Aktywne: <strong class="text-white">${promos.length}</strong></span>
      </div>
      ${promos.length ? `
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          ${promos.map(p => {
            const pid = String(p.id || p.code || '');
            const phone = p.phone || p.linePhone || defaultPhone || '—';
            return `
              <div class="p-4 rounded-2xl bg-black border border-white/15 flex items-start justify-between gap-3">
                <div class="space-y-1">
                  <div class="font-bold text-white">${esc(p.name || p.code || 'Promocja')}</div>
                  <div class="text-emerald-300 font-mono">Kod: ${esc(p.code || '—')} · Numer: <strong class="text-white">${esc(phone)}</strong></div>
                  <div class="text-neutral-400">Korzyść: ${esc(p.benefitValue || '—')} (${esc(p.benefitType || 'bonus')})</div>
                </div>
                <button type="button" data-disable-promo="${esc(pid)}" class="px-3 py-1.5 rounded-lg border border-rose-400/40 text-rose-200 font-semibold hover:bg-rose-500/20 shrink-0">Wyłącz</button>
              </div>
            `;
          }).join('')}
        </div>
      ` : '<div class="text-xs text-neutral-400 p-3.5 rounded-2xl bg-black border border-white/10">Brak aktywnych promocji USSD dla tego konta.</div>'}
    `;

    box.querySelectorAll('[data-disable-promo]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.disablePromo;
        disableUserPromotion(user, pid);
      });
    });

    let timedBox = document.getElementById('forest-timed-promotions-client-panel');
    if (!timedBox) {
      timedBox = document.createElement('div');
      timedBox.id = 'forest-timed-promotions-client-panel';
      timedBox.className = 'forest-card rounded-3xl p-5 sm:p-6 space-y-3 mt-4';
      promosPane.appendChild(timedBox);
    }

    const now = Date.now();
    const myDigits = new Set(lines.map(l => normDigits(l.phone)).filter(Boolean));
    const hasPrepaid = lines.some(isPrepaidLine);
    const hasPostpaid = lines.some(l => !isPrepaidLine(l));

    const activeTimed = getTimedPromotions().filter(p => {
      if (!isTimedPromoActive(p, now)) return false;
      if (p.targetScope === 'PREPAID') return hasPrepaid;
      if (p.targetScope === 'POSTPAID') return hasPostpaid;
      if (p.targetScope === 'SELECTED') {
        const targets = Array.isArray(p.targetPhones) ? p.targetPhones.map(normDigits) : [];
        return targets.some(d => myDigits.has(d));
      }
      return true;
    });

    timedBox.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h4 class="text-lg font-bold text-white flex items-center gap-2"><span class="material-symbols-rounded text-[20px] text-emerald-300">schedule</span>Promocje ograniczone czasowo</h4>
        <span class="text-xs text-emerald-300 font-semibold">Aktywne: ${activeTimed.length}</span>
      </div>
      ${activeTimed.length ? `
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          ${activeTimed.map(p => {
            const endsMs = parsePromoEndsAtMs(p);
            const endStr = endsMs ? new Date(endsMs).toLocaleString('pl-PL') : 'Bez limitu czasu';
            const remStr = endsMs ? formatRemainingDuration(endsMs, now) : '';
            return `
              <div class="p-4 rounded-2xl bg-black border border-emerald-500/30 space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-bold text-white">${esc(p.title || 'Promocja czasowa')}</span>
                  <span class="px-2.5 py-0.5 rounded-full bg-emerald-400/20 text-emerald-300 font-mono text-[10px]">${esc(remStr || 'AKTYWNA')}</span>
                </div>
                <div class="text-neutral-300">${esc(p.description || '')}</div>
                <div class="text-emerald-300 font-semibold">Bonus: ${esc(p.rewardValue || 0)} ${esc(p.rewardType || 'GB')} · Ważna do: <span class="text-white">${esc(endStr)}</span></div>
              </div>
            `;
          }).join('')}
        </div>
      ` : '<div class="text-xs text-neutral-400 p-3.5 rounded-2xl bg-black border border-white/10">Brak aktywnych promocji ograniczonych czasowo dla Twoich numerów.</div>'}
    `;
  }

  function injectPromotionsTab() {
    const portalTabs = document.querySelector('#panel-klienta .flex.flex-wrap.gap-2.p-1\\.5');
    const dashView = document.getElementById('portal-dashboard-view');
    if (!portalTabs || !dashView || document.getElementById('tab-promos-btn')) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'tab-promos-btn';
    btn.className = 'portal-tab px-5 py-2.5 rounded-xl text-xs font-semibold text-neutral-400 hover:text-white';
    btn.dataset.tab = 'tab-promos';
    btn.textContent = 'Promocje';
    portalTabs.appendChild(btn);

    let pane = document.getElementById('tab-promos') || document.getElementById('tab-promotions');
    if (!pane) {
      pane = document.createElement('div');
      pane.id = 'tab-promos';
      pane.className = 'portal-pane hidden space-y-6';
      dashView.appendChild(pane);
    }

    btn.addEventListener('click', () => {
      document.querySelectorAll('.portal-tab').forEach(t => { t.classList.remove('active'); t.classList.add('text-neutral-400'); });
      btn.classList.add('active');
      btn.classList.remove('text-neutral-400');
      document.querySelectorAll('.portal-pane').forEach(p => p.classList.add('hidden'));
      pane.classList.remove('hidden');
      renderPromotionsTabPanel();
    });
  }

  function injectNetworkBroadcastThreadInDom() {
    const threadsList = document.getElementById('threads-list');
    const user = getSessionUser();
    if (!threadsList || !user || user.role === 'ADMIN') return;

    const trash = getTrashThreads();
    const netTrashed = trash.some(t => t.isNetwork || t.peerDigits === NETWORK_CHANNEL_ID);
    if (netTrashed) {
      document.getElementById('forest-network-thread-item')?.remove();
      return;
    }

    const msgs = readLs('forest_messages_v1', []);
    const myDigits = new Set(getUserLines(user).map(l => normDigits(l.phone)).filter(Boolean));
    const netMsgs = msgs.filter(m => {
      if (isMsgInTrash(m, trash)) return false;
      if (!(m.isNetworkBroadcast || String(m.fromPhone || '').toLowerCase() === 'forest mobile')) return false;
      const toD = normDigits(m.toPhone);
      return !toD || myDigits.has(toD);
    });

    if (!netMsgs.length) {
      document.getElementById('forest-network-thread-item')?.remove();
      return;
    }

    const lastMsg = netMsgs[netMsgs.length - 1];
    let item = document.getElementById('forest-network-thread-item');
    if (!item) {
      item = document.createElement('button');
      item.type = 'button';
      item.id = 'forest-network-thread-item';
      item.dataset.threadPeer = NETWORK_CHANNEL_ID;
      item.className = 'w-full text-left p-3 rounded-xl border border-emerald-400/40 bg-emerald-950/30 text-white hover:border-emerald-300 transition-colors mb-1.5';
      threadsList.prepend(item);
    }
    item.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <span class="font-bold text-xs text-emerald-300 truncate">${esc(NETWORK_CHANNEL_LABEL)}</span>
        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-400 text-black">SIEĆ</span>
      </div>
      <div class="text-[11px] text-neutral-300 truncate mt-1">${esc(lastMsg.text || '')}</div>
    `;

    item.onclick = () => {
      const peerEl = document.getElementById('active-thread-peer');
      const metaEl = document.getElementById('active-thread-meta');
      const msgsBox = document.getElementById('thread-messages-list');
      const replyInput = document.getElementById('thread-reply-input');
      const replySubmit = document.getElementById('thread-reply-submit');
      const menuBtn = document.getElementById('thread-menu-btn');

      if (peerEl) peerEl.textContent = NETWORK_CHANNEL_LABEL;
      if (metaEl) metaEl.textContent = 'Oficjalne komunikaty sieciowe SMS/MMS od FOREST Mobile (możesz przenieść do kosza)';
      if (menuBtn) menuBtn.disabled = false;
      if (replyInput) replyInput.disabled = true;
      if (replySubmit) replySubmit.disabled = true;

      if (msgsBox) {
        msgsBox.innerHTML = netMsgs.map(m => `
          <div class="flex justify-start">
            <div class="max-w-[85%] rounded-2xl px-4 py-2.5 text-xs bg-emerald-950/50 text-white border border-emerald-400/30">
              <div class="font-bold text-emerald-300 text-[11px] mb-0.5">FOREST Mobile</div>
              <div class="whitespace-pre-wrap break-words">${esc(m.text || '')}</div>
            </div>
          </div>
        `).join('');
      }
    };
  }

  function renderVoiceCallsPanel() {
    const listEl = document.getElementById('forest-calls-history');
    const selEl = document.getElementById('call-sender-select');
    const user = getSessionUser();
    if (selEl && user && user.role !== 'ADMIN') {
      const lines = getUserLines(user);
      const prev = selEl.value;
      selEl.innerHTML = lines.map(l => `<option value="${esc(normDigits(l.phone))}">${esc(l.phone)} (${esc(l.tariffName || 'Taryfa')})</option>`).join('');
      if (prev) selEl.value = prev;
    }
    if (!listEl) return;
    const logs = getCallLogs();
    if (!logs.length) {
      listEl.innerHTML = '<div class="text-neutral-500 p-3 rounded-xl bg-black border border-white/10">Brak historii połączeń głosowych.</div>';
      return;
    }
    listEl.innerHTML = logs.slice(0, 20).map(c => {
      const srcLabel = c.sourceLabel || formatCallSourceLabel(c.source, c.charged);
      return `
        <div class="p-3 rounded-xl bg-black border border-white/15 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div>
            <strong class="text-white">${esc(c.fromPhone)}</strong> → <strong class="text-emerald-300">${esc(c.toPhone)}</strong>
            <div class="text-[11px] text-neutral-400">${esc(c.dateStr || '')} · Źródło: <span class="text-white">${esc(srcLabel)}</span></div>
          </div>
          <div class="text-right">
            <div class="font-mono font-bold text-white">${c.minutes} min ${c.seconds} s</div>
            <div class="text-[11px] text-neutral-300">${Number(c.charged || 0) > 0 ? `Pobrano: ${esc(fmtZl(c.charged))}` : '0,00 zł (pakiet/bonus)'}</div>
          </div>
        </div>
      `;
    }).join('');
  }

  function injectVoiceCallsTab() {
    const portalTabs = document.querySelector('#panel-klienta .flex.flex-wrap.gap-2.p-1\\.5');
    const dashView = document.getElementById('portal-dashboard-view');
    if (!portalTabs || !dashView || document.getElementById('tab-calls-btn')) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'tab-calls-btn';
    btn.className = 'portal-tab px-5 py-2.5 rounded-xl text-xs font-semibold text-neutral-400 hover:text-white';
    btn.dataset.tab = 'tab-calls';
    btn.textContent = 'Rozmowy głosowe';
    portalTabs.appendChild(btn);

    const pane = document.createElement('div');
    pane.id = 'tab-calls';
    pane.className = 'portal-pane hidden space-y-6';
    pane.innerHTML = `
      <form id="forest-voice-call-form" class="forest-card rounded-3xl p-6 space-y-4">
        <div>
          <h3 class="text-xl font-bold text-white">Rozmowy głosowe</h3>
          <p class="text-xs text-neutral-400 mt-1">Wybierz numer, wpisz numer docelowy oraz czas trwania (minuty i sekundy). Zużycie jest rozliczane w kolejności: pakiet → bonusy → środki z konta.</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <select id="call-sender-select" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white"></select>
          <input type="tel" id="call-target-phone" required placeholder="Numer odbiorcy" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <input type="number" id="call-minutes" min="0" value="1" placeholder="Minuty" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <input type="number" id="call-seconds" min="0" max="59" value="30" placeholder="Sekundy (0-59)" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
        </div>
        <button type="submit" class="px-7 py-3 rounded-full bg-white text-black text-xs font-semibold hover:bg-neutral-200">Wykonaj połączenie i rozlicz</button>
        <div id="forest-call-feedback" class="hidden text-xs text-emerald-300"></div>
      </form>
      <div class="forest-card rounded-3xl p-6 space-y-3">
        <h4 class="text-base font-bold text-white">Historia połączeń</h4>
        <div id="forest-calls-history" class="space-y-2"></div>
      </div>
    `;
    dashView.appendChild(pane);

    btn.addEventListener('click', () => {
      document.querySelectorAll('.portal-tab').forEach(t => { t.classList.remove('active'); t.classList.add('text-neutral-400'); });
      btn.classList.add('active'); btn.classList.remove('text-neutral-400');
      document.querySelectorAll('.portal-pane').forEach(p => p.classList.add('hidden'));
      pane.classList.remove('hidden');
      renderVoiceCallsPanel();
    });

    document.getElementById('forest-voice-call-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const user = getSessionUser();
      if (!user || user.role === 'ADMIN') return;
      const senderDigits = document.getElementById('call-sender-select')?.value || '';
      const toPhone = (document.getElementById('call-target-phone')?.value || '').trim();
      const minutes = Math.max(0, Number(document.getElementById('call-minutes')?.value || 0));
      const seconds = Math.min(59, Math.max(0, Number(document.getElementById('call-seconds')?.value || 0)));
      const totalUnits = Math.max(0.1, Math.ceil((minutes + seconds / 60) * 100) / 100);
      if (!toPhone) return;

      const charge = chargeFromLineOrPackage(senderDigits, { kind: 'minutes', units: totalUnits, userId: user.id });
      const logs = getCallLogs();
      logs.unshift({
        id: `call_${Date.now()}`,
        fromPhone: charge.phone || senderDigits,
        toPhone,
        minutes,
        seconds,
        charged: charge.charged,
        fromPackage: charge.fromPackage,
        fromBonus: charge.fromBonus,
        fromBalance: charge.fromBalance,
        source: charge.source,
        sourceLabel: charge.sourceLabel,
        dateStr: new Date().toLocaleString('pl-PL')
      });
      setCallLogs(logs);
      try {
        if (typeof window.renderPortal === 'function') window.renderPortal();
        if (typeof window.__forestSyncPortalState === 'function') window.__forestSyncPortalState();
      } catch (_) {}
      renderVoiceCallsPanel();
      renderAccountSummaryWidget();
      syncAccordionLineUsageInDom();

      const fb = document.getElementById('forest-call-feedback');
      if (fb) {
        fb.textContent = `Połączenie ${minutes} min ${seconds} s do ${toPhone} rozliczone: ${charge.sourceLabel}.`;
        fb.classList.remove('hidden');
      }
      e.target.reset();
    });
  }

  function renderSpecialSmsClientBox() {
    const messagesTab = document.getElementById('tab-messages');
    const user = getSessionUser();
    if (!messagesTab || !user || user.role === 'ADMIN') return;

    let box = document.getElementById('forest-special-sms-client-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'forest-special-sms-client-box';
      box.className = 'forest-card rounded-3xl p-5 sm:p-6 space-y-3 mt-4';
      messagesTab.appendChild(box);
    }

    const lines = getUserLines(user);
    box.innerHTML = `
      <div>
        <h4 class="text-base font-bold text-white flex items-center gap-2"><span class="material-symbols-rounded text-[20px]">sms</span>SMS specjalne i kody bonusowe</h4>
        <p class="text-xs text-neutral-400">Wpisz samodzielnie numer specjalny oraz treść SMS zgodnie z regułami ustalonymi przez administratora.</p>
      </div>
      <form id="forest-special-sms-form" class="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
        <select id="special-sms-sender" class="px-3.5 py-2.5 rounded-xl bg-black border border-white/15 text-white">
          ${lines.map(l => `<option value="${esc(normDigits(l.phone))}">${esc(l.phone)} (${esc(getLineTypeLabel(l))})</option>`).join('')}
        </select>
        <input type="text" id="special-sms-number" required placeholder="Numer specjalny" class="px-3.5 py-2.5 rounded-xl bg-black border border-white/15 text-white font-mono">
        <input type="text" id="special-sms-body" required placeholder="Treść SMS" class="px-3.5 py-2.5 rounded-xl bg-black border border-white/15 text-white">
        <button type="submit" class="px-5 py-2.5 rounded-full bg-white text-black font-semibold hover:bg-neutral-200">Wyślij SMS</button>
      </form>
      <div id="forest-special-sms-feedback" class="hidden text-xs text-emerald-300"></div>
    `;

    document.getElementById('forest-special-sms-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const senderDigits = document.getElementById('special-sms-sender')?.value || '';
      const targetNum = normDigits(document.getElementById('special-sms-number')?.value || '');
      const bodyText = (document.getElementById('special-sms-body')?.value || '').trim();
      const fb = document.getElementById('forest-special-sms-feedback');
      if (!targetNum || !bodyText) return;

      const users = readLs('forest_users_v1', []);
      const uIdx = users.findIndex(u => String(u.id) === String(user.id));
      if (uIdx === -1) return;
      const uLines = Array.isArray(users[uIdx].simLines) ? users[uIdx].simLines : [];
      const lIdx = uLines.findIndex(l => normDigits(l.phone) === senderDigits);
      const line = lIdx >= 0 ? uLines[lIdx] : null;
      const isPrep = isPrepaidLine(line);

      const charge = chargeFromLineOrPackage(senderDigits, { kind: 'sms', units: 1, userId: user.id });

      const rules = getSpecialSmsRules();
      const matched = rules.find(r => {
        if (normDigits(r.number) !== targetNum) return false;
        if (String(r.keyword || '').trim().toLowerCase() !== bodyText.toLowerCase()) return false;
        const scope = String(r.scope || 'ALL').toUpperCase();
        if (scope === 'ALL') return true;
        if (scope === 'PREPAID') return isPrep;
        if (scope === 'POSTPAID') return !isPrep;
        if (scope === 'SPECIFIC') {
          const allowed = String(r.specificNumbers || '').split(',').map(normDigits).filter(Boolean);
          return allowed.includes(senderDigits);
        }
        return false;
      });

      const msgs = readLs('forest_messages_v1', []);
      const sentRec = {
        id: `sp_out_${Date.now()}`,
        fromPhone: line?.phone || senderDigits,
        toPhone: targetNum,
        text: bodyText,
        isRcs: false,
        createdAtMs: Date.now()
      };
      msgs.push(sentRec);
      replicateMessageDoc(sentRec);

      if (matched && lIdx >= 0) {
        const val = Number(matched.rewardValue || 0) || 0;
        const promoEntry = {
          id: `promo_${Date.now()}`,
          code: `${targetNum}:${bodyText.toUpperCase()}`,
          name: matched.label || `SMS specjalny ${targetNum}`,
          phone: line?.phone || senderDigits,
          benefitType: matched.rewardType === 'GB' ? 'internet' : (matched.rewardType === 'MIN' ? 'minutes' : 'sms'),
          benefitValue: `${val} ${matched.rewardType}`,
          active: true
        };
        const currentPromos = getUserPromotions(user);
        currentPromos.unshift(promoEntry);
        setUserPromotions(user, currentPromos);

        const replyRec = {
          id: `sp_in_${Date.now() + 1}`,
          fromPhone: 'FOREST Mobile',
          senderName: 'FOREST Mobile',
          toPhone: line?.phone || senderDigits,
          text: `[SMS specjalny ${targetNum}] Aktywowano bonus: ${val} ${matched.rewardType} (${matched.label || 'Reguła sieci'}).`,
          isRcs: false,
          isNetworkBroadcast: true,
          createdAtMs: Date.now() + 1
        };
        msgs.push(replyRec);
        replicateMessageDoc(replyRec);
        if (fb) fb.textContent = `Wysłano SMS na ${targetNum}. Aktywowano bonus: ${val} ${matched.rewardType} (rozliczenie: ${charge.sourceLabel}).`;
      } else if (fb) {
        fb.textContent = `Wysłano SMS na ${targetNum} (brak pasującej reguły bonusowej dla tego numeru/treści; rozliczenie: ${charge.sourceLabel}).`;
      }

      writeLs('forest_messages_v1', msgs);
      if (typeof window.__forestReloadMessagesCache === 'function') window.__forestReloadMessagesCache(msgs);
      if (fb) fb.classList.remove('hidden');
      renderAccountSummaryWidget();
      syncAccordionLineUsageInDom();
      renderPromotionsTabPanel();
      injectNetworkBroadcastThreadInDom();
      if (typeof window.renderMessagesTab === 'function') window.renderMessagesTab();
      e.target.reset();
    });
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

    injectPromotionsTab();
    injectVoiceCallsTab();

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
          const peer = isNetworkPeer(peerDisplay) ? NETWORK_CHANNEL_ID : normDigits(peerDisplay);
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
            <p class="text-xs text-neutral-400">Usunięte rozmowy i komunikaty sieciowe znikają z historii i trafiają do kosza. Możesz je przywrócić lub usunąć trwale — po <span id="trash-ttl-days">${TRASH_TTL_DAYS}</span> dniach zostaną usunięte automatycznie.</p>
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
    const user = getSessionUser();
    const uid = user?.id || 'default';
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
        const existingIds = new Set(msgs.map(m => String(m.id || '')));
        const toRestore = (item.messages || []).filter(m => !m.id || !existingIds.has(String(m.id)));
        const restored = [...msgs, ...toRestore].sort((a, b) => (a.createdAtMs || 0) - (b.createdAtMs || 0));
        writeLs('forest_messages_v1', restored);
        for (const m of toRestore) replicateMessageDoc(m);
        trash.splice(idx, 1);
        setTrashThreads(trash);
        if (typeof window.__forestReloadMessagesCache === 'function') window.__forestReloadMessagesCache(restored);
        renderTrashPanel();
        injectNetworkBroadcastThreadInDom();
        if (typeof window.renderMessagesTab === 'function') window.renderMessagesTab();
        syncConversationsCountInDom();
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
        if (paneId === 'admin-timed-promos') renderTimedPromosPane();
        if (paneId === 'admin-advisors') renderAdvisorsPane();
        if (paneId === 'admin-special-sms') renderSpecialSmsRulesPane();
      });
    };

    addTab('admin-tab-costs-btn', 'Koszty', 'admin-costs');
    addTab('admin-tab-broadcast-btn', 'Komunikaty sieci (SMS/MMS)', 'admin-broadcast');
    addTab('admin-tab-timed-promos-btn', 'Promocje czasowe', 'admin-timed-promos');
    addTab('admin-tab-special-sms-btn', 'SMS specjalne', 'admin-special-sms');
    addTab('admin-tab-advisors-btn', 'Doradcy (Admin)', 'admin-advisors');

    const costsPane = document.createElement('div');
    costsPane.id = 'admin-costs';
    costsPane.className = 'admin-pane hidden space-y-6';
    costsPane.innerHTML = `
      <form id="admin-costs-form" class="forest-card rounded-3xl p-6 space-y-4">
        <div>
          <h2 class="text-xl font-bold text-white">Koszty i cennik pobierania środków z konta</h2>
          <p class="text-xs text-neutral-400 mt-1">Ustal stawki pobierane z konta numeru po wykorzystaniu pakietów i bonusów, dla załączników oraz dla roamingu w UE i poza UE.</p>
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
          <p class="text-xs text-neutral-400 mt-1">Wiadomość zostanie wysłana jako nadawca <strong class="text-white">FOREST Mobile</strong> do wszystkich klientów lub zaznaczonych abonentów.</p>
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
            <div class="flex flex-wrap items-center gap-2">
              <input type="search" id="broadcast-search-input" placeholder="Szukaj po imieniu, nazwisku lub numerze..." class="px-3 py-1.5 rounded-lg bg-[#111] border border-white/15 text-white text-xs w-64">
              <select id="broadcast-type-filter" class="px-2.5 py-1.5 rounded-lg bg-[#111] border border-white/15 text-white text-xs">
                <option value="ALL">Wszystkie typy</option>
                <option value="PREPAID">Na kartę</option>
                <option value="POSTPAID">Na abonament</option>
              </select>
              <button type="button" id="broadcast-select-all" class="text-neutral-300 hover:text-white underline">Zaznacz widocznych</button>
              <button type="button" id="broadcast-clear-all" class="text-neutral-400 hover:text-white underline">Odznacz</button>
            </div>
          </div>
          <div id="broadcast-subscribers-list" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-60 overflow-y-auto pr-1"></div>
        </div>
        <textarea id="broadcast-text" rows="3" required placeholder="Treść komunikatu od FOREST Mobile..." class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-sm text-white"></textarea>
        <button type="submit" class="px-7 py-3 rounded-full bg-white text-black text-xs font-semibold hover:bg-neutral-200">Wyślij do klientów</button>
        <div id="admin-broadcast-feedback" class="hidden text-xs text-emerald-300"></div>
      </form>
    `;
    adminContent.appendChild(broadcastPane);

    const timedPromosPane = document.createElement('div');
    timedPromosPane.id = 'admin-timed-promos';
    timedPromosPane.className = 'admin-pane hidden space-y-6';
    timedPromosPane.innerHTML = `
      <form id="admin-timed-promo-form" class="forest-card rounded-3xl p-6 space-y-4">
        <div>
          <h2 class="text-xl font-bold text-white">Promocje ograniczone czasowo</h2>
          <p class="text-xs text-neutral-400 mt-1">Organizuj promocje czasowe z automatycznym wygaśnięciem, opcjonalnym bonusem oraz wysyłką komunikatu SMS/MMS przez <strong class="text-white">FOREST Mobile</strong>.</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <input type="text" id="timed-promo-title" required placeholder="Nazwa promocji (np. Weekend 50 GB)" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <select id="timed-promo-scope" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
            <option value="ALL">Wszyscy klienci sieci</option>
            <option value="PREPAID">Tylko Na kartę</option>
            <option value="POSTPAID">Tylko Na abonament</option>
            <option value="SELECTED">Tylko wybrani abonenci</option>
          </select>
          <select id="timed-promo-reward-type" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
            <option value="GB">Bonus GB</option>
            <option value="MIN">Bonus minuty</option>
            <option value="SMS">Bonus SMS/MMS</option>
            <option value="ROAM_GB">Bonus Roaming UE (GB)</option>
          </select>
          <input type="number" step="any" min="0" id="timed-promo-reward-val" value="10" placeholder="Wartość bonusu" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <label class="block text-neutral-400 mb-1">Czas trwania (godziny)</label>
            <input type="number" min="1" max="8760" id="timed-promo-hours" value="72" class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          </div>
          <div>
            <label class="block text-neutral-400 mb-1">Kanał komunikatu</label>
            <select id="timed-promo-channel" class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
              <option value="SMS">SMS sieciowy (FOREST Mobile)</option>
              <option value="MMS">MMS sieciowy (FOREST Mobile)</option>
              <option value="NONE">Bez wysyłania SMS/MMS</option>
            </select>
          </div>
          <div class="flex items-end pb-2">
            <label class="inline-flex items-center gap-2 text-neutral-200 cursor-pointer">
              <input type="checkbox" id="timed-promo-apply-bonus" checked class="accent-white">
              <span>Nalicz bonus automatycznie</span>
            </label>
          </div>
        </div>
        <div id="timed-promo-subscribers-box" class="hidden p-4 rounded-2xl bg-black border border-white/15 space-y-2.5 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-semibold text-neutral-200">Wybierz abonentów dla promocji:</span>
            <div class="flex flex-wrap items-center gap-2">
              <input type="search" id="timed-promo-search-input" placeholder="Szukaj po imieniu, nazwisku lub numerze..." class="px-3 py-1.5 rounded-lg bg-[#111] border border-white/15 text-white text-xs w-64">
              <select id="timed-promo-type-filter" class="px-2.5 py-1.5 rounded-lg bg-[#111] border border-white/15 text-white text-xs">
                <option value="ALL">Wszystkie typy</option>
                <option value="PREPAID">Na kartę</option>
                <option value="POSTPAID">Na abonament</option>
              </select>
            </div>
          </div>
          <div id="timed-promo-subscribers-list" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-52 overflow-y-auto pr-1"></div>
        </div>
        <textarea id="timed-promo-desc" rows="2" placeholder="Opis promocji / treść komunikatu dla abonentów..." class="w-full px-3.5 py-3 rounded-xl bg-black border border-white/15 text-sm text-white"></textarea>
        <button type="submit" class="px-7 py-3 rounded-full bg-white text-black text-xs font-semibold hover:bg-neutral-200">Uruchom promocję czasową</button>
        <div id="admin-timed-promo-feedback" class="hidden text-xs text-emerald-300"></div>
      </form>
      <div id="admin-timed-promos-list" class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs"></div>
    `;
    adminContent.appendChild(timedPromosPane);

    const specialSmsPane = document.createElement('div');
    specialSmsPane.id = 'admin-special-sms';
    specialSmsPane.className = 'admin-pane hidden space-y-6';
    specialSmsPane.innerHTML = `
      <form id="admin-special-sms-form" class="forest-card rounded-3xl p-6 space-y-4">
        <div>
          <h2 class="text-xl font-bold text-white">Reguły SMS specjalnych i kodów bonusowych</h2>
          <p class="text-xs text-neutral-400 mt-1">Zarządzaj numerami specjalnymi i treściami. Klient wpisuje numer i treść samodzielnie.</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <input type="text" id="rule-number" required placeholder="Numer specjalny" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white font-mono">
          <input type="text" id="rule-keyword" required placeholder="Treść SMS" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <select id="rule-scope" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
            <option value="ALL">ALL (wszyscy)</option>
            <option value="PREPAID">PREPAID (na kartę)</option>
            <option value="POSTPAID">POSTPAID (abonament)</option>
            <option value="SPECIFIC">SPECIFIC (konkretne numery)</option>
          </select>
          <select id="rule-reward-type" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
            <option value="GB">Bonus GB</option>
            <option value="MIN">Bonus minuty</option>
            <option value="SMS">Bonus SMS/MMS</option>
          </select>
          <input type="number" step="any" min="0.1" id="rule-reward-val" required placeholder="Wartość" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <input type="text" id="rule-specific-numbers" placeholder="Konkretne numery (dla SPECIFIC, po przecinku)" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <input type="text" id="rule-label" placeholder="Opis reguły (opcjonalnie)" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
        </div>
        <button type="submit" class="px-7 py-3 rounded-full bg-white text-black text-xs font-semibold hover:bg-neutral-200">Zapisz regułę SMS specjalnego</button>
        <div id="admin-special-sms-feedback" class="hidden text-xs text-emerald-300"></div>
      </form>
      <div id="admin-special-sms-list" class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs"></div>
    `;
    adminContent.appendChild(specialSmsPane);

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
    document.getElementById('broadcast-search-input')?.addEventListener('input', renderBroadcastPane);
    document.getElementById('broadcast-type-filter')?.addEventListener('change', renderBroadcastPane);
    document.getElementById('broadcast-select-all')?.addEventListener('click', () => {
      document.querySelectorAll('#broadcast-subscribers-list label:not(.hidden) input[type="checkbox"]').forEach(cb => { cb.checked = true; });
    });
    document.getElementById('broadcast-clear-all')?.addEventListener('click', () => {
      document.querySelectorAll('#broadcast-subscribers-list input[type="checkbox"]').forEach(cb => { cb.checked = false; });
    });

    document.getElementById('timed-promo-scope')?.addEventListener('change', (e) => {
      document.getElementById('timed-promo-subscribers-box')?.classList.toggle('hidden', e.target.value !== 'SELECTED');
    });
    document.getElementById('timed-promo-search-input')?.addEventListener('input', renderTimedPromosPane);
    document.getElementById('timed-promo-type-filter')?.addEventListener('change', renderTimedPromosPane);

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
      injectNetworkBroadcastThreadInDom();
      const fb = document.getElementById('admin-broadcast-feedback');
      if (fb) { fb.textContent = `Wysłano komunikat ${bType} jako FOREST Mobile do ${count} numerów.`; fb.classList.remove('hidden'); }
      (e.target).reset();
      document.getElementById('broadcast-subscribers-box')?.classList.add('hidden');
    });

    document.getElementById('admin-timed-promo-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const title = (document.getElementById('timed-promo-title')?.value || '').trim();
      const targetScope = document.getElementById('timed-promo-scope')?.value || 'ALL';
      const rewardType = document.getElementById('timed-promo-reward-type')?.value || 'GB';
      const rewardValue = Math.max(0, Number(document.getElementById('timed-promo-reward-val')?.value || 0));
      const hours = Math.max(1, Number(document.getElementById('timed-promo-hours')?.value || 24));
      const channel = document.getElementById('timed-promo-channel')?.value || 'SMS';
      const applyBonus = Boolean(document.getElementById('timed-promo-apply-bonus')?.checked);
      const description = (document.getElementById('timed-promo-desc')?.value || '').trim();
      if (!title) return;

      const selectedPhones = Array.from(document.querySelectorAll('#timed-promo-subscribers-list input[type="checkbox"]:checked'))
        .map(cb => normDigits(cb.value))
        .filter(Boolean);

      const now = Date.now();
      const endsAtMs = now + hours * 3600 * 1000;
      const promo = {
        id: `tpromo_${now}`,
        title,
        description,
        targetScope,
        targetPhones: selectedPhones,
        rewardType,
        rewardValue,
        hours,
        channel,
        createdAtMs: now,
        endsAtMs,
        active: true,
        bonusApplied: applyBonus
      };

      const promos = getTimedPromotions();
      promos.unshift(promo);
      setTimedPromotions(promos);

      const users = readLs('forest_users_v1', []);
      const clients = users.filter(u => u && u.role !== 'ADMIN');
      if (applyBonus && rewardValue > 0) {
        for (const c of clients) applyTimedPromoBonusToUser(c, promo, 1);
      }

      let sentCount = 0;
      if (channel === 'SMS' || channel === 'MMS') {
        const msgs = readLs('forest_messages_v1', []);
        const selectedSet = new Set(selectedPhones);
        const msgBody = description || `Promocja ograniczona czasowo: ${title} (+${rewardValue} ${rewardType}), ważna do ${new Date(endsAtMs).toLocaleString('pl-PL')}.`;
        for (const c of clients) {
          const lines = Array.isArray(c.simLines) && c.simLines.length ? c.simLines : (c.phone ? [{ phone: c.phone }] : []);
          for (const l of lines) {
            const d = normDigits(l.phone);
            if (!d) continue;
            if (targetScope === 'SELECTED' && !selectedSet.has(d)) continue;
            if (targetScope === 'PREPAID' && !isPrepaidLine(l)) continue;
            if (targetScope === 'POSTPAID' && isPrepaidLine(l)) continue;

            const record = {
              id: `tpromo_msg_${now}_${sentCount}`,
              fromPhone: 'FOREST Mobile',
              senderName: 'FOREST Mobile',
              toPhone: l.phone,
              text: `[${channel} · Promocja czasowa] ${title}: ${msgBody}`,
              isRcs: false,
              isNetworkBroadcast: true,
              createdAtMs: now + sentCount
            };
            msgs.push(record);
            replicateMessageDoc(record);
            sentCount++;
          }
        }
        writeLs('forest_messages_v1', msgs);
        if (typeof window.__forestReloadMessagesCache === 'function') window.__forestReloadMessagesCache(msgs);
        injectNetworkBroadcastThreadInDom();
      }

      renderTimedPromosPane();
      renderAccountSummaryWidget();
      syncAccordionLineUsageInDom();
      renderPromotionsTabPanel();
      (e.target).reset();
      document.getElementById('timed-promo-subscribers-box')?.classList.add('hidden');
      const fb = document.getElementById('admin-timed-promo-feedback');
      if (fb) {
        fb.textContent = `Uruchomiono promocję „${title}” na ${hours}h${channel !== 'NONE' ? ` (wysłano ${sentCount} komunikatów ${channel})` : ''}.`;
        fb.classList.remove('hidden');
      }
    });

    document.getElementById('admin-special-sms-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const number = normDigits(document.getElementById('rule-number')?.value || '');
      const keyword = (document.getElementById('rule-keyword')?.value || '').trim();
      const scope = document.getElementById('rule-scope')?.value || 'ALL';
      const rewardType = document.getElementById('rule-reward-type')?.value || 'GB';
      const rewardValue = Number(document.getElementById('rule-reward-val')?.value || 0);
      const specificNumbers = (document.getElementById('rule-specific-numbers')?.value || '').trim();
      const label = (document.getElementById('rule-label')?.value || '').trim();
      if (!number || !keyword || !rewardValue) return;

      const rules = getSpecialSmsRules();
      rules.unshift({ id: `rule_${Date.now()}`, number, keyword, scope, rewardType, rewardValue, specificNumbers, label });
      setSpecialSmsRules(rules);
      renderSpecialSmsRulesPane();
      e.target.reset();
      const fb = document.getElementById('admin-special-sms-feedback');
      if (fb) { fb.textContent = `Zapisano regułę SMS specjalnego ${number} (${keyword}, ${scope}).`; fb.classList.remove('hidden'); }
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

  function renderSpecialSmsRulesPane() {
    const el = document.getElementById('admin-special-sms-list');
    if (!el) return;
    const rules = getSpecialSmsRules();
    if (!rules.length) {
      el.innerHTML = '<div class="p-4 rounded-2xl bg-black border border-white/10 text-neutral-400 col-span-full">Brak reguł SMS specjalnych.</div>';
      return;
    }
    el.innerHTML = rules.map((r, idx) => `
      <div class="p-4 rounded-2xl bg-black border border-white/15 space-y-1.5">
        <div class="flex justify-between gap-2">
          <span class="font-mono font-bold text-emerald-300">${esc(r.number)} · ${esc(r.keyword)}</span>
          <span class="px-2.5 py-0.5 rounded-full bg-white/10 font-bold">${esc(r.scope)}</span>
        </div>
        <div class="text-white font-semibold">Bonus: ${esc(r.rewardValue)} ${esc(r.rewardType)} ${r.label ? `— ${esc(r.label)}` : ''}</div>
        ${r.scope === 'SPECIFIC' ? `<div class="text-neutral-400">Numery: ${esc(r.specificNumbers || '—')}</div>` : ''}
        <button type="button" data-del-rule="${idx}" class="mt-1 px-3 py-1 rounded-lg border border-rose-400/40 text-rose-200">Usuń</button>
      </div>
    `).join('');
    el.querySelectorAll('[data-del-rule]').forEach(btn => {
      btn.addEventListener('click', () => {
        const rules = getSpecialSmsRules();
        rules.splice(Number(btn.dataset.delRule), 1);
        setSpecialSmsRules(rules);
        renderSpecialSmsRulesPane();
      });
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

  function buildSubscriberRows(query, typeFilter) {
    const q = String(query || '').trim().toLowerCase();
    const users = readLs('forest_users_v1', []).filter(u => u && u.role !== 'ADMIN');
    const rows = [];
    for (const u of users) {
      const lines = Array.isArray(u.simLines) && u.simLines.length ? u.simLines : (u.phone ? [{ phone: u.phone, tariffName: u.packageName || '' }] : []);
      for (const l of lines) {
        const d = normDigits(l.phone);
        if (!d) continue;
        const prep = isPrepaidLine(l);
        if (typeFilter === 'PREPAID' && !prep) continue;
        if (typeFilter === 'POSTPAID' && prep) continue;
        const lineType = prep ? 'Na kartę' : 'Na abonament';
        const userName = u.name || 'Klient';
        const haystack = `${userName} ${l.phone} ${d} ${lineType} ${l.tariffName || ''}`.toLowerCase();
        if (q && !haystack.includes(q)) continue;
        rows.push({ phone: l.phone, digits: d, name: userName, lineType, prep });
      }
    }
    return rows;
  }

  function renderBroadcastPane() {
    const sel = document.getElementById('broadcast-target');
    const subList = document.getElementById('broadcast-subscribers-list');
    if (!sel) return;
    const query = document.getElementById('broadcast-search-input')?.value || '';
    const typeFilter = document.getElementById('broadcast-type-filter')?.value || 'ALL';
    const allRows = buildSubscriberRows('', 'ALL');
    const filteredRows = buildSubscriberRows(query, typeFilter);

    const opts = [
      '<option value="ALL">Wszyscy klienci sieci</option>',
      '<option value="SELECTED">Tylko wybrani abonenci (z listy poniżej)</option>'
    ];
    for (const r of allRows) {
      opts.push(`<option value="${esc(r.digits)}">${esc(r.phone)} (${esc(r.lineType)}) — ${esc(r.name)}</option>`);
    }
    const prevVal = sel.value;
    sel.innerHTML = opts.join('');
    if (prevVal) sel.value = prevVal;

    if (subList) {
      const checkedBefore = new Set(Array.from(subList.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value));
      subList.innerHTML = filteredRows.length
        ? filteredRows.map(r => `
            <label class="flex items-center gap-2 p-2.5 rounded-xl bg-[#0e0e0e] border border-white/10 cursor-pointer">
              <input type="checkbox" value="${esc(r.digits)}" ${checkedBefore.has(r.digits) ? 'checked' : ''} class="accent-white">
              <span class="truncate"><strong class="text-white">${esc(r.phone)}</strong> <span class="text-emerald-300">(${esc(r.lineType)})</span> · ${esc(r.name)}</span>
            </label>
          `).join('')
        : '<div class="text-neutral-500 col-span-full">Brak abonentów spełniających kryteria wyszukiwania.</div>';
    }
  }

  function renderTimedPromosPane() {
    const subList = document.getElementById('timed-promo-subscribers-list');
    const listEl = document.getElementById('admin-timed-promos-list');
    if (subList) {
      const query = document.getElementById('timed-promo-search-input')?.value || '';
      const typeFilter = document.getElementById('timed-promo-type-filter')?.value || 'ALL';
      const rows = buildSubscriberRows(query, typeFilter);
      const checkedBefore = new Set(Array.from(subList.querySelectorAll('input[type="checkbox"]:checked')).map(cb => cb.value));
      subList.innerHTML = rows.length
        ? rows.map(r => `
            <label class="flex items-center gap-2 p-2.5 rounded-xl bg-[#0e0e0e] border border-white/10 cursor-pointer">
              <input type="checkbox" value="${esc(r.digits)}" ${checkedBefore.has(r.digits) ? 'checked' : ''} class="accent-white">
              <span class="truncate"><strong class="text-white">${esc(r.phone)}</strong> <span class="text-emerald-300">(${esc(r.lineType)})</span> · ${esc(r.name)}</span>
            </label>
          `).join('')
        : '<div class="text-neutral-500 col-span-full">Brak abonentów spełniających kryteria.</div>';
    }

    if (!listEl) return;
    purgeExpiredTimedPromotions();
    const promos = getTimedPromotions();
    const now = Date.now();
    if (!promos.length) {
      listEl.innerHTML = '<div class="p-4 rounded-2xl bg-black border border-white/10 text-neutral-400 col-span-full">Brak promocji ograniczonych czasowo.</div>';
      return;
    }
    listEl.innerHTML = promos.map((p, idx) => {
      const active = isTimedPromoActive(p, now);
      const endsMs = parsePromoEndsAtMs(p);
      const endStr = endsMs ? new Date(endsMs).toLocaleString('pl-PL') : '—';
      const remStr = active && endsMs ? formatRemainingDuration(endsMs, now) : 'Wygasła';
      return `
        <div class="p-4 rounded-2xl bg-black border ${active ? 'border-emerald-500/30' : 'border-white/10'} space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-white">${esc(p.title || 'Promocja')}</span>
            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold ${active ? 'bg-emerald-400 text-black' : 'bg-white/10 text-neutral-400'}">${esc(remStr)}</span>
          </div>
          <div class="text-neutral-300">${esc(p.description || '')}</div>
          <div class="text-[11px] text-neutral-400">Zakres: <strong class="text-white">${esc(p.targetScope || 'ALL')}</strong> · Bonus: <strong class="text-emerald-300">${esc(p.rewardValue || 0)} ${esc(p.rewardType || 'GB')}</strong> · Do: ${esc(endStr)}</div>
          <div class="flex items-center gap-2 pt-1">
            ${active ? `<button type="button" data-end-promo="${idx}" class="px-3 py-1 rounded-lg border border-amber-400/40 text-amber-200">Zakończ teraz</button>` : ''}
            <button type="button" data-del-promo="${idx}" class="px-3 py-1 rounded-lg border border-rose-400/40 text-rose-200">Usuń</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-end-promo]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.endPromo);
        const promos = getTimedPromotions();
        const p = promos[idx];
        if (!p) return;
        if (p.bonusApplied) {
          const users = readLs('forest_users_v1', []);
          for (const u of users) {
            if (u && u.role !== 'ADMIN') applyTimedPromoBonusToUser(u, p, -1);
          }
        }
        promos[idx] = { ...p, active: false, bonusApplied: false, endsAtMs: Date.now() };
        setTimedPromotions(promos);
        renderTimedPromosPane();
        renderAccountSummaryWidget();
        syncAccordionLineUsageInDom();
        renderPromotionsTabPanel();
      });
    });

    listEl.querySelectorAll('[data-del-promo]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.delPromo);
        const promos = getTimedPromotions();
        const p = promos[idx];
        if (p && p.active !== false && p.bonusApplied) {
          const users = readLs('forest_users_v1', []);
          for (const u of users) {
            if (u && u.role !== 'ADMIN') applyTimedPromoBonusToUser(u, p, -1);
          }
        }
        promos.splice(idx, 1);
        setTimedPromotions(promos);
        renderTimedPromosPane();
        renderAccountSummaryWidget();
        syncAccordionLineUsageInDom();
        renderPromotionsTabPanel();
      });
    });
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
          deleteFirestoreUserDoc(removed.id);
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
      const user = getSessionUser();
      const firstLine = getUserLines(user)[0];
      const senderDigits = normDigits(firstLine?.phone || '');
      const charge = chargeFromLineOrPackage(senderDigits, { kind: 'attachment', sizeMb, isMms: true, userId: user?.id || null });

      const attachNote = `[Załącznik: ${f.name}, ${sizeMb} MB · rozliczenie: ${charge.sourceLabel}]`;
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
      renderAccountSummaryWidget();
      syncAccordionLineUsageInDom();
      if (typeof window.renderMessagesTab === 'function') window.renderMessagesTab();
    }, true);
  }

  window.ForestMobileExtensions = {
    deleteFirestoreUserDoc,
    getCosts, setCosts, getRegionPrefs, setRegionPrefs,
    getTrashThreads, purgeExpiredTrash, chargeFromLineOrPackage,
    computeAccountSummary, getAdvisors, syncAdvisorsToUsers,
    moveThreadToTrash, replicateConfigDoc, replicateMessageDoc,
    getSpecialSmsRules, setSpecialSmsRules, getCallLogs,
    formatCallSourceLabel, getUserPromotions, setUserPromotions, disableUserPromotion,
    getTimedPromotions, setTimedPromotions, purgeExpiredTimedPromotions, isTimedPromoActive,
    hydrateFromFirestore
  };

  function countActiveConversations(user) {
    const msgs = readLs('forest_messages_v1', []);
    const trash = getTrashThreads();
    const myDigits = new Set(getUserLines(user).map(l => normDigits(l.phone)).filter(Boolean));
    const peers = new Set();
    let hasNet = false;

    for (const m of msgs) {
      if (!m || isMsgInTrash(m, trash)) continue;
      if (m.isNetworkBroadcast || String(m.fromPhone || '').toLowerCase() === 'forest mobile') {
        hasNet = true;
        continue;
      }
      const f = normDigits(m.fromPhone);
      const t = normDigits(m.toPhone);
      const other = myDigits.has(f) ? t : (myDigits.has(t) ? f : (f || t));
      if (other) peers.add(other);
    }
    return peers.size + (hasNet ? 1 : 0);
  }

  function syncConversationsCountInDom() {
    const messagesTab = document.getElementById('tab-messages');
    const user = getSessionUser();
    if (!messagesTab || !user || user.role === 'ADMIN') return;
    const count = countActiveConversations(user);

    let badge = document.getElementById('forest-active-threads-count');
    if (!badge) {
      const header = messagesTab.querySelector('h3, h4') || messagesTab.firstElementChild;
      if (!header) return;
      badge = document.createElement('span');
      badge.id = 'forest-active-threads-count';
      badge.className = 'ml-2 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30';
      header.appendChild(badge);
    }
    badge.textContent = `Konwersacje: ${count}`;

    const threadsList = document.getElementById('threads-list') || document.getElementById('messages-threads-list');
    if (threadsList && count === 0) {
      const emptyNote = threadsList.querySelector('[data-forest-empty-threads]');
      if (!emptyNote) {
        const div = document.createElement('div');
        div.dataset.forestEmptyThreads = '1';
        div.className = 'p-4 rounded-xl bg-black/60 border border-white/10 text-xs text-neutral-400';
        div.textContent = 'Brak aktywnych konwersacji (0).';
        threadsList.appendChild(div);
      }
    } else if (threadsList) {
      threadsList.querySelector('[data-forest-empty-threads]')?.remove();
    }
  }

  function installExtensionsMessagesHook() {
    const baseRender = window.renderMessagesTab;
    if (baseRender && baseRender.__forestExtWrapped) return;
    const wrapped = function () {
      const trash = getTrashThreads();
      const trashedIds = getTrashedMessageIdsSet();
      if (trashedIds.size || trash.some(t => t.isNetwork || t.peerDigits === NETWORK_CHANNEL_ID)) {
        const msgs = readLs('forest_messages_v1', []);
        const filtered = msgs.filter(m => !isMsgInTrash(m, trash));
        if (filtered.length !== msgs.length) {
          writeLs('forest_messages_v1', filtered);
          if (typeof window.__forestReloadMessagesCache === 'function') window.__forestReloadMessagesCache(filtered);
        }
      }
      if (typeof baseRender === 'function') baseRender();
      injectNetworkBroadcastThreadInDom();
      removeTrashedThreadNodesFromDom();
      renderTrashPanel();
      renderSpecialSmsClientBox();
      syncConversationsCountInDom();
    };
    wrapped.__forestExtWrapped = true;
    window.renderMessagesTab = wrapped;
  }

  const boot = () => {
    hydrateFromFirestore();
    purgeExpiredTrash();
    purgeExpiredTimedPromotions();
    syncAdvisorsToUsers();
    injectClientExtensions();
    injectAdminExtensions();
    hookAttachments();
    installExtensionsMessagesHook();
    cleanupDuplicateSummariesInDom();
    renderAccountSummaryWidget();
    syncAccordionLineUsageInDom();
    renderPromotionsTabPanel();
    renderVoiceCallsPanel();
    renderSpecialSmsClientBox();
    renderTrashPanel();
    injectNetworkBroadcastThreadInDom();
    removeTrashedThreadNodesFromDom();
    const peerEl = document.getElementById('active-thread-peer');
    const metaEl = document.getElementById('active-thread-meta');
    const msgsBox = document.getElementById('thread-messages-list');
    if (peerEl) peerEl.textContent = 'Wybierz konwersację';
    if (metaEl) metaEl.textContent = 'Brak wybranej rozmowy';
    if (msgsBox) msgsBox.innerHTML = '';
    syncConversationsCountInDom();
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  setInterval(() => {
    purgeExpiredTimedPromotions();
    installExtensionsMessagesHook();
    cleanupDuplicateSummariesInDom();
    renderAccountSummaryWidget();
    syncAccordionLineUsageInDom();
    renderPromotionsTabPanel();
    injectNetworkBroadcastThreadInDom();
    removeTrashedThreadNodesFromDom();
    syncConversationsCountInDom();
  }, 2500);
})();

(function () {
  const CARRIERS_KEY = 'forest_carriers_v1';
  const DEFAULT_CARRIERS = [];
  const FB_CARRIERS_DOC = 'https://firestore.googleapis.com/v1/projects/plan-lekcji-67743/databases/(default)/documents/forest_config/carriers';

  function loadJson(key, fallback) {
    try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return Array.isArray(v) ? v : fallback; }
    catch (_) { return fallback; }
  }
  function saveJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
    if (key === CARRIERS_KEY && Array.isArray(val) && window.ForestMobileExtensions?.replicateConfigDoc) {
      window.ForestMobileExtensions.replicateConfigDoc('carriers', { items: val });
    }
  }

  function decodeFsVal(v) {
    if (!v || typeof v !== 'object') return null;
    if ('stringValue' in v) return String(v.stringValue);
    if ('booleanValue' in v) return Boolean(v.booleanValue);
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('arrayValue' in v) return (v.arrayValue?.values || []).map(decodeFsVal);
    if ('mapValue' in v) {
      const o = {};
      for (const [k, fv] of Object.entries(v.mapValue?.fields || {})) o[k] = decodeFsVal(fv);
      return o;
    }
    return null;
  }

  async function syncCarriersFromFirestore() {
    try {
      const res = await fetch(FB_CARRIERS_DOC);
      if (!res.ok) return;
      const doc = await res.json();
      const items = decodeFsVal(doc?.fields?.items);
      if (Array.isArray(items)) {
        try { localStorage.setItem(CARRIERS_KEY, JSON.stringify(items)); } catch (_) {}
        if (typeof window.__forestRenderCarriersFromFirestore === 'function') {
          window.__forestRenderCarriersFromFirestore();
        }
      }
    } catch (_) {}
  }

  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    renderInstallButton();
  });

  function renderInstallButton() {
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

  function injectCarriersAdminTab() {
    const adminTabs = document.querySelector('#panel-administratora .flex.flex-wrap.gap-2.p-1\\.5');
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
          <input type="text" id="carrier-name" required placeholder="Nazwa przewoźnika" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <input type="number" step="0.01" min="0" id="carrier-price" value="0" placeholder="Koszt (zł)" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <input type="text" id="carrier-eta" value="1-2 dni robocze" placeholder="Czas dostawy" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
        </div>
        <button type="submit" class="px-6 py-2.5 rounded-full bg-white text-black text-xs font-semibold">Dodaj przewoźnika</button>
      </form>
      <div id="admin-carriers-list" class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs"></div>
    `;
    adminContent.appendChild(pane);

    const renderCarriers = () => {
      window.__forestRenderCarriersFromFirestore = renderCarriers;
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

  function injectCourierSelectInCart() {
    const cartModal = document.getElementById('cart-modal');
    if (!cartModal) return;

    document.querySelectorAll('#forest-courier-wrap').forEach((el) => {
      if (!cartModal.contains(el)) el.remove();
    });

    const carriers = loadJson(CARRIERS_KEY, DEFAULT_CARRIERS);
    const optionsHtml = carriers
      .map(c => `<option value="${c.id}" data-price="${Number(c.price || 0)}">${c.name} (${Number(c.price || 0).toFixed(2)} zł, ${c.eta})</option>`)
      .join('');

    let wrap = document.getElementById('forest-courier-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'forest-courier-wrap';
      wrap.className = 'my-3 p-3 rounded-2xl bg-black/70 border border-white/15 text-xs space-y-1.5';
      wrap.innerHTML = `
        <label for="forest-courier-select" class="block font-semibold text-white">Kurier dla fizycznej karty SIM</label>
        <select id="forest-courier-select" class="w-full px-3 py-2 rounded-xl bg-black border border-white/15 text-white"></select>
      `;

      const anchor =
        cartModal.querySelector('#sim-shipping-fields') ||
        cartModal.querySelector('#cart-summary-box') ||
        cartModal.querySelector('#cart-checkout-form');

      if (anchor && anchor.parentNode) {
        anchor.parentNode.insertBefore(wrap, anchor.nextSibling);
      } else {
        const box = cartModal.querySelector(':scope > div') || cartModal;
        box.appendChild(wrap);
      }
    }

    const selectEl = wrap.querySelector('#forest-courier-select');
    if (selectEl) {
      const prevVal = selectEl.value;
      selectEl.innerHTML = optionsHtml;
      if (prevVal && Array.from(selectEl.options).some(o => o.value === prevVal)) {
        selectEl.value = prevVal;
      }
    }
  }

  function injectSummaryIcons() {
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

  function installCarriersTrashFilter() {
    const baseRender = window.renderMessagesTab;
    if (baseRender && baseRender.__forestCarriersWrapped) return;
    const wrapped = function () {
      if (typeof baseRender === 'function') baseRender();
      const trash = loadJson('forest_trash_threads_v1', loadJson('forest_message_trash_v1', []));
      const trashedPeers = new Set(trash.map(t => String(t.peerDigits || '').replace(/\D+/g, '')).filter(Boolean));
      if (!trashedPeers.size) return;
      document.querySelectorAll('#messages-threads-list [data-peer], #threads-list [data-thread-peer], .message-thread-item').forEach(el => {
        const p = String(el.dataset.peer || el.dataset.threadPeer || el.textContent || '').replace(/\D+/g, '');
        if (Array.from(trashedPeers).some(tp => tp && p.includes(tp))) {
          el.remove();
        }
      });
    };
    wrapped.__forestCarriersWrapped = true;
    window.renderMessagesTab = wrapped;
  }

  const boot = () => {
    syncCarriersFromFirestore();
    renderInstallButton();
    injectCarriersAdminTab();
    injectCourierSelectInCart();
    injectSummaryIcons();
    installCarriersTrashFilter();
    if (typeof window.renderMessagesTab === 'function') window.renderMessagesTab();
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  setInterval(injectSummaryIcons, 2500);
})();

(function () {
  function normalizePhone(val) {
    return String(val || '').replace(/\D+/g, '').replace(/^48(?=\d{9}$)/, '');
  }
  function isValidMobile(val) {
    return /^\d{9}$/.test(normalizePhone(val));
  }
  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function buildManualEmailDraft(req, manualPhone) {
    const type = req?.type || '';
    const to = req?.contactEmail || req?.email || '';
    const oldPhone = req?.currentPhone || req?.phone || '';
    const subject = type === 'SIM_TO_ESIM'
      ? `FOREST Mobile — zatwierdzenie wniosku SIM -> eSIM (${oldPhone || 'numer'})`
      : `FOREST Mobile — wymiana SIM na nowy numer (${manualPhone || 'oczekuje na nadanie'})`;
    const body = type === 'SIM_TO_ESIM'
      ? `Dzień dobry,\n\nTwój wniosek o zmianę karty SIM na eSIM dla numeru ${oldPhone || '-'} został zatwierdzony.\n\nPozdrawiamy,\nFOREST Mobile`
      : `Dzień dobry,\n\nTwój wniosek o rezygnację z numeru ${oldPhone || '-'} i wymianę karty SIM na nowy numer (${manualPhone || '-'}) został zatwierdzony.\n\nPozdrawiamy,\nFOREST Mobile`;
    return {
      to,
      subject,
      body,
      mailto: `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
    };
  }

  function renderAdminSimRequests(requests, handlers) {
    const container = document.getElementById('admin-sim-requests-list');
    if (!container) return;
    const list = Array.isArray(requests) ? requests : [];
    if (!list.length) {
      container.innerHTML = '<div class="text-xs text-neutral-400">Brak wniosków SIM / eSIM.</div>';
      return;
    }
    container.innerHTML = list.map((req) => {
      const id = escapeHtml(req.id || '');
      const type = req.type || 'NEW_NUMBER_SIM_REPLACEMENT';
      const isNewNum = type === 'NEW_NUMBER_SIM_REPLACEMENT';
      const isApproved = req.status === 'APPROVED';
      const draft = buildManualEmailDraft(req, req.assignedPhone || '');
      return `
        <div class="p-4 rounded-2xl bg-black/50 border border-white/10 space-y-3" data-sim-req-id="${id}">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span class="font-semibold text-white">${escapeHtml(isNewNum ? 'Wymiana SIM (rezygnacja → nowy numer)' : 'Zmiana SIM Standard → eSIM')}</span>
            <span class="px-2.5 py-0.5 rounded-full font-bold ${isApproved ? 'bg-emerald-400 text-black' : 'bg-white/10 text-amber-200'}">${escapeHtml(req.status || 'PENDING')}</span>
          </div>
          <div class="text-xs text-neutral-300 space-y-1">
            <div>Klient: <strong>${escapeHtml(req.clientName || req.login || '-')}</strong> (${escapeHtml(req.contactEmail || req.email || 'brak e-maila')})</div>
            <div>Obecny numer: <span class="font-mono text-white">${escapeHtml(req.currentPhone || req.phone || '-')}</span></div>
            ${req.previousPhone ? `<div>Poprzedni numer: <span class="font-mono text-neutral-400">${escapeHtml(req.previousPhone)}</span></div>` : ''}
            ${req.assignedPhone ? `<div>Nadany numer: <span class="font-mono text-emerald-300">${escapeHtml(req.assignedPhone)}</span></div>` : ''}
            <div>E-mail: <strong>${req.emailNotified ? 'Oznaczono jako wysłany' : 'Do ręcznej wysyłki'}</strong></div>
          </div>
          ${isNewNum && !isApproved ? `
            <div class="space-y-1">
              <label class="block text-[11px] text-neutral-300">Numer nadawany ręcznie przez administratora (wymagany, brak automatycznego przydziału)</label>
              <input type="tel" class="admin-manual-phone-input w-full px-3 py-2 rounded-xl bg-[#0e0e0e] border border-white/15 text-xs text-white font-mono"
                     data-req-id="${id}" value="${escapeHtml(req.assignedPhone || '')}" placeholder="np. 501 234 567" required>
            </div>
          ` : ''}
          <div class="flex flex-wrap gap-2">
            ${!isApproved ? `<button type="button" class="admin-approve-sim-btn px-3.5 py-2 rounded-xl bg-white text-black text-xs font-semibold" data-req-id="${id}">Zatwierdź i wykonaj</button>` : ''}
            <button type="button" class="admin-copy-email-btn px-3.5 py-2 rounded-xl border border-white/15 text-xs text-white" data-req-id="${id}">Kopiuj treść e-maila</button>
            <a class="px-3.5 py-2 rounded-xl border border-white/15 text-xs text-neutral-200" href="${escapeHtml(draft.mailto)}">Otwórz pocztę</a>
            <button type="button" class="admin-mark-notified-btn px-3.5 py-2 rounded-xl border border-emerald-500/40 text-xs text-emerald-300" data-req-id="${id}">Oznacz jako wysłano</button>
          </div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('.admin-approve-sim-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const reqId = btn.getAttribute('data-req-id');
        const req = list.find((r) => String(r.id) === String(reqId));
        if (!req) return;
        let assignedPhone = req.currentPhone || req.phone || '';
        if (req.type === 'NEW_NUMBER_SIM_REPLACEMENT') {
          const input = container.querySelector(`.admin-manual-phone-input[data-req-id="${CSS.escape(String(reqId))}"]`);
          const raw = normalizePhone(input ? input.value : '');
          if (!isValidMobile(raw)) {
            if (input) input.focus();
            alert('Wpisz poprawny 9-cyfrowy numer nadawany ręcznie przed zatwierdzeniem.');
            return;
          }
          assignedPhone = raw;
        }
        const updated = {
          ...req,
          status: 'APPROVED',
          approvedAtMs: Date.now(),
          previousPhone: req.currentPhone || req.phone || '',
          assignedPhone,
          cardType: req.type === 'SIM_TO_ESIM' ? 'eSIM' : (req.cardType || 'SIM')
        };
        if (typeof handlers?.onApprove === 'function') handlers.onApprove(updated);
      });
    });

    container.querySelectorAll('.admin-copy-email-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const reqId = btn.getAttribute('data-req-id');
        const req = list.find((r) => String(r.id) === String(reqId));
        if (!req) return;
        const input = container.querySelector(`.admin-manual-phone-input[data-req-id="${CSS.escape(String(reqId))}"]`);
        const draft = buildManualEmailDraft(req, input ? normalizePhone(input.value) : (req.assignedPhone || ''));
        const payload = `Do: ${draft.to}\nTemat: ${draft.subject}\n\n${draft.body}`;
        try {
          await navigator.clipboard.writeText(payload);
          alert('Skopiowano treść e-maila.');
        } catch {
          prompt('Skopiuj treść e-maila:', payload);
        }
      });
    });

    container.querySelectorAll('.admin-mark-notified-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const reqId = btn.getAttribute('data-req-id');
        if (typeof handlers?.onMarkNotified === 'function') {
          handlers.onMarkNotified(reqId, { emailNotified: true, emailNotifiedAt: new Date().toISOString() });
        }
      });
    });
  }

  window.ForestAdminSimRequests = {
    renderAdminSimRequests,
    buildManualEmailDraft,
    normalizePhone,
    isValidMobile
  };
})();

(function () {
  const SIM_REQ_KEY = 'forest_sim_requests_v1';
  const FB_BASE = 'https://firestore.googleapis.com/v1/projects/plan-lekcji-67743/databases/(default)/documents';

  function readLs(key, fallback) {
    try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v ?? fallback; } catch (_) { return fallback; }
  }
  function writeLs(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
  }
  function normPhone(val) {
    return String(val || '').replace(/\D+/g, '').replace(/^48(?=\d{9}$)/, '');
  }
  function isValidMobile(val) {
    return /^\d{9}$/.test(normPhone(val));
  }
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }
  function toFsVal(val) {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
    if (typeof val === 'string') return { stringValue: val };
    if (Array.isArray(val)) return { arrayValue: { values: val.map(toFsVal) } };
    if (typeof val === 'object') {
      const fields = {};
      for (const [k, v] of Object.entries(val)) if (v !== undefined) fields[k] = toFsVal(v);
      return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
  }
  async function replicateSimRequest(req) {
    if (!req || !req.id) return;
    try {
      const fields = {};
      for (const [k, v] of Object.entries(req)) if (v !== undefined) fields[k] = toFsVal(v);
      await fetch(`${FB_BASE}/forest_sim_requests/${encodeURIComponent(String(req.id))}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields })
      });
    } catch (_) {}
  }
  function fromFsVal(v) {
    if (!v || typeof v !== 'object') return null;
    if ('nullValue' in v) return null;
    if ('booleanValue' in v) return Boolean(v.booleanValue);
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('stringValue' in v) return String(v.stringValue);
    if ('arrayValue' in v) return (v.arrayValue?.values || []).map(fromFsVal);
    if ('mapValue' in v) {
      const o = {};
      for (const [k, fv] of Object.entries(v.mapValue?.fields || {})) o[k] = fromFsVal(fv);
      return o;
    }
    return null;
  }
  async function hydrateSimRequests() {
    try {
      const res = await fetch(`${FB_BASE}/forest_sim_requests?pageSize=200`);
      if (!res.ok) return;
      const json = await res.json();
      const docs = Array.isArray(json?.documents) ? json.documents : [];
      const cloud = docs.map(d => {
        const id = String(d.name || '').split('/').pop();
        const fields = d.fields || {};
        const obj = { id };
        for (const [k, fv] of Object.entries(fields)) obj[k] = fromFsVal(fv);
        return obj;
      });
      const local = readLs(SIM_REQ_KEY, []);
      const map = new Map();
      for (const r of [...local, ...cloud]) if (r && r.id) map.set(String(r.id), r);
      const merged = Array.from(map.values()).sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));
      writeLs(SIM_REQ_KEY, merged);
      renderClientSimRequestsPanel();
      renderAdminSimRequestsWrapper();
    } catch (_) {}
  }
  function getSessionUser() {
    try {
      const raw = localStorage.getItem('forest_session_v1');
      const sess = raw ? JSON.parse(raw) : null;
      const uid = sess?.userId || sess?.id;
      if (!uid) return null;
      const users = readLs('forest_users_v1', []);
      return users.find(u => String(u.id) === String(uid)) || null;
    } catch (_) { return null; }
  }
  function getUserLines(user) {
    if (!user) return [];
    if (Array.isArray(user.simLines) && user.simLines.length) return user.simLines;
    if (Array.isArray(user.assignedNumbers) && user.assignedNumbers.length) {
      return user.assignedNumbers.map(p => ({ phone: p, tariffName: user.packageName || '', cardType: user.cardType || 'SIM' }));
    }
    return user.phone ? [{ phone: user.phone, tariffName: user.packageName || '', cardType: user.cardType || 'SIM' }] : [];
  }
  function getSimRequests() {
    const arr = readLs(SIM_REQ_KEY, []);
    return Array.isArray(arr) ? arr : [];
  }
  function setSimRequests(arr) {
    writeLs(SIM_REQ_KEY, arr);
  }
  function buildManualEmailDraft(req, manualPhone) {
    const type = req?.type || '';
    const to = req?.contactEmail || req?.email || '';
    const oldPhone = req?.currentPhone || req?.phone || '';
    const subject = type === 'SIM_TO_ESIM'
      ? `FOREST Mobile — zatwierdzenie wniosku SIM -> eSIM (${oldPhone || 'numer'})`
      : `FOREST Mobile — wymiana SIM na nowy numer (${manualPhone || 'oczekuje na nadanie'})`;
    const body = type === 'SIM_TO_ESIM'
      ? `Dzień dobry,\n\nTwój wniosek o zmianę karty SIM na eSIM dla numeru ${oldPhone || '-'} został zatwierdzony.\n\nPozdrawiamy,\nFOREST Mobile`
      : `Dzień dobry,\n\nTwój wniosek o rezygnację z numeru ${oldPhone || '-'} i wymianę karty SIM na nowy numer (${manualPhone || '-'}) został zatwierdzony.\n\nPozdrawiamy,\nFOREST Mobile`;
    return {
      to,
      subject,
      body,
      mailto: `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
    };
  }
  function applyApprovalToUserLine(req) {
    const users = readLs('forest_users_v1', []);
    const uIdx = users.findIndex(u => String(u.id) === String(req.userId) || (req.email && String(u.email || '').toLowerCase() === String(req.email).toLowerCase()));
    if (uIdx < 0) return;
    const u = users[uIdx];
    const lines = Array.isArray(u.simLines) ? [...u.simLines] : [];
    const oldDigits = normPhone(req.currentPhone || req.previousPhone || '');
    const lIdx = lines.findIndex(l => normPhone(l.phone) === oldDigits);
    if (lIdx >= 0) {
      if (req.type === 'SIM_TO_ESIM') {
        lines[lIdx] = { ...lines[lIdx], cardType: 'eSIM' };
      } else if (req.type === 'NEW_NUMBER_SIM_REPLACEMENT' && isValidMobile(req.assignedPhone)) {
        lines[lIdx] = {
          ...lines[lIdx],
          previousPhone: lines[lIdx].phone,
          resignedFromPhone: lines[lIdx].phone,
          phone: normPhone(req.assignedPhone),
          cardType: req.cardType || 'SIM',
          usage: { smsSent: 0, rcsDataMb: 0, minutesUsed: 0 }
        };
      }
      users[uIdx] = {
        ...u,
        simLines: lines,
        assignedNumbers: lines.map(l => l.phone),
        phone: (req.type === 'NEW_NUMBER_SIM_REPLACEMENT' && normPhone(u.phone) === oldDigits && isValidMobile(req.assignedPhone)) ? normPhone(req.assignedPhone) : u.phone,
        phoneDigits: (req.type === 'NEW_NUMBER_SIM_REPLACEMENT' && normPhone(u.phone) === oldDigits && isValidMobile(req.assignedPhone)) ? normPhone(req.assignedPhone) : u.phoneDigits
      };
      writeLs('forest_users_v1', users);
      try {
        fetch(`${FB_BASE}/forest_users/${encodeURIComponent(String(users[uIdx].id))}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fields: {
              id: { stringValue: String(users[uIdx].id) },
              email: { stringValue: String(users[uIdx].email || '') },
              role: { stringValue: String(users[uIdx].role || 'CLIENT') },
              phone: { stringValue: String(users[uIdx].phone || '') },
              phoneDigits: { stringValue: String(users[uIdx].phoneDigits || '') },
              simLinesJson: { stringValue: JSON.stringify(lines) },
              updatedAt: { integerValue: String(Date.now()) }
            }
          })
        }).catch(() => {});
      } catch (_) {}
    }
  }
  function renderClientSimRequestsPanel() {
    const user = getSessionUser();
    if (!user || user.role === 'ADMIN') return;
    const host = document.getElementById('forest-client-sim-actions-card') || document.getElementById('tab-services');
    if (!host) return;
    const lines = getUserLines(user);
    const myReqs = getSimRequests().filter(r => String(r.userId) === String(user.id));

    let box = document.getElementById('forest-client-sim-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'forest-client-sim-box';
      box.className = 'forest-card rounded-3xl p-6 space-y-4';
      host.appendChild(box);
    }

    const lineOpts = lines.map(l => `<option value="${esc(l.phone)}">${esc(l.phone)} (${esc(l.cardType || 'SIM')} · ${esc(l.tariffName || 'Taryfa')})</option>`).join('');
    box.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-lg font-bold text-white flex items-center gap-2"><span class="material-symbols-rounded text-[20px] text-emerald-300">sim_card</span>Wymiana karty SIM i zmiana SIM → eSIM</h3>
          <p class="text-xs text-neutral-400 mt-0.5">Złóż wniosek o rezygnację z obecnego numeru i wymianę na nowy (numer nadaje ręcznie administrator) lub zmień kartę SIM na eSIM.</p>
        </div>
        <span class="text-xs text-neutral-400">E-mail kontaktowy: <strong class="text-white">${esc(user.email || 'brak')}</strong></span>
      </div>
      <form id="client-sim-request-form" class="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <select id="client-sim-req-type" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <option value="NEW_NUMBER_SIM_REPLACEMENT">Wymiana SIM (rezygnacja z numeru → nowy numer)</option>
          <option value="SIM_TO_ESIM">Zmień SIM Standard na eSIM</option>
        </select>
        <select id="client-sim-req-phone" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          ${lineOpts || '<option value="">Brak numeru</option>'}
        </select>
        <button type="submit" class="px-6 py-3 rounded-full bg-white text-black font-semibold hover:bg-neutral-200">Wyślij wniosek do administratora</button>
      </form>
      <div id="client-sim-req-feedback" class="hidden text-xs text-emerald-300"></div>
      <div class="space-y-2">
        <div class="text-xs font-semibold text-neutral-300">Twoje wnioski SIM / eSIM</div>
        ${myReqs.length ? myReqs.map(r => `
          <div class="p-3.5 rounded-2xl bg-black border border-white/15 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <strong class="text-white">${esc(r.type === 'SIM_TO_ESIM' ? 'Zmiana SIM → eSIM' : 'Wymiana SIM (rezygnacja → nowy numer)')}</strong>
              <div class="text-neutral-400">Obecny/poprzedni: <span class="font-mono text-white">${esc(r.currentPhone || r.previousPhone || '-')}</span>${r.assignedPhone ? ` · Nowy numer: <span class="font-mono text-emerald-300">${esc(r.assignedPhone)}</span>` : ' · Nowy numer: <span class="text-amber-200">nadaje administrator</span>'}</div>
            </div>
            <span class="px-2.5 py-1 rounded-full font-bold ${r.status === 'APPROVED' ? 'bg-emerald-400 text-black' : 'bg-white/10 text-amber-200'}">${esc(r.status || 'PENDING')}</span>
          </div>
        `).join('') : '<div class="text-xs text-neutral-500">Brak złożonych wniosków SIM / eSIM.</div>'}
      </div>
    `;

    document.getElementById('client-sim-request-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const type = document.getElementById('client-sim-req-type')?.value || 'NEW_NUMBER_SIM_REPLACEMENT';
      const currentPhone = document.getElementById('client-sim-req-phone')?.value || '';
      if (!currentPhone) return;
      const req = {
        id: `simreq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        userId: user.id,
        clientName: user.name || 'Klient',
        login: user.login || '',
        email: user.email || '',
        contactEmail: user.email || '',
        type,
        currentPhone,
        previousPhone: currentPhone,
        assignedPhone: '',
        cardType: type === 'SIM_TO_ESIM' ? 'eSIM' : 'SIM',
        status: 'PENDING',
        emailNotified: false,
        createdAtMs: Date.now()
      };
      const all = getSimRequests();
      all.unshift(req);
      setSimRequests(all);
      replicateSimRequest(req);
      renderClientSimRequestsPanel();
      renderAdminSimRequestsWrapper();
      const fb = document.getElementById('client-sim-req-feedback');
      if (fb) {
        fb.textContent = 'Wniosek został wysłany do administratora. Po zatwierdzeniu otrzymasz powiadomienie e-mail.';
        fb.classList.remove('hidden');
      }
    });
  }

  function renderAdminSimRequestsWrapper() {
    if (typeof window.ForestAdminSimRequests?.renderAdminSimRequests !== 'function') return;
    const list = getSimRequests();
    window.ForestAdminSimRequests.renderAdminSimRequests(list, {
      onApprove: (updated) => {
        if (updated.type === 'NEW_NUMBER_SIM_REPLACEMENT' && !isValidMobile(updated.assignedPhone)) {
          alert('Numer przy wymianie SIM musi zostać wpisany ręcznie przez administratora.');
          return;
        }
        const all = getSimRequests().map(r => String(r.id) === String(updated.id) ? updated : r);
        setSimRequests(all);
        applyApprovalToUserLine(updated);
        sendApprovalNetworkNotice(updated);
        replicateSimRequest(updated);
        renderAdminSimRequestsWrapper();
        renderClientSimRequestsPanel();
        if (typeof window.renderPortal === 'function') window.renderPortal();
      },
      onMarkNotified: (reqId, patch) => {
        const all = getSimRequests().map(r => String(r.id) === String(reqId) ? { ...r, ...patch } : r);
        setSimRequests(all);
        const found = all.find(r => String(r.id) === String(reqId));
        if (found) replicateSimRequest(found);
        renderAdminSimRequestsWrapper();
      }
    });
  }

  function sendApprovalNetworkNotice(req) {
    try {
      const msgs = JSON.parse(localStorage.getItem('forest_messages_v1') || '[]');
      const isEsim = req.type === 'SIM_TO_ESIM';
      const text = isEsim
        ? `[FOREST Mobile] Twój wniosek o zmianę karty SIM na eSIM dla numeru ${req.currentPhone || req.previousPhone || '-'} został zatwierdzony.`
        : `[FOREST Mobile] Rezygnacja z numeru ${req.previousPhone || req.currentPhone || '-'} została zatwierdzona. Nadano nowy numer: ${req.assignedPhone || '-'}.`;
      const record = {
        id: `sim_notice_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        fromPhone: 'FOREST Mobile',
        senderName: 'FOREST Mobile',
        toPhone: req.assignedPhone || req.currentPhone || '',
        text,
        isRcs: false,
        isNetworkBroadcast: true,
        createdAtMs: Date.now()
      };
      msgs.push(record);
      localStorage.setItem('forest_messages_v1', JSON.stringify(msgs));
      if (window.ForestMobileExtensions?.replicateMessageDoc) {
        window.ForestMobileExtensions.replicateMessageDoc(record);
      }
      if (typeof window.__forestReloadMessagesCache === 'function') {
        window.__forestReloadMessagesCache(msgs);
      }
    } catch (_) {}
  }

  window.ForestSimRequestsExtension = {
    getSimRequests,
    setSimRequests,
    renderClientSimRequestsPanel,
    renderAdminSimRequestsWrapper,
    hydrateSimRequests,
    buildManualEmailDraft,
    normPhone,
    isValidMobile
  };

  const bootSim = () => {
    hydrateSimRequests();
    renderClientSimRequestsPanel();
    renderAdminSimRequestsWrapper();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootSim);
  else bootSim();
  setInterval(() => {
    renderClientSimRequestsPanel();
    renderAdminSimRequestsWrapper();
  }, 3000);
})();

// === FOREST_SIM_ESIM_CLIENT_FIX_V2 ===
(function () {
  const SIM_REQ_KEY = 'forest_sim_requests_v1';
  const FB_BASE = 'https://firestore.googleapis.com/v1/projects/plan-lekcji-67743/databases/(default)/documents';

  function readLs(key, fallback) {
    try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v ?? fallback; } catch (_) { return fallback; }
  }
  function writeLs(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
  }
  function normPhone(val) {
    return String(val || '').replace(/\D+/g, '').replace(/^48(?=\d{9}$)/, '');
  }
  function isValidMobile(val) {
    return /^\d{9}$/.test(normPhone(val));
  }
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }
  function getSessionUser() {
    try {
      const rawLs = localStorage.getItem('forest_session_v1');
      let sess = rawLs ? JSON.parse(rawLs) : null;
      if (!sess) {
        const c = document.cookie.split('; ').find(p => p.startsWith('forest_session_v1='));
        if (c) sess = JSON.parse(decodeURIComponent(c.split('=')[1]));
      }
      const uid = sess?.userId || sess?.id;
      if (!uid) return null;
      const users = readLs('forest_users_v1', []);
      return users.find(u => String(u.id) === String(uid)) || null;
    } catch (_) { return null; }
  }
  function getUserLines(user) {
    if (!user) return [];
    if (Array.isArray(user.simLines) && user.simLines.length) return user.simLines;
    if (Array.isArray(user.assignedNumbers) && user.assignedNumbers.length) {
      return user.assignedNumbers.map(p => ({ phone: p, tariffName: user.packageName || '', cardType: user.cardType || 'SIM' }));
    }
    return user.phone ? [{ phone: user.phone, tariffName: user.packageName || '', cardType: user.cardType || 'SIM' }] : [];
  }
  function getSimRequests() {
    const arr = readLs(SIM_REQ_KEY, []);
    return Array.isArray(arr) ? arr : [];
  }
  function setSimRequests(arr) {
    writeLs(SIM_REQ_KEY, arr);
  }
  function toFsVal(val) {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
    if (typeof val === 'string') return { stringValue: val };
    if (Array.isArray(val)) return { arrayValue: { values: val.map(toFsVal) } };
    if (typeof val === 'object') {
      const fields = {};
      for (const [k, v] of Object.entries(val)) if (v !== undefined) fields[k] = toFsVal(v);
      return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
  }
  async function replicateSimRequest(req) {
    if (!req || !req.id) return;
    try {
      const fields = {};
      for (const [k, v] of Object.entries(req)) if (v !== undefined) fields[k] = toFsVal(v);
      await fetch(`${FB_BASE}/forest_sim_requests/${encodeURIComponent(String(req.id))}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields })
      });
    } catch (_) {}
  }
  function sendApprovalNotice(req) {
    try {
      const msgs = readLs('forest_messages_v1', []);
      const isEsim = req.type === 'SIM_TO_ESIM';
      const text = isEsim
        ? `[FOREST Mobile] Twój wniosek o zmianę karty SIM na eSIM dla numeru ${req.currentPhone || req.previousPhone || '-'} został zatwierdzony.`
        : `[FOREST Mobile] Rezygnacja z numeru ${req.previousPhone || req.currentPhone || '-'} została zatwierdzona. Nadano nowy numer: ${req.assignedPhone || '-'}.`;
      const record = {
        id: `sim_notice_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        fromPhone: 'FOREST Mobile',
        senderName: 'FOREST Mobile',
        toPhone: req.assignedPhone || req.currentPhone || '',
        text,
        isRcs: false,
        isNetworkBroadcast: true,
        createdAtMs: Date.now()
      };
      msgs.push(record);
      writeLs('forest_messages_v1', msgs);
      if (window.ForestMobileExtensions?.replicateMessageDoc) {
        window.ForestMobileExtensions.replicateMessageDoc(record);
      }
      if (typeof window.__forestReloadMessagesCache === 'function') {
        window.__forestReloadMessagesCache(msgs);
      }
    } catch (_) {}
  }
  function applyApprovalToUser(req) {
    const users = readLs('forest_users_v1', []);
    const uIdx = users.findIndex(u => String(u.id) === String(req.userId) || (req.email && String(u.email || '').toLowerCase() === String(req.email).toLowerCase()));
    if (uIdx < 0) return;
    const u = users[uIdx];
    const lines = Array.isArray(u.simLines) ? [...u.simLines] : [];
    const oldDigits = normPhone(req.currentPhone || req.previousPhone || '');
    const lIdx = lines.findIndex(l => normPhone(l.phone) === oldDigits);
    if (lIdx >= 0) {
      if (req.type === 'SIM_TO_ESIM') {
        lines[lIdx] = { ...lines[lIdx], cardType: 'eSIM' };
      } else if (req.type === 'NEW_NUMBER_SIM_REPLACEMENT' && isValidMobile(req.assignedPhone)) {
        lines[lIdx] = {
          ...lines[lIdx],
          previousPhone: lines[lIdx].phone,
          resignedFromPhone: lines[lIdx].phone,
          phone: normPhone(req.assignedPhone),
          cardType: req.cardType || 'SIM',
          usage: { smsSent: 0, rcsDataMb: 0, minutesUsed: 0 }
        };
      }
      const updatedUser = {
        ...u,
        simLines: lines,
        assignedNumbers: lines.map(l => l.phone),
        phone: (req.type === 'NEW_NUMBER_SIM_REPLACEMENT' && normPhone(u.phone) === oldDigits && isValidMobile(req.assignedPhone)) ? normPhone(req.assignedPhone) : u.phone,
        phoneDigits: (req.type === 'NEW_NUMBER_SIM_REPLACEMENT' && normPhone(u.phone) === oldDigits && isValidMobile(req.assignedPhone)) ? normPhone(req.assignedPhone) : u.phoneDigits
      };
      users[uIdx] = updatedUser;
      writeLs('forest_users_v1', users);
      try {
        fetch(`${FB_BASE}/forest_users/${encodeURIComponent(String(updatedUser.id))}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fields: {
              id: { stringValue: String(updatedUser.id) },
              email: { stringValue: String(updatedUser.email || '') },
              role: { stringValue: String(updatedUser.role || 'CLIENT') },
              phone: { stringValue: String(updatedUser.phone || '') },
              phoneDigits: { stringValue: String(updatedUser.phoneDigits || '') },
              simLinesJson: { stringValue: JSON.stringify(lines) },
              updatedAt: { integerValue: String(Date.now()) }
            }
          })
        }).catch(() => {});
      } catch (_) {}
    }
  }

  function ensureClientSimPanelMounted() {
    const user = getSessionUser();
    if (!user || user.role === 'ADMIN') return;
    const servicesPane = document.getElementById('tab-services');
    const actionsCard = document.getElementById('forest-client-sim-actions-card');
    const host = servicesPane || actionsCard;
    if (!host) return;

    let box = document.getElementById('forest-client-sim-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'forest-client-sim-box';
      box.className = 'forest-card rounded-3xl p-6 space-y-4 mt-4';
      host.appendChild(box);
    } else if (servicesPane && !servicesPane.contains(box)) {
      servicesPane.appendChild(box);
    }

    const lines = getUserLines(user);
    const myReqs = getSimRequests().filter(r => String(r.userId) === String(user.id));
    const prevPhone = document.getElementById('client-sim-req-phone')?.value || '';
    const prevType = document.getElementById('client-sim-req-type')?.value || 'NEW_NUMBER_SIM_REPLACEMENT';

    const lineOpts = lines.map(l => `<option value="${esc(l.phone)}">${esc(l.phone)} (${esc(l.cardType || 'SIM')} · ${esc(l.tariffName || 'Taryfa')})</option>`).join('');
    box.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-lg font-bold text-white flex items-center gap-2"><span class="material-symbols-rounded text-[20px] text-emerald-300">sim_card</span>Wymiana karty SIM i zmiana SIM → eSIM</h3>
          <p class="text-xs text-neutral-400 mt-0.5">Złóż wniosek o rezygnację z obecnego numeru i wymianę na nowy (numer nadaje ręcznie administrator) lub zmień kartę SIM na eSIM.</p>
        </div>
        <span class="text-xs text-neutral-400">E-mail kontaktowy: <strong class="text-white">${esc(user.email || 'brak')}</strong></span>
      </div>
      <form id="client-sim-request-form" class="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <select id="client-sim-req-type" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          <option value="NEW_NUMBER_SIM_REPLACEMENT" ${prevType === 'NEW_NUMBER_SIM_REPLACEMENT' ? 'selected' : ''}>Wymiana SIM (rezygnacja z numeru → nowy numer)</option>
          <option value="SIM_TO_ESIM" ${prevType === 'SIM_TO_ESIM' ? 'selected' : ''}>Zmień SIM Standard na eSIM</option>
        </select>
        <select id="client-sim-req-phone" class="px-3.5 py-3 rounded-xl bg-black border border-white/15 text-white">
          ${lineOpts || '<option value="">Brak numeru</option>'}
        </select>
        <button type="submit" class="px-6 py-3 rounded-full bg-white text-black font-semibold hover:bg-neutral-200">Wyślij wniosek do administratora</button>
      </form>
      <div id="client-sim-req-feedback" class="hidden text-xs text-emerald-300"></div>
      <div class="space-y-2">
        <div class="text-xs font-semibold text-neutral-300">Twoje wnioski SIM / eSIM</div>
        ${myReqs.length ? myReqs.map(r => `
          <div class="p-3.5 rounded-2xl bg-black border border-white/15 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <strong class="text-white">${esc(r.type === 'SIM_TO_ESIM' ? 'Zmiana SIM → eSIM' : 'Wymiana SIM (rezygnacja → nowy numer)')}</strong>
              <div class="text-neutral-400">Obecny/poprzedni: <span class="font-mono text-white">${esc(r.currentPhone || r.previousPhone || '-')}</span>${r.assignedPhone ? ` · Nowy numer: <span class="font-mono text-emerald-300">${esc(r.assignedPhone)}</span>` : ' · Nowy numer: <span class="text-amber-200">nadaje administrator</span>'}</div>
            </div>
            <span class="px-2.5 py-1 rounded-full font-bold ${r.status === 'APPROVED' ? 'bg-emerald-400 text-black' : 'bg-white/10 text-amber-200'}">${esc(r.status || 'PENDING')}</span>
          </div>
        `).join('') : '<div class="text-xs text-neutral-500">Brak złożonych wniosków SIM / eSIM.</div>'}
      </div>
    `;

    const selPhone = document.getElementById('client-sim-req-phone');
    if (selPhone && prevPhone && Array.from(selPhone.options).some(o => o.value === prevPhone)) {
      selPhone.value = prevPhone;
    }

    const form = document.getElementById('client-sim-request-form');
    if (form && !form.dataset.bound) {
      form.dataset.bound = '1';
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const curUser = getSessionUser();
        if (!curUser || curUser.role === 'ADMIN') return;
        const type = document.getElementById('client-sim-req-type')?.value || 'NEW_NUMBER_SIM_REPLACEMENT';
        const currentPhone = document.getElementById('client-sim-req-phone')?.value || '';
        if (!currentPhone) return;
        const req = {
          id: `simreq_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          userId: curUser.id,
          clientName: curUser.name || 'Klient',
          login: curUser.login || '',
          email: curUser.email || '',
          contactEmail: curUser.email || '',
          type,
          currentPhone,
          previousPhone: currentPhone,
          assignedPhone: '',
          cardType: type === 'SIM_TO_ESIM' ? 'eSIM' : 'SIM',
          status: 'PENDING',
          emailNotified: false,
          createdAtMs: Date.now()
        };
        const all = getSimRequests();
        all.unshift(req);
        setSimRequests(all);
        replicateSimRequest(req);
        ensureClientSimPanelMounted();
        if (window.ForestSimRequestsExtension?.renderAdminSimRequestsWrapper) {
          window.ForestSimRequestsExtension.renderAdminSimRequestsWrapper();
        }
        const fb = document.getElementById('client-sim-req-feedback');
        if (fb) {
          fb.textContent = 'Wniosek został wysłany do administratora. Numer przy wymianie SIM nadaje ręcznie administrator.';
          fb.classList.remove('hidden');
        }
      });
    }
  }

  // Expose helper & wrap hooks
  if (window.ForestSimRequestsExtension) {
    window.ForestSimRequestsExtension.renderClientSimRequestsPanel = ensureClientSimPanelMounted;
    window.ForestSimRequestsExtension.applyApprovalToUserLine = applyApprovalToUser;
    window.ForestSimRequestsExtension.sendApprovalNetworkNotice = sendApprovalNotice;
  }

  const runMount = () => {
    ensureClientSimPanelMounted();
    if (window.ForestSimRequestsExtension?.renderAdminSimRequestsWrapper) {
      window.ForestSimRequestsExtension.renderAdminSimRequestsWrapper();
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', runMount);
  else runMount();
  setInterval(runMount, 1500);
})();
