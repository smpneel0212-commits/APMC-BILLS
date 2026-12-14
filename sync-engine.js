/* ==========================================================================
   GTCO Unified Cross-Device Sync & Backup Engine
   Shared across GTCO Stock Tracker & APMC Billing Portal (Pure Client-Side)
   Supports:
     1. One-Tap Combined JSON Backup, Web Share & Smart Restore (Zero Setup)
     2. Live Cloud Auto-Sync via Firebase Realtime DB REST or Supabase REST
     3. One-Click "Copy Mobile Setup Link" (#gtco_sync=...) for Phone Setup
   ========================================================================== */
(() => {
  'use strict';

  const STOCK_KEY = 'gtco_stock_tracker_v6';
  const BILLS_KEY = 'apmc_billing_portal_v1';
  const CFG_KEY = 'gtco_cloud_sync_cfg_v1';
  const META_KEY = 'gtco_sync_meta_v1';

  const LIVE_FIREBASE_URL = 'https://gtco-patil-sync-default-rtdb.asia-southeast1.firebasedatabase.app';
  const IS_LOCAL_HOST = typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1|file:)$/i.test(window.location.hostname || window.location.protocol || '');

  const DEFAULT_CFG = {
    provider: 'firebase',
    endpoint: LIVE_FIREBASE_URL,
    apiKey: '',
    roomId: 'gtco-patil-main',
    deviceName: '',
    autoSync: true,
    enabled: !IS_LOCAL_HOST
  };

  let syncTimer = null;
  let pushDebounceTimer = null;
  let isSyncing = false;
  let hostOptions = {
    appName: 'apmc', // 'gtco' | 'apmc'
    onRemoteDataApplied: null,
    onStatusChange: null,
    onToast: null
  };

  function safeParse(raw, fallback = null) {
    if (!raw || typeof raw !== 'string') return fallback;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function readCfg() {
    const parsed = safeParse(localStorage.getItem(CFG_KEY), null);
    const cfg = { ...DEFAULT_CFG, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    if (!cfg.endpoint) {
      cfg.endpoint = LIVE_FIREBASE_URL;
      if (!IS_LOCAL_HOST && parsed && parsed.enabled === false && !parsed.endpoint) {
        cfg.enabled = true;
      }
    }
    if (!cfg.deviceName) {
      const isMob = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
      cfg.deviceName = isMob ? 'Mobile Phone' : 'Shop PC';
    }
    return cfg;
  }

  function saveCfg(nextCfg) {
    const merged = { ...readCfg(), ...nextCfg };
    localStorage.setItem(CFG_KEY, JSON.stringify(merged));
    emitStatus();
    scheduleAutoPoll();
    return merged;
  }

  function readMeta() {
    const parsed = safeParse(localStorage.getItem(META_KEY), {});
    return {
      gtcoUpdatedAt: Number(parsed && parsed.gtcoUpdatedAt) || 0,
      apmcUpdatedAt: Number(parsed && parsed.apmcUpdatedAt) || 0,
      lastCloudSyncAt: (parsed && parsed.lastCloudSyncAt) || '',
      lastError: (parsed && parsed.lastError) || '',
      lastSyncedBy: (parsed && parsed.lastSyncedBy) || ''
    };
  }

  function saveMeta(patch) {
    const next = { ...readMeta(), ...patch };
    try {
      localStorage.setItem(META_KEY, JSON.stringify(next));
    } catch (e) { /* ignore */ }
    return next;
  }

  function hasMeaningfulGtcoData(data) {
    if (!data || typeof data !== 'object') return false;
    return (Array.isArray(data.inwardLots) && data.inwardLots.length > 0) ||
      (Array.isArray(data.shopStockLots) && data.shopStockLots.length > 0) ||
      (Array.isArray(data.sales) && data.sales.length > 0) ||
      (Array.isArray(data.outwardDispatches) && data.outwardDispatches.length > 0) ||
      (Array.isArray(data.stockTransfers) && data.stockTransfers.length > 0);
  }

  function hasMeaningfulApmcData(data) {
    if (!data || typeof data !== 'object') return false;
    return Array.isArray(data.bills) && data.bills.length > 0;
  }

  function notifyToast(msg, isError = false) {
    if (typeof hostOptions.onToast === 'function') {
      hostOptions.onToast(msg, isError);
    }
  }

  function getStatusSummary() {
    const cfg = readCfg();
    const meta = readMeta();
    const configured = Boolean(cfg.enabled && cfg.endpoint && cfg.roomId);
    return {
      configured,
      autoSync: Boolean(cfg.autoSync),
      isSyncing,
      provider: cfg.provider,
      roomId: cfg.roomId,
      lastCloudSyncAt: meta.lastCloudSyncAt,
      lastError: meta.lastError,
      lastSyncedBy: meta.lastSyncedBy
    };
  }

  function emitStatus() {
    if (typeof hostOptions.onStatusChange === 'function') {
      hostOptions.onStatusChange(getStatusSummary());
    }
  }

  /* ----------------------------------------------------------------------
     1. Combined Local JSON Backup, Web Share & Smart Restore (Zero Setup)
     ---------------------------------------------------------------------- */
  function buildCombinedBackupObject() {
    const gtco = safeParse(localStorage.getItem(STOCK_KEY), null);
    const apmc = safeParse(localStorage.getItem(BILLS_KEY), null);
    const cfg = readCfg();
    return {
      app: 'gtco-apmc-unified-backup',
      version: 1,
      exportedAt: new Date().toISOString(),
      exportedFromDevice: cfg.deviceName || 'Device',
      gtco_stock_tracker_v6: gtco,
      apmc_billing_portal_v1: apmc
    };
  }

  function getBackupCounts() {
    const obj = buildCombinedBackupObject();
    const g = obj.gtco_stock_tracker_v6 || {};
    const a = obj.apmc_billing_portal_v1 || {};
    return {
      lots: Array.isArray(g.inwardLots) ? g.inwardLots.length : 0,
      shopLots: Array.isArray(g.shopStockLots) ? g.shopStockLots.length : 0,
      sales: Array.isArray(g.sales) ? g.sales.length : 0,
      bills: Array.isArray(a.bills) ? a.bills.length : 0
    };
  }

  function downloadCombinedBackup() {
    const obj = buildCombinedBackupObject();
    const counts = getBackupCounts();
    const jsonStr = JSON.stringify(obj, null, 2);
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `GTCO_APMC_Backup_${dateStr}.json`;
    const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notifyToast(`Backup saved (${counts.lots} lot(s), ${counts.bills} bill(s)).`);
    return { filename, counts };
  }

  async function shareCombinedBackup() {
    const obj = buildCombinedBackupObject();
    const counts = getBackupCounts();
    const jsonStr = JSON.stringify(obj, null, 2);
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = `GTCO_APMC_Backup_${dateStr}.json`;

    if (typeof navigator !== 'undefined' && navigator.share && typeof File !== 'undefined') {
      try {
        const file = new File([jsonStr], filename, { type: 'application/json' });
        if (!navigator.canShare || navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: 'GTCO & APMC Bills Backup',
            text: `Shop backup: ${counts.lots} stock lots & ${counts.bills} APMC bills.`,
            files: [file]
          });
          notifyToast('Shared backup file.');
          return { shared: true, filename, counts };
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return { cancelled: true };
      }
    }
    return downloadCombinedBackup();
  }

  function applyBackupObject(parsed) {
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid JSON file.');
    }

    const restored = { gtcoLots: 0, apmcBills: 0, touchedScopes: [] };
    const now = Date.now();

    if (parsed.gtco_stock_tracker_v6 && typeof parsed.gtco_stock_tracker_v6 === 'object' && Array.isArray(parsed.gtco_stock_tracker_v6.inwardLots)) {
      localStorage.setItem(STOCK_KEY, JSON.stringify(parsed.gtco_stock_tracker_v6));
      restored.gtcoLots = parsed.gtco_stock_tracker_v6.inwardLots.length;
      restored.touchedScopes.push('gtco');
      saveMeta({ gtcoUpdatedAt: now });
    } else if (Array.isArray(parsed.inwardLots)) {
      localStorage.setItem(STOCK_KEY, JSON.stringify(parsed));
      restored.gtcoLots = parsed.inwardLots.length;
      restored.touchedScopes.push('gtco');
      saveMeta({ gtcoUpdatedAt: now });
    }

    if (parsed.apmc_billing_portal_v1 && typeof parsed.apmc_billing_portal_v1 === 'object' && Array.isArray(parsed.apmc_billing_portal_v1.bills)) {
      localStorage.setItem(BILLS_KEY, JSON.stringify(parsed.apmc_billing_portal_v1));
      restored.apmcBills = parsed.apmc_billing_portal_v1.bills.length;
      restored.touchedScopes.push('apmc');
      saveMeta({ apmcUpdatedAt: now });
    } else if (Array.isArray(parsed.bills) && parsed.firms) {
      const apmcPayload = {
        activeFirmId: parsed.activeFirmId === 'firm2' ? 'firm2' : 'firm1',
        firms: parsed.firms,
        bills: parsed.bills
      };
      localStorage.setItem(BILLS_KEY, JSON.stringify(apmcPayload));
      restored.apmcBills = apmcPayload.bills.length;
      restored.touchedScopes.push('apmc');
      saveMeta({ apmcUpdatedAt: now });
    }

    if (restored.touchedScopes.length === 0) {
      throw new Error('Backup JSON must contain GTCO Stock Tracker or APMC Billing Portal data.');
    }

    if (typeof hostOptions.onRemoteDataApplied === 'function') {
      hostOptions.onRemoteDataApplied(restored.touchedScopes, 'restore');
    }
    return restored;
  }

  function restoreFromFile(file, onSuccess, onError) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const res = applyBackupObject(parsed);
        notifyToast(`Restored ${res.gtcoLots} lot(s) & ${res.apmcBills} bill(s).`);
        if (typeof onSuccess === 'function') onSuccess(res);
      } catch (err) {
        const msg = err && err.message ? err.message : 'Invalid backup file.';
        notifyToast(msg, true);
        if (typeof onError === 'function') onError(err);
      }
    };
    reader.readAsText(file);
  }

  /* ----------------------------------------------------------------------
     2. Cloud Transport Layer (Firebase Realtime DB REST & Supabase REST)
     ---------------------------------------------------------------------- */
  function sanitizeRoom(room) {
    return String(room || 'gtco-patil-main').trim().replace(/[^a-zA-Z0-9_-]/g, '_') || 'gtco-patil-main';
  }

  function cleanEndpoint(url) {
    return String(url || '').trim().replace(/\/+$/, '');
  }

  async function fetchWithTimeout(url, options = {}, ms = 12000) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), ms) : null;
    try {
      const resp = await fetch(url, controller ? { ...options, signal: controller.signal } : options);
      if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        throw new Error(`HTTP ${resp.status}${txt ? `: ${txt.slice(0, 120)}` : ''}`);
      }
      const text = await resp.text();
      return text ? JSON.parse(text) : null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function cloudGetNode(cfg, node) {
    const base = cleanEndpoint(cfg.endpoint);
    const room = sanitizeRoom(cfg.roomId);
    if (!base) throw new Error('Cloud endpoint URL is required.');

    if (cfg.provider === 'supabase') {
      if (!cfg.apiKey) throw new Error('Supabase anon key is required.');
      const key = `${room}::${node}`;
      const url = `${base}/rest/v1/gtco_sync_store?room_id=eq.${encodeURIComponent(key)}&select=payload,updated_at`;
      const rows = await fetchWithTimeout(url, {
        method: 'GET',
        headers: {
          apikey: cfg.apiKey.trim(),
          Authorization: `Bearer ${cfg.apiKey.trim()}`
        }
      });
      if (!Array.isArray(rows) || rows.length === 0) return null;
      return rows[0].payload || null;
    }

    const firebaseBase = base.replace(/\.json$/i, '');
    const authQ = cfg.apiKey && cfg.apiKey.trim() ? `?auth=${encodeURIComponent(cfg.apiKey.trim())}` : '';
    const url = `${firebaseBase}/gtco_sync/${room}/${node}.json${authQ}`;
    return fetchWithTimeout(url, { method: 'GET' });
  }

  async function cloudPutNode(cfg, node, envelope) {
    const base = cleanEndpoint(cfg.endpoint);
    const room = sanitizeRoom(cfg.roomId);
    if (!base) throw new Error('Cloud endpoint URL is required.');

    if (cfg.provider === 'supabase') {
      if (!cfg.apiKey) throw new Error('Supabase anon key is required.');
      const key = `${room}::${node}`;
      const url = `${base}/rest/v1/gtco_sync_store`;
      await fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          apikey: cfg.apiKey.trim(),
          Authorization: `Bearer ${cfg.apiKey.trim()}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify({
          room_id: key,
          payload: envelope,
          updated_at: envelope.updatedAt || Date.now()
        })
      });
      return true;
    }

    const firebaseBase = base.replace(/\.json$/i, '');
    const authQ = cfg.apiKey && cfg.apiKey.trim() ? `?auth=${encodeURIComponent(cfg.apiKey.trim())}` : '';
    const url = `${firebaseBase}/gtco_sync/${room}/${node}.json${authQ}`;
    await fetchWithTimeout(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(envelope)
    });
    return true;
  }

  async function syncScope(cfg, meta, scope, mode = 'auto') {
    const node = scope === 'gtco' ? 'gtco_stock' : 'apmc_bills';
    const storageKey = scope === 'gtco' ? STOCK_KEY : BILLS_KEY;
    const metaKey = scope === 'gtco' ? 'gtcoUpdatedAt' : 'apmcUpdatedAt';
    const localRaw = safeParse(localStorage.getItem(storageKey), null);
    const localHasData = scope === 'gtco' ? hasMeaningfulGtcoData(localRaw) : hasMeaningfulApmcData(localRaw);
    const localUpdatedAt = Number(meta[metaKey]) || 0;

    if (mode === 'push') {
      if (!localRaw) return { action: 'skip' };
      const stamp = Math.max(Date.now(), localUpdatedAt + 1);
      await cloudPutNode(cfg, node, {
        updatedAt: stamp,
        updatedBy: cfg.deviceName || 'Device',
        payload: localRaw
      });
      saveMeta({ [metaKey]: stamp });
      return { action: 'pushed', updatedBy: cfg.deviceName };
    }

    const remote = await cloudGetNode(cfg, node);
    const remoteUpdatedAt = Number(remote && remote.updatedAt) || 0;
    const remotePayload = remote && remote.payload && typeof remote.payload === 'object' ? remote.payload : null;

    if (mode === 'pull') {
      if (!remotePayload) return { action: 'empty' };
      localStorage.setItem(storageKey, JSON.stringify(remotePayload));
      saveMeta({ [metaKey]: remoteUpdatedAt || Date.now() });
      return { action: 'pulled', updatedBy: remote.updatedBy || 'Cloud' };
    }

    if (remotePayload && (remoteUpdatedAt > localUpdatedAt || (!localHasData && localUpdatedAt === 0))) {
      localStorage.setItem(storageKey, JSON.stringify(remotePayload));
      saveMeta({ [metaKey]: remoteUpdatedAt || Date.now() });
      return { action: 'pulled', updatedBy: remote.updatedBy || 'Cloud' };
    }

    if (localHasData && (!remotePayload || localUpdatedAt > remoteUpdatedAt)) {
      const stamp = localUpdatedAt || Date.now();
      await cloudPutNode(cfg, node, {
        updatedAt: stamp,
        updatedBy: cfg.deviceName || 'Device',
        payload: localRaw
      });
      saveMeta({ [metaKey]: stamp });
      return { action: 'pushed', updatedBy: cfg.deviceName };
    }

    return { action: 'noop' };
  }

  async function syncNow(mode = 'auto') {
    const cfg = readCfg();
    if (!cfg.endpoint || !cfg.roomId) {
      throw new Error('Configure a Firebase or Supabase URL and Room ID first.');
    }
    if (isSyncing) return { action: 'busy' };

    isSyncing = true;
    emitStatus();
    try {
      const meta = readMeta();
      const resGtco = await syncScope(cfg, meta, 'gtco', mode);
      const resApmc = await syncScope(cfg, readMeta(), 'apmc', mode);

      const pulledScopes = [];
      if (resGtco.action === 'pulled') pulledScopes.push('gtco');
      if (resApmc.action === 'pulled') pulledScopes.push('apmc');

      const nowIso = new Date().toISOString();
      saveMeta({
        lastCloudSyncAt: nowIso,
        lastError: '',
        lastSyncedBy: (resGtco.updatedBy || resApmc.updatedBy || cfg.deviceName)
      });

      if (pulledScopes.length > 0 && typeof hostOptions.onRemoteDataApplied === 'function') {
        hostOptions.onRemoteDataApplied(pulledScopes, 'cloud');
      }

      isSyncing = false;
      emitStatus();
      return { resGtco, resApmc, pulledScopes };
    } catch (err) {
      isSyncing = false;
      saveMeta({ lastError: (err && err.message) ? err.message : 'Cloud sync failed' });
      emitStatus();
      throw err;
    }
  }

  function markLocalChanged(scope = 'apmc') {
    const now = Date.now();
    const metaKey = scope === 'gtco' ? 'gtcoUpdatedAt' : 'apmcUpdatedAt';
    saveMeta({ [metaKey]: now });

    const cfg = readCfg();
    if (!cfg.enabled || !cfg.autoSync || !cfg.endpoint) return;

    if (pushDebounceTimer) clearTimeout(pushDebounceTimer);
    pushDebounceTimer = setTimeout(() => {
      syncNow('auto').catch(() => { /* silently record error in meta */ });
    }, 150);
  }

  function encodeCfgBase64(obj) {
    const json = JSON.stringify(obj);
    const bytes = new TextEncoder().encode(json);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin);
  }

  function decodeCfgBase64(b64) {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  function buildMobileSetupLink(baseUrlOverride = '') {
    const cfg = readCfg();
    if (!cfg.endpoint) throw new Error('Enter your Firebase or Supabase URL before copying a setup link.');
    const compact = {
      p: cfg.provider,
      u: cleanEndpoint(cfg.endpoint),
      k: cfg.apiKey || '',
      r: sanitizeRoom(cfg.roomId),
      a: cfg.autoSync ? 1 : 0
    };
    const token = encodeCfgBase64(compact);
    const base = baseUrlOverride || `${window.location.origin}${window.location.pathname}`;
    return `${base}#gtco_sync=${encodeURIComponent(token)}`;
  }

  function tryApplyUrlSyncHash() {
    try {
      const hash = window.location.hash || '';
      const match = hash.match(/gtco_sync=([^&]+)/);
      if (!match) return false;
      const decoded = decodeCfgBase64(decodeURIComponent(match[1]));
      if (!decoded || !decoded.u) return false;

      saveCfg({
        provider: decoded.p === 'supabase' ? 'supabase' : 'firebase',
        endpoint: decoded.u,
        apiKey: decoded.k || '',
        roomId: sanitizeRoom(decoded.r),
        autoSync: decoded.a !== 0,
        enabled: true
      });

      if (window.history && window.history.replaceState) {
        window.history.replaceState({}, document.title, `${window.location.pathname}${window.location.search}`);
      }
      notifyToast(`Cloud Sync linked (${sanitizeRoom(decoded.r)}). Syncing latest data...`);
      return true;
    } catch (e) {
      return false;
    }
  }

  function scheduleAutoPoll() {
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
    const cfg = readCfg();
    if (cfg.enabled && cfg.autoSync && cfg.endpoint) {
      syncTimer = setInterval(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        syncNow('auto').catch(() => {});
      }, 3000);
    }
  }

  function init(options = {}) {
    hostOptions = { ...hostOptions, ...options };
    const hashApplied = tryApplyUrlSyncHash();
    scheduleAutoPoll();
    emitStatus();

    const cfg = readCfg();
    if ((hashApplied || (cfg.enabled && cfg.autoSync && cfg.endpoint)) && typeof fetch === 'function') {
      setTimeout(() => {
        syncNow(hashApplied ? 'pull' : 'auto').catch(() => {});
      }, 250);
    }

    if (typeof window !== 'undefined' && !window.__gtcoSyncListenersAttached) {
      window.__gtcoSyncListenersAttached = true;
      window.addEventListener('online', () => {
        const c = readCfg();
        if (c.enabled && c.autoSync && c.endpoint) syncNow('auto').catch(() => {});
      });
      window.addEventListener('focus', () => {
        const c = readCfg();
        if (c.enabled && c.autoSync && c.endpoint) syncNow('auto').catch(() => {});
      });
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            const c = readCfg();
            if (c.enabled && c.autoSync && c.endpoint) syncNow('auto').catch(() => {});
          }
        });
      }
    }
  }

  window.GtcoSyncEngine = {
    STOCK_KEY,
    BILLS_KEY,
    CFG_KEY,
    META_KEY,
    init,
    readCfg,
    saveCfg,
    readMeta,
    getStatusSummary,
    getBackupCounts,
    buildCombinedBackupObject,
    downloadCombinedBackup,
    shareCombinedBackup,
    applyBackupObject,
    restoreFromFile,
    markLocalChanged,
    syncNow,
    buildMobileSetupLink
  };
})();
