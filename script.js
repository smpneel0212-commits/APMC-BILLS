/* ==========================================================================
   APMC Billing Portal
   Pure Client-Side Logic: Dual-Firm State, Billing Formulas, Indian Words,
   localStorage Persistence, Search/Filters, A4 Invoice, CSV/JSON Export
   ========================================================================== */

(() => {
  'use strict';

  const STORAGE_KEY = 'apmc_billing_portal_v1';
  const PENDING_BILL_HANDOFF_KEY = 'gtco_pending_bill_handoff_v1';
  const GTCO_TRACKER_URL = 'https://smpneel0212-commits.github.io/GTCO-STOCK-TRACKEr/';
  const GTCO_BRIDGE_CHANNEL = 'gtco_apmc_bridge_v1';
  const GTCO_STORAGE_KEYS = [
    'gtco_stock_tracker_v6',
    'gtco_stock_tracker_v5',
    'gtco_stock_tracker_v4',
    'gtco_stock_tracker_v3'
  ];
  const DEFAULT_COMMODITIES = [
    'Tur (Pigeon Pea)',
    'Moong',
    'Urad',
    'Chana (Bengal Gram)',
    'Soyabean'
  ];

  const DEFAULT_FIRMS = {
    firm1: {
      id: 'firm1',
      name: 'M/S. M.C. PATIL TRADERS',
      nextTaxPaidNo: 19,
      nextUnpaidNo: 1
    },
    firm2: {
      id: 'firm2',
      name: 'M/S. PATIL & COMPANY',
      nextTaxPaidNo: 1,
      nextUnpaidNo: 1
    }
  };

  /* ------------------------------------------------------------------------
     Application State
     ------------------------------------------------------------------------ */
  let state = {
    activeFirmId: 'firm1',
    firms: cloneDefaults(),
    bills: []
  };

  let currentBillType = 'tax_paid'; // 'tax_paid' | 'unpaid'
  let currentLessMode = 'amount'; // 'amount' | 'percent'
  let editingBillId = null;
  let billNoManuallyEdited = false;
  let settingsFirmId = 'firm1';
  let pendingConfirmAction = null;
  let formItems = [];
  let gtcoPickerTargetRowId = null; // null => auto-select empty/new row
  let gtcoSelectedUids = new Set();
  let gtcoStatusFilterTouched = false;
  let gtcoBridgeChannel = null;
  let suppressCloudMark = false;
  let commFilterYearInitialized = false;

  /* ------------------------------------------------------------------------
     Utility & Formatting Helpers
     ------------------------------------------------------------------------ */
  function cloneDefaults() {
    return JSON.parse(JSON.stringify(DEFAULT_FIRMS));
  }

  function round2(num) {
    if (!Number.isFinite(num)) return 0;
    return Math.round((num + Math.sign(num) * 1e-9) * 100) / 100;
  }

  function round3(num) {
    if (!Number.isFinite(num)) return 0;
    return Math.round((num + Math.sign(num) * 1e-9) * 1000) / 1000;
  }

  function parseNum(val) {
    const n = parseFloat(val);
    return Number.isFinite(n) ? n : 0;
  }

  function formatINR(num) {
    const val = round2(parseNum(num));
    const formatted = new Intl.NumberFormat('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(Math.abs(val));
    return (val < 0 ? '-₹' : '₹') + formatted;
  }

  function formatQty(num) {
    const val = round3(parseNum(num));
    const str = val.toFixed(3);
    return str.endsWith('0') ? val.toFixed(2) : str;
  }

  function formatBags(num) {
    const val = round2(parseNum(num));
    return Number.isInteger(val) ? String(val) : val.toFixed(2);
  }

  function getTodayISO() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatDateDDMMYYYY(iso) {
    if (!iso || typeof iso !== 'string') return '';
    const parts = iso.split('-');
    if (parts.length !== 3) return iso;
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  function escapeHTML(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatForSignature(firmName) {
    const cleaned = String(firmName || '').trim().replace(/^M\/S\.?\s*/i, '');
    return `For : M/s. ${cleaned || firmName}`;
  }

  let uniqueIdSeq = 0;

  function createUniqueId(prefix) {
    uniqueIdSeq += 1;
    return `${prefix}_${Date.now().toString(36)}_${uniqueIdSeq}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function createRowId() {
    return createUniqueId('row');
  }

  function createEmptyItem() {
    return {
      id: createRowId(),
      commodity: '',
      farmerName: '',
      bags: '',
      netQty: '',
      rate: '',
      gtcoLotId: '',
      gtcoTargetType: '',
      gtcoTargetId: '',
      gtcoUnitKg: '',
      gtcoWeighedNetQty: '',
      gtcoWeighedRate: '',
      gtcoSyncId: '',
      gtcoSyncedBillNo: ''
    };
  }

  function buildGtcoQtyVarianceInfo(item) {
    if (!item || !item.gtcoLotId) return { text: '', cls: 'match' };
    const weighedQ = parseNum(item.gtcoWeighedNetQty);
    if (weighedQ <= 0) return { text: '', cls: 'match' };
    const soldQ = parseNum(item.netQty);
    if (soldQ <= 0) return { text: `Weighed: ${formatQty(weighedQ)} Qtl`, cls: 'match' };
    const diffKg = round2((soldQ - weighedQ) * 100);
    if (diffKg === 0) return { text: `Weighed: ${formatQty(weighedQ)} Qtl (Exact)`, cls: 'match' };
    if (diffKg < 0) return { text: `Wgh ${formatQty(weighedQ)} Qtl (${diffKg} kg dry)`, cls: 'loss' };
    return { text: `Wgh ${formatQty(weighedQ)} Qtl (+${diffKg} kg moist)`, cls: 'gain' };
  }

  /* ------------------------------------------------------------------------
     Indian Rupees-in-Words Converter
     ------------------------------------------------------------------------ */
  const ONES = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen'
  ];
  const TENS = [
    '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'
  ];

  function convertBelowThousand(n) {
    const parts = [];
    const hundreds = Math.floor(n / 100);
    const rem = n % 100;
    if (hundreds > 0) {
      parts.push(`${ONES[hundreds]} Hundred`);
    }
    if (rem > 0) {
      if (rem < 20) {
        parts.push(ONES[rem]);
      } else {
        const tensWord = TENS[Math.floor(rem / 10)];
        const onesWord = ONES[rem % 10];
        parts.push(onesWord ? `${tensWord} ${onesWord}` : tensWord);
      }
    }
    return parts.join(' ');
  }

  function convertIndianInteger(num) {
    if (num === 0) return '';
    const parts = [];
    let n = num;

    const crore = Math.floor(n / 10000000);
    if (crore > 0) {
      parts.push(`${convertIndianInteger(crore)} Crore`);
      n %= 10000000;
    }

    const lakh = Math.floor(n / 100000);
    if (lakh > 0) {
      parts.push(`${convertBelowThousand(lakh)} Lakh`);
      n %= 100000;
    }

    const thousand = Math.floor(n / 1000);
    if (thousand > 0) {
      parts.push(`${convertBelowThousand(thousand)} Thousand`);
      n %= 1000;
    }

    if (n > 0) {
      parts.push(convertBelowThousand(n));
    }

    return parts.join(' ');
  }

  function numberToIndianRupeesWords(amount) {
    const val = round2(parseNum(amount));
    if (val === 0) return 'Zero Rupees Only';

    const prefix = val < 0 ? 'Minus ' : '';
    const totalPaise = Math.round(Math.abs(val) * 100);
    const rupees = Math.floor(totalPaise / 100);
    const paise = totalPaise % 100;

    const rupeeText = rupees === 0
      ? 'Zero Rupees'
      : `${convertIndianInteger(rupees)} ${rupees === 1 ? 'Rupee' : 'Rupees'}`;

    if (paise > 0) {
      const paiseText = `${convertBelowThousand(paise)} ${paise === 1 ? 'Paisa' : 'Paise'}`;
      return `${prefix}${rupeeText} and ${paiseText} Only`;
    }
    return `${prefix}${rupeeText} Only`;
  }

  /* ------------------------------------------------------------------------
     Core Billing Formulas
     ------------------------------------------------------------------------ */
  function computeBillTotals(draft) {
    const isUnpaid = draft.billType === 'unpaid';
    let totalBags = 0;
    let totalQty = 0;
    let subtotal = 0;

    const computedItems = (draft.items || []).map((item) => {
      const bags = Math.max(0, parseNum(item.bags));
      const netQty = Math.max(0, parseNum(item.netQty));
      const rate = Math.max(0, parseNum(item.rate));
      const value = round2(netQty * rate);

      totalBags += bags;
      totalQty += netQty;
      subtotal = round2(subtotal + value);

      return {
        commodity: String(item.commodity || '').trim(),
        farmerName: String(item.farmerName || '').trim(),
        bags,
        netQty,
        rate,
        value
      };
    });

    totalBags = round2(totalBags);
    totalQty = round3(totalQty);

    const commission = isUnpaid ? round2(subtotal * 0.02) : 0;
    const apmcTax = isUnpaid ? round2(subtotal * 0.006) : 0;

    // Preserve legacy lorry charges only if present on older saved Tax-Paid records
    const addLorryAdv = isUnpaid ? 0 : Math.max(0, parseNum(draft.addLorryAdv));
    const phonePostage = Math.max(0, parseNum(draft.phonePostage));
    const others = Math.max(0, parseNum(draft.others));

    const preLessTotal = round2(subtotal + commission + apmcTax + addLorryAdv + phonePostage + others);

    const lessMode = draft.lessMode === 'percent' ? 'percent' : 'amount';
    const rawLessInput = Math.max(0, parseNum(draft.lessInput !== undefined ? draft.lessInput : draft.less));
    const lessPercent = lessMode === 'percent' ? round2(Math.min(100, rawLessInput)) : 0;
    const less = lessMode === 'percent'
      ? round2((preLessTotal * lessPercent) / 100)
      : round2(rawLessInput);

    const grandTotal = round2(preLessTotal - less);
    const amountInWords = numberToIndianRupeesWords(grandTotal);

    return {
      computedItems,
      totalBags,
      totalQty,
      subtotal,
      commission,
      apmcTax,
      addLorryAdv,
      phonePostage,
      others,
      preLessTotal,
      lessMode,
      lessInput: lessMode === 'percent' ? lessPercent : less,
      lessPercent,
      less,
      grandTotal,
      amountInWords
    };
  }

  /* ------------------------------------------------------------------------
     localStorage Persistence
     ------------------------------------------------------------------------ */
  function mergeFirm(defaults, stored) {
    if (!stored || typeof stored !== 'object') return { ...defaults };
    const cleanName = String(stored.name || '').trim() || defaults.name;
    return {
      id: defaults.id,
      name: cleanName,
      nextTaxPaidNo: Math.max(1, parseInt(stored.nextTaxPaidNo, 10) || defaults.nextTaxPaidNo),
      nextUnpaidNo: Math.max(1, parseInt(stored.nextUnpaidNo, 10) || defaults.nextUnpaidNo)
    };
  }

  function sanitizeSavedBill(bill) {
    if (!bill || typeof bill !== 'object') return bill;
    const copy = { ...bill };
    delete copy.buyerPlace;
    delete copy.buyerGstin;
    if (copy.firmSnapshot && typeof copy.firmSnapshot === 'object') {
      const fid = copy.firmSnapshot.id === 'firm2' ? 'firm2' : 'firm1';
      copy.firmSnapshot = {
        id: fid,
        name: String(copy.firmSnapshot.name || '').trim() || DEFAULT_FIRMS[fid].name
      };
    }
    return copy;
  }

  function loadState() {
    const fallbackFirms = cloneDefaults();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        state = { activeFirmId: 'firm1', firms: fallbackFirms, bills: [] };
        return;
      }
      const parsed = JSON.parse(raw);
      state = {
        activeFirmId: parsed.activeFirmId === 'firm2' ? 'firm2' : 'firm1',
        firms: {
          firm1: mergeFirm(fallbackFirms.firm1, parsed.firms && parsed.firms.firm1),
          firm2: mergeFirm(fallbackFirms.firm2, parsed.firms && parsed.firms.firm2)
        },
        bills: Array.isArray(parsed.bills) ? parsed.bills.map(sanitizeSavedBill) : []
      };
    } catch (err) {
      state = { activeFirmId: 'firm1', firms: fallbackFirms, bills: [] };
      showToast('Could not read saved browser storage; using fresh session.', true);
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      if (window.GtcoSyncEngine && !suppressCloudMark) {
        window.GtcoSyncEngine.markLocalChanged('apmc');
      }
      return true;
    } catch (err) {
      showToast('Storage save failed (browser storage full or restricted). Export JSON backup.', true);
      return false;
    }
  }

  /* ------------------------------------------------------------------------
     DOM References
     ------------------------------------------------------------------------ */
  const els = {
    switchFirm1: document.getElementById('switch-firm1'),
    switchFirm2: document.getElementById('switch-firm2'),
    switchFirm1Name: document.getElementById('switch-firm1-name'),
    switchFirm2Name: document.getElementById('switch-firm2-name'),

    tabNewBill: document.getElementById('tab-new-bill'),
    tabLedger: document.getElementById('tab-ledger'),
    tabCommission: document.getElementById('tab-commission'),
    panelNewBill: document.getElementById('panel-new-bill'),
    panelLedger: document.getElementById('panel-ledger'),
    panelCommission: document.getElementById('panel-commission'),
    ledgerCountBadge: document.getElementById('ledger-count-badge'),
    commissionCountBadge: document.getElementById('commission-count-badge'),

    editModeBanner: document.getElementById('edit-mode-banner'),
    editBannerLabel: document.getElementById('edit-banner-label'),
    btnCancelEdit: document.getElementById('btn-cancel-edit'),

    gtcoHandoffBanner: document.getElementById('gtco-handoff-banner'),
    gtcoHandoffLabel: document.getElementById('gtco-handoff-label'),
    btnClearHandoff: document.getElementById('btn-clear-handoff'),

    activeFirmBadge: document.getElementById('active-firm-badge'),
    bannerFirmName: document.getElementById('banner-firm-name'),

    btnTypeTaxPaid: document.getElementById('btn-type-tax-paid'),
    btnTypeUnpaid: document.getElementById('btn-type-unpaid'),
    formTypePill: document.getElementById('form-type-pill'),

    billForm: document.getElementById('bill-form'),
    totalsSectionTitle: document.getElementById('totals-section-title'),

    billNo: document.getElementById('bill-no'),
    billNoHint: document.getElementById('bill-no-hint'),
    billDate: document.getElementById('bill-date'),
    brokerFieldWrap: document.getElementById('broker-field-wrap'),
    buyerName: document.getElementById('buyer-name'),
    brokerName: document.getElementById('broker-name'),

    itemsSectionTitle: document.getElementById('items-section-title'),
    itemsSectionSubtitle: document.getElementById('items-section-subtitle'),
    btnOpenGtcoStock: document.getElementById('btn-open-gtco-stock'),
    gtcoStockCountBadge: document.getElementById('gtco-stock-count-badge'),
    btnAddRow: document.getElementById('btn-add-row'),
    itemsThead: document.getElementById('items-thead'),
    itemsTbody: document.getElementById('items-tbody'),
    itemsTfoot: document.getElementById('items-tfoot'),

    calcSubtotal: document.getElementById('calc-subtotal'),
    unpaidChargesRows: document.getElementById('unpaid-charges-rows'),
    calcCommission: document.getElementById('calc-commission'),
    calcApmcTax: document.getElementById('calc-apmc-tax'),
    chargePhonePostage: document.getElementById('charge-phone-postage'),
    chargeOthers: document.getElementById('charge-others'),
    calcPreLessTotal: document.getElementById('calc-pre-less-total'),
    btnLessAmount: document.getElementById('btn-less-amount'),
    btnLessPercent: document.getElementById('btn-less-percent'),
    lessComputedPreview: document.getElementById('less-computed-preview'),
    chargeLess: document.getElementById('charge-less'),
    calcGrandTotal: document.getElementById('calc-grand-total'),
    unpaidNetCommRow: document.getElementById('unpaid-net-comm-row'),
    calcNetCommission: document.getElementById('calc-net-commission'),
    calcAmountWords: document.getElementById('calc-amount-words'),

    modalGtcoStock: document.getElementById('modal-gtco-stock'),
    gtcoTargetRowLabel: document.getElementById('gtco-target-row-label'),
    btnPickInGtcoWindow: document.getElementById('btn-pick-in-gtco-window'),
    btnEmptyOpenGtco: document.getElementById('btn-empty-open-gtco'),
    btnRefreshGtcoStock: document.getElementById('btn-refresh-gtco-stock'),
    gtcoSyncStatus: document.getElementById('gtco-sync-status'),
    gtcoSearch: document.getElementById('gtco-search'),
    gtcoFilterShop: document.getElementById('gtco-filter-shop'),
    gtcoFilterStatus: document.getElementById('gtco-filter-status'),
    gtcoSelectAllVisible: document.getElementById('gtco-select-all-visible'),
    gtcoStockTbody: document.getElementById('gtco-stock-tbody'),
    gtcoEmptyState: document.getElementById('gtco-empty-state'),
    gtcoEmptyTitle: document.getElementById('gtco-empty-title'),
    gtcoSyncKeyInfo: document.getElementById('gtco-sync-key-info'),
    btnAddSelectedGtco: document.getElementById('btn-add-selected-gtco'),
    btnImportGtcoJson: document.getElementById('btn-import-gtco-json'),
    gtcoJsonInput: document.getElementById('gtco-json-input'),

    btnResetForm: document.getElementById('btn-reset-form'),
    btnPreviewDraft: document.getElementById('btn-preview-draft'),
    btnSaveBill: document.getElementById('btn-save-bill'),
    btnSavePrint: document.getElementById('btn-save-print'),

    kpiTotalBills: document.getElementById('kpi-total-bills'),
    kpiBillsBreakdown: document.getElementById('kpi-bills-breakdown'),
    kpiTaxpaidValue: document.getElementById('kpi-taxpaid-value'),
    kpiTaxpaidSub: document.getElementById('kpi-taxpaid-sub'),
    kpiUnpaidValue: document.getElementById('kpi-unpaid-value'),
    kpiUnpaidSub: document.getElementById('kpi-unpaid-sub'),
    kpiCommissionTotal: document.getElementById('kpi-commission-total'),
    kpiCommissionSub: document.getElementById('kpi-commission-sub'),
    kpiApmcTaxTotal: document.getElementById('kpi-apmc-tax-total'),

    commKpiNetLabel: document.getElementById('comm-kpi-net-label'),
    commKpiNet: document.getElementById('comm-kpi-net'),
    commKpiNetSub: document.getElementById('comm-kpi-net-sub'),
    commKpiFirm1Label: document.getElementById('comm-kpi-firm1-label'),
    commKpiFirm1Net: document.getElementById('comm-kpi-firm1-net'),
    commKpiFirm1Sub: document.getElementById('comm-kpi-firm1-sub'),
    commKpiFirm2Label: document.getElementById('comm-kpi-firm2-label'),
    commKpiFirm2Net: document.getElementById('comm-kpi-firm2-net'),
    commKpiFirm2Sub: document.getElementById('comm-kpi-firm2-sub'),
    commKpiMonthLabel: document.getElementById('comm-kpi-month-label'),
    commKpiMonthNet: document.getElementById('comm-kpi-month-net'),
    commKpiMonthSub: document.getElementById('comm-kpi-month-sub'),

    commFilterYear: document.getElementById('comm-filter-year'),
    commFilterMonth: document.getElementById('comm-filter-month'),
    commFilterFirm: document.getElementById('comm-filter-firm'),
    commShowEmptyMonths: document.getElementById('comm-show-empty-months'),
    btnCommResetFilters: document.getElementById('btn-comm-reset-filters'),
    btnExportCommCsv: document.getElementById('btn-export-comm-csv'),

    commYearlyF1Th: document.getElementById('comm-yearly-f1-th'),
    commYearlyF2Th: document.getElementById('comm-yearly-f2-th'),
    commYearlyTbody: document.getElementById('comm-yearly-tbody'),
    commYearlyTfoot: document.getElementById('comm-yearly-tfoot'),
    commYearlyEmpty: document.getElementById('comm-yearly-empty'),

    commMonthlyTitle: document.getElementById('comm-monthly-title'),
    commMonthlySubtitle: document.getElementById('comm-monthly-subtitle'),
    commMonthlyF1Th: document.getElementById('comm-monthly-f1-th'),
    commMonthlyF2Th: document.getElementById('comm-monthly-f2-th'),
    commMonthlyTbody: document.getElementById('comm-monthly-tbody'),
    commMonthlyTfoot: document.getElementById('comm-monthly-tfoot'),
    commMonthlyEmpty: document.getElementById('comm-monthly-empty'),

    commBillsTitle: document.getElementById('comm-bills-title'),
    commBillsSubtitle: document.getElementById('comm-bills-subtitle'),
    commBillsTbody: document.getElementById('comm-bills-tbody'),
    commBillsTfoot: document.getElementById('comm-bills-tfoot'),
    commBillsEmpty: document.getElementById('comm-bills-empty'),

    filterFirm: document.getElementById('filter-firm'),
    filterType: document.getElementById('filter-type'),
    filterSearch: document.getElementById('filter-search'),
    filterFrom: document.getElementById('filter-from'),
    filterTo: document.getElementById('filter-to'),
    btnClearFilters: document.getElementById('btn-clear-filters'),
    btnExportCsv: document.getElementById('btn-export-csv'),
    btnBackupJson: document.getElementById('btn-backup-json'),
    btnRestoreJsonTrigger: document.getElementById('btn-restore-json-trigger'),
    restoreJsonInput: document.getElementById('restore-json-input'),
    ledgerTbody: document.getElementById('ledger-tbody'),
    ledgerEmptyState: document.getElementById('ledger-empty-state'),

    buyerSuggestions: document.getElementById('buyer-suggestions'),
    commoditySuggestions: document.getElementById('commodity-suggestions'),
    farmerSuggestions: document.getElementById('farmer-suggestions'),

    modalFirmSettings: document.getElementById('modal-firm-settings'),
    btnOpenFirmSettings: document.getElementById('btn-open-firm-settings'),
    settingsTabFirm1: document.getElementById('settings-tab-firm1'),
    settingsTabFirm2: document.getElementById('settings-tab-firm2'),
    firmSettingsForm: document.getElementById('firm-settings-form'),
    cfgFirmName: document.getElementById('cfg-firm-name'),
    cfgNextTaxPaid: document.getElementById('cfg-next-tax-paid'),
    cfgNextUnpaid: document.getElementById('cfg-next-unpaid'),
    btnResetFirmDefaults: document.getElementById('btn-reset-firm-defaults'),

    modalPrintPreview: document.getElementById('modal-print-preview'),
    printPreviewTitle: document.getElementById('print-preview-title'),
    printPreviewSubtitle: document.getElementById('print-preview-subtitle'),
    btnDoPrint: document.getElementById('btn-do-print'),
    a4Sheet: document.getElementById('a4-sheet'),

    modalConfirm: document.getElementById('modal-confirm'),
    confirmModalTitle: document.getElementById('confirm-modal-title'),
    confirmModalMessage: document.getElementById('confirm-modal-message'),
    btnConfirmProceed: document.getElementById('btn-confirm-proceed'),

    toastContainer: document.getElementById('toast-container')
  };

  /* ------------------------------------------------------------------------
     Toast & Modal Helpers
     ------------------------------------------------------------------------ */
  function showToast(message, isError = false) {
    const toast = document.createElement('div');
    toast.className = isError ? 'toast toast-error' : 'toast';
    toast.textContent = message;
    els.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 3600);
  }

  function openModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.remove('hidden');
  }

  function closeModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.add('hidden');
  }

  function askInPageConfirm({ title, message, confirmText = 'Confirm', danger = true, onConfirm }) {
    els.confirmModalTitle.textContent = title;
    els.confirmModalMessage.textContent = message;
    els.btnConfirmProceed.textContent = confirmText;
    els.btnConfirmProceed.className = danger ? 'btn btn-danger' : 'btn btn-primary';
    pendingConfirmAction = onConfirm;
    openModal('modal-confirm');
  }

  /* ------------------------------------------------------------------------
     Firm Display & Switching
     ------------------------------------------------------------------------ */
  function getActiveFirm() {
    return state.firms[state.activeFirmId] || state.firms.firm1;
  }

  function getNextBillNo(firmId, billType) {
    const firm = state.firms[firmId] || state.firms.firm1;
    return billType === 'unpaid' ? firm.nextUnpaidNo : firm.nextTaxPaidNo;
  }

  function renderFirmUI() {
    const f1 = state.firms.firm1;
    const f2 = state.firms.firm2;
    const active = getActiveFirm();

    document.body.dataset.activeFirm = active.id;

    els.switchFirm1.classList.toggle('active', active.id === 'firm1');
    els.switchFirm2.classList.toggle('active', active.id === 'firm2');

    els.switchFirm1Name.textContent = f1.name;
    els.switchFirm2Name.textContent = f2.name;

    els.activeFirmBadge.textContent = active.id === 'firm1' ? 'Firm 1 Active' : 'Firm 2 Active';
    els.bannerFirmName.textContent = active.name;

    // Keep Ledger & Commission Firm Filter options synced with edited firm names
    [els.filterFirm, els.commFilterFirm].forEach((selectEl) => {
      if (!selectEl) return;
      const opt1 = selectEl.querySelector('option[value="firm1"]');
      const opt2 = selectEl.querySelector('option[value="firm2"]');
      if (opt1) opt1.textContent = f1.name;
      if (opt2) opt2.textContent = f2.name;
    });

    if (els.commKpiFirm1Label) els.commKpiFirm1Label.textContent = `${f1.name} (Net)`;
    if (els.commKpiFirm2Label) els.commKpiFirm2Label.textContent = `${f2.name} (Net)`;
    if (els.commYearlyF1Th) els.commYearlyF1Th.textContent = `${f1.name} (Net)`;
    if (els.commYearlyF2Th) els.commYearlyF2Th.textContent = `${f2.name} (Net)`;
    if (els.commMonthlyF1Th) els.commMonthlyF1Th.textContent = `${f1.name} (Net)`;
    if (els.commMonthlyF2Th) els.commMonthlyF2Th.textContent = `${f2.name} (Net)`;

    els.settingsTabFirm1.textContent = `Firm 1: ${f1.name}`;
    els.settingsTabFirm2.textContent = `Firm 2: ${f2.name}`;

    updateBillNoDisplay();
  }

  function switchActiveFirm(firmId) {
    if (firmId !== 'firm1' && firmId !== 'firm2') return;
    if (state.activeFirmId === firmId) return;

    state.activeFirmId = firmId;
    saveState();

    if (!editingBillId && !billNoManuallyEdited) {
      els.billNo.value = String(getNextBillNo(firmId, currentBillType));
    }
    renderFirmUI();

    // Sync Ledger firm filter if currently viewing Ledger
    if (els.panelLedger.classList.contains('active')) {
      els.filterFirm.value = firmId;
      renderLedger();
    } else if (els.panelCommission && els.panelCommission.classList.contains('active')) {
      renderCommissionTracker();
    }
  }

  function updateBillNoDisplay() {
    const nextNo = getNextBillNo(state.activeFirmId, currentBillType);
    els.billNoHint.textContent = `Next auto: #${nextNo}`;
    if (!editingBillId && !billNoManuallyEdited) {
      els.billNo.value = String(nextNo);
    }
  }

  /* ------------------------------------------------------------------------
     Tab Navigation
     ------------------------------------------------------------------------ */
  function switchTab(tabName) {
    const activeTab = tabName === 'ledger' || tabName === 'commission' ? tabName : 'new-bill';
    els.tabNewBill.classList.toggle('active', activeTab === 'new-bill');
    els.tabLedger.classList.toggle('active', activeTab === 'ledger');
    if (els.tabCommission) els.tabCommission.classList.toggle('active', activeTab === 'commission');

    els.panelNewBill.classList.toggle('active', activeTab === 'new-bill');
    els.panelLedger.classList.toggle('active', activeTab === 'ledger');
    if (els.panelCommission) els.panelCommission.classList.toggle('active', activeTab === 'commission');

    if (activeTab === 'ledger') {
      renderLedger();
    } else if (activeTab === 'commission') {
      renderCommissionTracker();
    }
  }

  /* ------------------------------------------------------------------------
     Bill Type Switching & Commodity Items Table
     ------------------------------------------------------------------------ */
  function setBillType(type) {
    currentBillType = type === 'unpaid' ? 'unpaid' : 'tax_paid';
    const isUnpaid = currentBillType === 'unpaid';

    els.btnTypeTaxPaid.classList.toggle('active', !isUnpaid);
    els.btnTypeUnpaid.classList.toggle('active', isUnpaid);

    els.formTypePill.textContent = isUnpaid
      ? 'UNPAID BILL (FARMER PRODUCE)'
      : 'TAX PAID BILL';
    els.formTypePill.className = `type-pill-inline ${isUnpaid ? 'badge-unpaid' : 'badge-tax-paid'}`;

    // Keep Sales Through Broker optional on Tax-Paid only (no transport or lorry details)
    els.brokerFieldWrap.classList.toggle('hidden', isUnpaid);

    els.itemsSectionTitle.textContent = isUnpaid
      ? '2. Farmer-Wise Commodity Line Items'
      : '2. Commodity Line Items';
    els.totalsSectionTitle.textContent = '3. Charges & Grand Total';
    els.itemsSectionSubtitle.textContent = isUnpaid
      ? 'Supports multiple farmers\' lots · Adds 2.00% Trader Commission & 0.60% APMC Tax · Manual or GTCO Stock'
      : 'Value of Goods = Net Qty (Qntl) × Rate per Qntl (₹) · Manual or GTCO Stock';
    els.btnAddRow.textContent = isUnpaid ? '+ Add Farmer Row' : '+ Add Row';

    els.unpaidChargesRows.classList.toggle('hidden', !isUnpaid);

    updateBillNoDisplay();
    renderItemsTable();
    recalculateFormTotals();
  }

  function setLessMode(mode) {
    currentLessMode = mode === 'percent' ? 'percent' : 'amount';
    const isPct = currentLessMode === 'percent';
    els.btnLessAmount.classList.toggle('active', !isPct);
    els.btnLessPercent.classList.toggle('active', isPct);
    if (isPct) {
      els.chargeLess.max = '100';
      els.chargeLess.placeholder = '0%';
    } else {
      els.chargeLess.removeAttribute('max');
      els.chargeLess.placeholder = '0.00';
    }
    recalculateFormTotals();
  }

  function renderItemsTable() {
    const isUnpaid = currentBillType === 'unpaid';

    els.itemsThead.innerHTML = `
      <tr>
        <th class="center-col" style="width: 56px;">Sl.No.</th>
        <th style="min-width: 230px;">Name of the Commodity</th>
        ${isUnpaid ? '<th style="min-width: 170px;">Farmer Name</th>' : ''}
        <th class="num-col" style="width: 105px;">Bags</th>
        <th class="num-col" style="width: 130px;">Net Qty (Qntl)</th>
        <th class="num-col" style="width: 140px;">Rate per Qntl (₹)</th>
        <th class="num-col" style="width: 150px;">Value of Goods (₹)</th>
        <th class="center-col" style="width: 56px;">Del</th>
      </tr>
    `;

    els.itemsTbody.innerHTML = '';
    formItems.forEach((item, index) => {
      const tr = document.createElement('tr');
      tr.dataset.rowId = item.id;
      const rowValue = round2(Math.max(0, parseNum(item.netQty)) * Math.max(0, parseNum(item.rate)));

      const itemHasManualText = Boolean(
        String(item.commodity || '').trim() ||
        parseNum(item.bags) > 0 ||
        parseNum(item.netQty) > 0
      );
      const lotStatusTag = item.gtcoLotId
        ? `<span class="lot-tag-inline ${item.gtcoSyncedBillNo ? 'lot-tag-synced' : ''}">
            <span>GTCO Lot: ${escapeHTML(item.gtcoLotId)}${!isUnpaid && item.farmerName ? ` · ${escapeHTML(item.farmerName)}` : ''}${parseNum(item.gtcoWeighedRate) > 0 ? ` · Weigh ₹${parseNum(item.gtcoWeighedRate)}/Qtl` : ''}${item.gtcoSyncedBillNo ? ` · Synced #${escapeHTML(item.gtcoSyncedBillNo)}` : ''}</span>
            <button type="button" class="btn-unlink-lot" title="Clear GTCO Stock link" aria-label="Clear GTCO Stock link">&times;</button>
          </span>`
        : (itemHasManualText
          ? '<span class="lot-tag-inline lot-tag-manual">Manual row · click Stock above/right to link GTCO lot</span>'
          : '');

      tr.innerHTML = `
        <td class="center-col tabular">${index + 1}</td>
        <td>
          <div class="item-cell-wrap">
            <input type="text" class="item-input" data-field="commodity" list="commodity-suggestions"
                   value="${escapeHTML(item.commodity)}" placeholder="e.g., Tur (Pigeon Pea)" autocomplete="off">
            <button type="button" class="btn-pick-row" title="Select from GTCO Stock Tracker">&#128230; Stock</button>
          </div>
          ${lotStatusTag}
        </td>
        ${isUnpaid ? `
        <td>
          <input type="text" class="item-input" data-field="farmerName" list="farmer-suggestions"
                 value="${escapeHTML(item.farmerName)}" placeholder="Farmer name" autocomplete="off">
        </td>` : ''}
        <td>
          <input type="number" class="item-input num-input" data-field="bags" min="0" step="1"
                 value="${escapeHTML(item.bags)}" placeholder="0">
        </td>
        <td>
          <input type="number" class="item-input num-input" data-field="netQty" min="0" step="0.001"
                 value="${escapeHTML(item.netQty)}" placeholder="0.00">
          ${item.gtcoLotId ? (() => {
            const vInfo = buildGtcoQtyVarianceInfo(item);
            return `<span class="gtco-qty-variance ${vInfo.cls}">${escapeHTML(vInfo.text)}</span>`;
          })() : ''}
        </td>
        <td>
          <input type="number" class="item-input num-input" data-field="rate" min="0" step="0.01"
                 value="${escapeHTML(item.rate)}" placeholder="0.00">
        </td>
        <td class="row-amount-cell">${formatINR(rowValue)}</td>
        <td class="center-col">
          <button type="button" class="btn-icon-danger btn-del-row" title="Remove row" aria-label="Remove row">&times;</button>
        </td>
      `;
      els.itemsTbody.appendChild(tr);
    });

    renderItemsFooter();
  }

  function renderItemsFooter() {
    const isUnpaid = currentBillType === 'unpaid';
    const totals = computeBillTotals(readFormDraft());

    els.itemsTfoot.innerHTML = `
      <tr>
        <td colspan="${isUnpaid ? 3 : 2}" class="num-col">Totals:</td>
        <td class="num-col tabular">${formatBags(totals.totalBags)}</td>
        <td class="num-col tabular">${formatQty(totals.totalQty)} Qntl</td>
        <td></td>
        <td class="num-col tabular">${formatINR(totals.subtotal)}</td>
        <td></td>
      </tr>
    `;
  }

  function addItemRow(prefillCommodity = '') {
    const newRow = createEmptyItem();
    newRow.commodity = prefillCommodity;
    formItems.push(newRow);
    renderItemsTable();
    recalculateFormTotals();

    const rowEl = els.itemsTbody.querySelector(`tr[data-row-id="${newRow.id}"]`);
    if (rowEl) {
      const targetField = prefillCommodity
        ? (currentBillType === 'unpaid' ? 'farmerName' : 'bags')
        : 'commodity';
      const input = rowEl.querySelector(`[data-field="${targetField}"]`);
      if (input) input.focus();
    }
  }

  function quickFillCommodity(commodityName) {
    const emptyRow = formItems.find((row) => !String(row.commodity || '').trim());
    if (emptyRow) {
      emptyRow.commodity = commodityName;
      renderItemsTable();
      recalculateFormTotals();
      const rowEl = els.itemsTbody.querySelector(`tr[data-row-id="${emptyRow.id}"]`);
      if (rowEl) {
        const nextField = currentBillType === 'unpaid' ? 'farmerName' : 'bags';
        const input = rowEl.querySelector(`[data-field="${nextField}"]`);
        if (input) input.focus();
      }
      return;
    }
    addItemRow(commodityName);
  }

  /* ------------------------------------------------------------------------
     Read Form Draft & Recalculate Live Totals
     ------------------------------------------------------------------------ */
  function readFormDraft() {
    const isUnpaid = currentBillType === 'unpaid';
    return {
      firmId: state.activeFirmId,
      billType: currentBillType,
      billNo: String(els.billNo.value || '').trim(),
      date: els.billDate.value,
      buyerName: String(els.buyerName.value || '').trim(),
      brokerName: isUnpaid ? '' : String(els.brokerName.value || '').trim(),
      items: formItems.map((item) => ({ ...item })),
      addLorryAdv: 0,
      phonePostage: parseNum(els.chargePhonePostage.value),
      others: parseNum(els.chargeOthers.value),
      lessMode: currentLessMode,
      lessInput: parseNum(els.chargeLess.value)
    };
  }

  function recalculateFormTotals() {
    const draft = readFormDraft();
    const totals = computeBillTotals(draft);

    if (totals.lessMode === 'percent' && totals.lessPercent > 0) {
      els.lessComputedPreview.textContent = `= -${formatINR(totals.less)}`;
      els.lessComputedPreview.classList.remove('hidden');
    } else {
      els.lessComputedPreview.textContent = '';
      els.lessComputedPreview.classList.add('hidden');
    }

    els.calcSubtotal.textContent = formatINR(totals.subtotal);
    els.calcCommission.textContent = formatINR(totals.commission);
    els.calcApmcTax.textContent = formatINR(totals.apmcTax);
    els.calcPreLessTotal.textContent = formatINR(totals.preLessTotal);
    els.calcGrandTotal.textContent = formatINR(totals.grandTotal);
    els.calcAmountWords.textContent = totals.amountInWords;

    const isUnpaid = draft.billType === 'unpaid';
    if (els.unpaidNetCommRow && els.calcNetCommission) {
      els.unpaidNetCommRow.classList.toggle('hidden', !isUnpaid);
      if (isUnpaid) {
        const netComm = round2(totals.commission - totals.less);
        els.calcNetCommission.textContent = formatINR(netComm);
        els.calcNetCommission.className = `calc-val tabular ${netComm < 0 ? 'comm-net-negative' : ''}`;
      }
    }

    renderItemsFooter();
  }

  function resetBillForm({ keepFirm = true, keepType = true } = {}) {
    editingBillId = null;
    billNoManuallyEdited = false;
    currentLessMode = 'amount';

    els.editModeBanner.classList.add('hidden');
    els.editBannerLabel.textContent = '';
    els.gtcoHandoffBanner.classList.add('hidden');
    els.gtcoHandoffLabel.textContent = '';
    els.btnSaveBill.textContent = 'Save Bill';
    els.btnSavePrint.textContent = 'Save & Print A4';

    if (!keepFirm) state.activeFirmId = 'firm1';
    if (!keepType) currentBillType = 'tax_paid';

    els.billForm.reset();
    els.billDate.value = getTodayISO();
    els.chargePhonePostage.value = '0';
    els.chargeOthers.value = '0';
    els.chargeLess.value = '0';

    formItems = [createEmptyItem()];

    renderFirmUI();
    setLessMode('amount');
    setBillType(currentBillType);
    els.billNo.value = String(getNextBillNo(state.activeFirmId, currentBillType));
    recalculateFormTotals();
  }

  /* ------------------------------------------------------------------------
     Validate & Save Bill
     ------------------------------------------------------------------------ */
  function buildValidatedBillRecord(draft) {
    if (!draft.billNo) {
      showToast('Please enter a Bill No.', true);
      els.billNo.focus();
      return null;
    }
    if (!draft.date) {
      showToast('Please select a Bill Date.', true);
      els.billDate.focus();
      return null;
    }
    if (!draft.buyerName) {
      showToast('Please enter M/s. (Buyer Trader / Company Name).', true);
      els.buyerName.focus();
      return null;
    }

    const validItems = draft.items.filter((item) => {
      return String(item.commodity || '').trim() || parseNum(item.netQty) > 0 || parseNum(item.rate) > 0;
    });

    if (validItems.length === 0) {
      showToast('Please add at least one commodity item.', true);
      return null;
    }

    const invalidRow = validItems.find((item) => !String(item.commodity || '').trim() || parseNum(item.netQty) <= 0);
    if (invalidRow) {
      showToast('Each commodity row needs a Commodity Name and Net Qty (Qntl) > 0.', true);
      return null;
    }

    const cleanedDraft = { ...draft, items: validItems };
    const totals = computeBillTotals(cleanedDraft);
    const itemsWithMeta = totals.computedItems.map((ci, idx) => ({
      ...ci,
      gtcoLotId: String((validItems[idx] && validItems[idx].gtcoLotId) || '').trim(),
      gtcoTargetType: String((validItems[idx] && validItems[idx].gtcoTargetType) || '').trim(),
      gtcoTargetId: String((validItems[idx] && validItems[idx].gtcoTargetId) || '').trim(),
      gtcoUnitKg: parseNum(validItems[idx] && validItems[idx].gtcoUnitKg) || 0,
      gtcoWeighedNetQty: parseNum(validItems[idx] && validItems[idx].gtcoWeighedNetQty) || 0,
      gtcoWeighedRate: parseNum(validItems[idx] && validItems[idx].gtcoWeighedRate) || 0,
      gtcoSyncId: String((validItems[idx] && validItems[idx].gtcoSyncId) || '').trim(),
      gtcoSyncedBillNo: String((validItems[idx] && validItems[idx].gtcoSyncedBillNo) || '').trim()
    }));
    const activeFirm = getActiveFirm();
    const firmSnapshot = { id: activeFirm.id, name: activeFirm.name };

    return {
      ...cleanedDraft,
      items: itemsWithMeta,
      totals,
      firmSnapshot
    };
  }

  function persistBillRecord(record, openPrintAfter) {
    const nowIso = new Date().toISOString();

    if (editingBillId) {
      const idx = state.bills.findIndex((b) => b.id === editingBillId);
      if (idx !== -1) {
        const existing = state.bills[idx];
        const updated = {
          ...record,
          id: existing.id,
          createdAt: existing.createdAt,
          updatedAt: nowIso
        };
        state.bills[idx] = updated;
        saveState();
        const syncedLots = syncBillToGtcoStockTracker(updated);
        saveState();
        refreshAllDerivedViews();
        const syncSuffix = syncedLots > 0 ? ` & synced ${syncedLots} GTCO item(s)` : '';
        showToast(`Updated Bill #${updated.billNo} (${updated.firmSnapshot.name})${syncSuffix}.`);
        resetBillForm({ keepFirm: true, keepType: true });
        if (openPrintAfter) openPrintModalForBill(updated);
        return;
      }
    }

    const newBill = {
      ...record,
      id: createUniqueId('bill'),
      createdAt: nowIso,
      updatedAt: nowIso
    };
    state.bills.unshift(newBill);

    // Advance auto-increment counter for that firm + billType
    const firm = state.firms[newBill.firmId];
    if (firm) {
      const parsedBillNum = parseInt(newBill.billNo, 10);
      const isWholeNumber = /^\d+$/.test(newBill.billNo) && Number.isFinite(parsedBillNum);
      if (newBill.billType === 'unpaid') {
        if (isWholeNumber && parsedBillNum >= firm.nextUnpaidNo) {
          firm.nextUnpaidNo = parsedBillNum + 1;
        } else if (!isWholeNumber) {
          firm.nextUnpaidNo += 1;
        }
      } else {
        if (isWholeNumber && parsedBillNum >= firm.nextTaxPaidNo) {
          firm.nextTaxPaidNo = parsedBillNum + 1;
        } else if (!isWholeNumber) {
          firm.nextTaxPaidNo += 1;
        }
      }
    }

    saveState();
    const syncedLots = syncBillToGtcoStockTracker(newBill);
    saveState();
    try { localStorage.removeItem(PENDING_BILL_HANDOFF_KEY); } catch (e) { /* ignore */ }
    refreshAllDerivedViews();
    const syncSuffix = syncedLots > 0 ? ` & synced ${syncedLots} lot(s) to GTCO Stock Tracker` : '';
    showToast(`Saved Bill #${newBill.billNo} (${newBill.billType === 'unpaid' ? 'Unpaid' : 'Tax Paid'})${syncSuffix}.`);
    resetBillForm({ keepFirm: true, keepType: true });

    if (openPrintAfter) {
      openPrintModalForBill(newBill);
    }
  }

  function handleSaveBill(openPrintAfter = false) {
    const draft = readFormDraft();
    const record = buildValidatedBillRecord(draft);
    if (!record) return;

    const duplicate = state.bills.find((b) =>
      b.id !== editingBillId &&
      b.firmId === record.firmId &&
      b.billType === record.billType &&
      String(b.billNo).trim().toLowerCase() === String(record.billNo).trim().toLowerCase()
    );

    if (duplicate) {
      const typeLabel = record.billType === 'unpaid' ? 'Unpaid' : 'Tax-Paid';
      askInPageConfirm({
        title: 'Duplicate Bill Number Detected',
        message: `${getActiveFirm().name} already has a ${typeLabel} Bill #${record.billNo} (${duplicate.buyerName}). Do you still want to save another bill with #${record.billNo}?`,
        confirmText: 'Save Anyway',
        danger: false,
        onConfirm: () => persistBillRecord(record, openPrintAfter)
      });
      return;
    }

    persistBillRecord(record, openPrintAfter);
  }

  /* ------------------------------------------------------------------------
     Edit & Delete Saved Bills
     ------------------------------------------------------------------------ */
  function loadBillIntoForm(billId) {
    const bill = state.bills.find((b) => b.id === billId);
    if (!bill) return;

    editingBillId = bill.id;
    billNoManuallyEdited = true;

    state.activeFirmId = bill.firmId === 'firm2' ? 'firm2' : 'firm1';
    currentBillType = bill.billType === 'unpaid' ? 'unpaid' : 'tax_paid';

    renderFirmUI();

    els.billNo.value = bill.billNo || '';
    els.billDate.value = bill.date || getTodayISO();
    els.buyerName.value = bill.buyerName || '';
    els.brokerName.value = bill.brokerName || '';

    formItems = (bill.items && bill.items.length > 0 ? bill.items : [createEmptyItem()]).map((item) => ({
      id: createRowId(),
      commodity: item.commodity || '',
      farmerName: item.farmerName || '',
      bags: item.bags !== undefined && item.bags !== '' ? String(item.bags) : '',
      netQty: item.netQty !== undefined && item.netQty !== '' ? String(item.netQty) : '',
      rate: item.rate !== undefined && item.rate !== '' ? String(item.rate) : '',
      gtcoLotId: item.gtcoLotId || '',
      gtcoTargetType: item.gtcoTargetType || '',
      gtcoTargetId: item.gtcoTargetId || '',
      gtcoUnitKg: item.gtcoUnitKg || '',
      gtcoWeighedNetQty: item.gtcoWeighedNetQty !== undefined && item.gtcoWeighedNetQty !== '' ? String(item.gtcoWeighedNetQty) : '',
      gtcoWeighedRate: item.gtcoWeighedRate !== undefined && item.gtcoWeighedRate !== '' ? String(item.gtcoWeighedRate) : '',
      gtcoSyncId: item.gtcoSyncId || '',
      gtcoSyncedBillNo: item.gtcoSyncedBillNo || ''
    }));

    els.chargePhonePostage.value = String(bill.phonePostage ?? 0);
    els.chargeOthers.value = String(bill.others ?? 0);
    currentLessMode = bill.lessMode === 'percent' ? 'percent' : 'amount';
    els.chargeLess.value = String(bill.lessInput ?? bill.less ?? 0);
    setLessMode(currentLessMode);

    els.editModeBanner.classList.remove('hidden');
    els.editBannerLabel.textContent = `${getActiveFirm().name} — ${bill.billType === 'unpaid' ? 'Unpaid' : 'Tax Paid'} #${bill.billNo} (${bill.buyerName})`;
    els.btnSaveBill.textContent = 'Update Bill';
    els.btnSavePrint.textContent = 'Update & Print A4';

    setBillType(currentBillType);
    switchTab('new-bill');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function requestDeleteBill(billId) {
    const bill = state.bills.find((b) => b.id === billId);
    if (!bill) return;

    const firm = state.firms[bill.firmId] || bill.firmSnapshot || DEFAULT_FIRMS.firm1;
    const typeLabel = bill.billType === 'unpaid' ? 'Unpaid' : 'Tax Paid';
    askInPageConfirm({
      title: 'Delete Saved Bill',
      message: `Are you sure you want to permanently delete ${firm.name} — ${typeLabel} Bill #${bill.billNo} (${bill.buyerName}, ${formatINR(bill.totals.grandTotal)})?`,
      confirmText: 'Delete Bill',
      danger: true,
      onConfirm: () => {
        state.bills = state.bills.filter((b) => b.id !== billId);
        if (editingBillId === billId) {
          resetBillForm({ keepFirm: true, keepType: true });
        }
        saveState();
        refreshAllDerivedViews();
        showToast(`Deleted Bill #${bill.billNo}.`);
      }
    });
  }

  /* ------------------------------------------------------------------------
     Autocomplete Datalists (Buyers, Commodities, Farmers)
     ------------------------------------------------------------------------ */
  function refreshDatalists() {
    const buyers = new Map();
    const commodities = new Set(DEFAULT_COMMODITIES);
    const farmers = new Set();

    state.bills.forEach((bill) => {
      const bName = String(bill.buyerName || '').trim();
      if (bName && !buyers.has(bName.toLowerCase())) {
        buyers.set(bName.toLowerCase(), bName);
      }
      (bill.items || []).forEach((item) => {
        if (item.commodity && item.commodity.trim()) commodities.add(item.commodity.trim());
        if (item.farmerName && item.farmerName.trim()) farmers.add(item.farmerName.trim());
      });
    });

    const gtco = loadGtcoRawState();
    if (gtco && gtco.data && gtco.data.masters) {
      (gtco.data.masters.farmers || []).forEach((f) => {
        if (f && f.name && f.name.trim()) farmers.add(f.name.trim());
      });
      (gtco.data.masters.commodities || []).forEach((c) => {
        const mapped = mapGtcoCommodityName(c);
        if (mapped) commodities.add(mapped);
      });
      (gtco.data.masters.buyers || []).forEach((b) => {
        const bName = String((b && b.name) || '').trim();
        if (bName && !buyers.has(bName.toLowerCase())) {
          buyers.set(bName.toLowerCase(), bName);
        }
      });
    }

    els.buyerSuggestions.innerHTML = Array.from(buyers.values())
      .map((v) => `<option value="${escapeHTML(v)}"></option>`)
      .join('');

    els.commoditySuggestions.innerHTML = Array.from(commodities)
      .map((v) => `<option value="${escapeHTML(v)}"></option>`)
      .join('');

    els.farmerSuggestions.innerHTML = Array.from(farmers)
      .map((v) => `<option value="${escapeHTML(v)}"></option>`)
      .join('');
  }

  /* ------------------------------------------------------------------------
     Saved Bills Ledger, KPIs & Filtering
     ------------------------------------------------------------------------ */
  function getFilteredBills() {
    const firmFilter = els.filterFirm.value;
    const typeFilter = els.filterType.value;
    const query = String(els.filterSearch.value || '').trim().toLowerCase();
    const fromDate = els.filterFrom.value;
    const toDate = els.filterTo.value;

    return state.bills.filter((bill) => {
      if (firmFilter !== 'all' && bill.firmId !== firmFilter) return false;
      if (typeFilter !== 'all' && bill.billType !== typeFilter) return false;
      if (fromDate && bill.date < fromDate) return false;
      if (toDate && bill.date > toDate) return false;

      if (query) {
        const itemText = (bill.items || [])
          .map((i) => `${i.commodity || ''} ${i.farmerName || ''}`)
          .join(' ');
        const haystack = [
          bill.billNo,
          bill.buyerName,
          bill.brokerName,
          itemText
        ].join(' ').toLowerCase();
        if (!haystack.includes(query)) return false;
      }

      return true;
    });
  }

  function summarizeItemsForDisplay(bill) {
    const items = bill.items || [];
    if (items.length === 0) return '—';
    return items.map((item) => {
      const qtyStr = `${formatQty(item.netQty)} Qntl`;
      if (bill.billType === 'unpaid' && item.farmerName) {
        return `${item.commodity} — ${item.farmerName} (${qtyStr})`;
      }
      return `${item.commodity} (${qtyStr})`;
    }).join('; ');
  }

  const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  function extractYearMonth(isoDate) {
    const match = /^(\d{4})-(\d{2})/.exec(String(isoDate || '').trim());
    if (!match) return { year: 'Unknown', month: '00', ym: 'Unknown' };
    const y = match[1];
    const mNum = parseInt(match[2], 10);
    if (mNum < 1 || mNum > 12) return { year: y, month: '00', ym: `${y}-00` };
    const m = String(mNum).padStart(2, '0');
    return { year: y, month: m, ym: `${y}-${m}` };
  }

  function formatMonthLabel(year, month) {
    const mIdx = parseInt(month, 10) - 1;
    if (mIdx >= 0 && mIdx < 12) {
      return year && year !== 'Unknown' ? `${MONTH_NAMES[mIdx]} ${year}` : MONTH_NAMES[mIdx];
    }
    return year && year !== 'Unknown' ? `${year} (No Month)` : 'Undated Bills';
  }

  function computeBillCommissionMetrics(bill) {
    const t = bill.totals || computeBillTotals(bill);
    const isUnpaid = bill.billType === 'unpaid';
    const goodsValue = round2(t.subtotal);
    const grossCommission = isUnpaid ? round2(t.commission) : 0;
    const lessAmount = isUnpaid ? round2(t.less) : 0;
    const netCommission = isUnpaid ? round2(grossCommission - lessAmount) : 0;
    const lessPercent = isUnpaid && t.lessMode === 'percent' ? round2(t.lessPercent) : 0;
    const apmcTax = isUnpaid ? round2(t.apmcTax) : 0;
    return {
      isUnpaid,
      goodsValue,
      grossCommission,
      lessAmount,
      netCommission,
      lessMode: t.lessMode || 'amount',
      lessPercent,
      apmcTax,
      grandTotal: round2(t.grandTotal)
    };
  }

  function renderLedger() {
    const filtered = getFilteredBills();
    els.ledgerCountBadge.textContent = String(state.bills.length);

    let taxPaidCount = 0;
    let unpaidCount = 0;
    let taxPaidGrand = 0;
    let taxPaidGoods = 0;
    let unpaidGrand = 0;
    let unpaidGoods = 0;
    let grossCommissionSum = 0;
    let unpaidLessSum = 0;
    let netCommissionSum = 0;
    let apmcTaxSum = 0;

    filtered.forEach((bill) => {
      const m = computeBillCommissionMetrics(bill);
      if (m.isUnpaid) {
        unpaidCount += 1;
        unpaidGrand = round2(unpaidGrand + m.grandTotal);
        unpaidGoods = round2(unpaidGoods + m.goodsValue);
        grossCommissionSum = round2(grossCommissionSum + m.grossCommission);
        unpaidLessSum = round2(unpaidLessSum + m.lessAmount);
        netCommissionSum = round2(netCommissionSum + m.netCommission);
        apmcTaxSum = round2(apmcTaxSum + m.apmcTax);
      } else {
        taxPaidCount += 1;
        taxPaidGrand = round2(taxPaidGrand + m.grandTotal);
        taxPaidGoods = round2(taxPaidGoods + m.goodsValue);
      }
    });

    els.kpiTotalBills.textContent = String(filtered.length);
    els.kpiBillsBreakdown.textContent = `${taxPaidCount} Tax Paid · ${unpaidCount} Unpaid`;
    els.kpiTaxpaidValue.textContent = formatINR(taxPaidGrand);
    els.kpiTaxpaidSub.textContent = `Goods Value: ${formatINR(taxPaidGoods)}`;
    els.kpiUnpaidValue.textContent = formatINR(unpaidGrand);
    els.kpiUnpaidSub.textContent = `Goods Value: ${formatINR(unpaidGoods)}`;
    els.kpiCommissionTotal.textContent = formatINR(netCommissionSum);
    if (els.kpiCommissionSub) {
      els.kpiCommissionSub.textContent = `Gross 2%: ${formatINR(grossCommissionSum)} − Less: ${formatINR(unpaidLessSum)}`;
    }
    els.kpiApmcTaxTotal.textContent = formatINR(apmcTaxSum);

    els.ledgerTbody.innerHTML = '';
    els.ledgerEmptyState.classList.toggle('hidden', filtered.length > 0);

    filtered.forEach((bill) => {
      const firm = state.firms[bill.firmId] || bill.firmSnapshot || DEFAULT_FIRMS.firm1;
      const t = bill.totals || computeBillTotals(bill);
      const m = computeBillCommissionMetrics(bill);
      const isUnpaid = m.isUnpaid;
      const summary = summarizeItemsForDisplay(bill);
      const commCellHtml = isUnpaid
        ? (m.lessAmount > 0
          ? `<strong class="${m.netCommission < 0 ? 'comm-net-negative' : 'comm-net-positive'}">${formatINR(m.netCommission)}</strong><br><small>2%: ${formatINR(m.grossCommission)} − ${formatINR(m.lessAmount)}</small>`
          : `<strong>${formatINR(m.netCommission)}</strong>`)
        : '—';

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="tabular"><strong>#${escapeHTML(bill.billNo)}</strong></td>
        <td class="tabular">${escapeHTML(formatDateDDMMYYYY(bill.date))}</td>
        <td>
          <span class="firm-mini-pill ${bill.firmId === 'firm2' ? 'firm-mini-2' : 'firm-mini-1'}">
            ${escapeHTML(firm.name)}
          </span>
        </td>
        <td>
          <span class="type-pill-inline ${isUnpaid ? 'badge-unpaid' : 'badge-tax-paid'}">
            ${isUnpaid ? 'UNPAID' : 'TAX PAID'}
          </span>
        </td>
        <td>
          <strong>${escapeHTML(bill.buyerName)}</strong>
        </td>
        <td>${escapeHTML(summary)}</td>
        <td class="num-col tabular">${formatQty(t.totalQty)}</td>
        <td class="num-col tabular">${formatINR(m.goodsValue)}</td>
        <td class="num-col tabular">${commCellHtml}</td>
        <td class="num-col tabular">${isUnpaid ? formatINR(m.apmcTax) : '—'}</td>
        <td class="num-col tabular">
          <strong>${formatINR(m.grandTotal)}</strong>
          ${t.less > 0 ? `<br><small>Disc: -${formatINR(t.less)}${t.lessMode === 'percent' && t.lessPercent > 0 ? ` (${t.lessPercent}%)` : ''}</small>` : ''}
        </td>
        <td class="actions-col">
          <div class="row-actions">
            <button type="button" class="btn btn-sm btn-secondary btn-view-bill" data-bill-id="${escapeHTML(bill.id)}">
              View / Print
            </button>
            <button type="button" class="btn btn-sm btn-outline btn-edit-bill" data-bill-id="${escapeHTML(bill.id)}">
              Edit
            </button>
            <button type="button" class="btn btn-sm btn-danger btn-delete-bill" data-bill-id="${escapeHTML(bill.id)}">
              Delete
            </button>
          </div>
        </td>
      `;
      els.ledgerTbody.appendChild(tr);
    });
  }

  /* ------------------------------------------------------------------------
     2% Unpaid Commission Tracker (Monthly & Yearly for Both Firms)
     ------------------------------------------------------------------------ */
  function createFirmStatBucket() {
    return { count: 0, goodsValue: 0, grossCommission: 0, lessAmount: 0, netCommission: 0 };
  }

  function createCombinedPeriodBucket(key, meta = {}) {
    return {
      key,
      ...meta,
      firm1: createFirmStatBucket(),
      firm2: createFirmStatBucket()
    };
  }

  function addBillToPeriodBucket(bucket, firmId, m) {
    const target = firmId === 'firm2' ? bucket.firm2 : bucket.firm1;
    target.count += 1;
    target.goodsValue = round2(target.goodsValue + m.goodsValue);
    target.grossCommission = round2(target.grossCommission + m.grossCommission);
    target.lessAmount = round2(target.lessAmount + m.lessAmount);
    target.netCommission = round2(target.netCommission + m.netCommission);
  }

  function mergePeriodBuckets(acc, bucket) {
    ['firm1', 'firm2'].forEach((fid) => {
      acc[fid].count += bucket[fid].count;
      acc[fid].goodsValue = round2(acc[fid].goodsValue + bucket[fid].goodsValue);
      acc[fid].grossCommission = round2(acc[fid].grossCommission + bucket[fid].grossCommission);
      acc[fid].lessAmount = round2(acc[fid].lessAmount + bucket[fid].lessAmount);
      acc[fid].netCommission = round2(acc[fid].netCommission + bucket[fid].netCommission);
    });
  }

  function getScopedBucketStats(bucket, firmScope) {
    if (firmScope === 'firm1') return { ...bucket.firm1 };
    if (firmScope === 'firm2') return { ...bucket.firm2 };
    return {
      count: bucket.firm1.count + bucket.firm2.count,
      goodsValue: round2(bucket.firm1.goodsValue + bucket.firm2.goodsValue),
      grossCommission: round2(bucket.firm1.grossCommission + bucket.firm2.grossCommission),
      lessAmount: round2(bucket.firm1.lessAmount + bucket.firm2.lessAmount),
      netCommission: round2(bucket.firm1.netCommission + bucket.firm2.netCommission)
    };
  }

  function formatFirmBucketCellHtml(stats, isDimmed) {
    const cls = isDimmed ? ' style="opacity:0.45;"' : '';
    const netCls = stats.netCommission < 0 ? 'comm-net-negative' : (stats.count > 0 ? 'comm-net-positive' : '');
    return `
      <td class="num-col tabular"${cls}>
        <strong class="${netCls}">${formatINR(stats.netCommission)}</strong>
        <span class="comm-sub-meta">2%: ${formatINR(stats.grossCommission)} &minus; ${formatINR(stats.lessAmount)} (${stats.count})</span>
      </td>
    `;
  }

  function getUnpaidCommissionRecords() {
    return state.bills
      .filter((bill) => bill && bill.billType === 'unpaid')
      .map((bill) => {
        const m = computeBillCommissionMetrics(bill);
        const ym = extractYearMonth(bill.date);
        return {
          bill,
          firmId: bill.firmId === 'firm2' ? 'firm2' : 'firm1',
          year: ym.year,
          month: ym.month,
          ym: ym.ym,
          metrics: m
        };
      });
  }

  function populateCommissionYearOptions(records) {
    if (!els.commFilterYear) return;
    const prevValue = els.commFilterYear.value;
    const currentYear = getTodayISO().slice(0, 4);
    const yearSet = new Set([currentYear]);
    records.forEach((r) => yearSet.add(r.year));

    const sortedYears = Array.from(yearSet).sort((a, b) => {
      if (a === 'Unknown') return 1;
      if (b === 'Unknown') return -1;
      return b.localeCompare(a);
    });

    els.commFilterYear.innerHTML =
      '<option value="all">All Years</option>' +
      sortedYears.map((y) => `<option value="${escapeHTML(y)}">${escapeHTML(y)}</option>`).join('');

    if (!commFilterYearInitialized) {
      commFilterYearInitialized = true;
      const latestRecordYear = sortedYears.find((y) => y !== 'Unknown' && records.some((r) => r.year === y));
      els.commFilterYear.value = latestRecordYear || currentYear;
    } else if (prevValue === 'all' || sortedYears.includes(prevValue)) {
      els.commFilterYear.value = prevValue;
    } else {
      els.commFilterYear.value = 'all';
    }
  }

  function buildCommissionReportData() {
    const records = getUnpaidCommissionRecords();
    populateCommissionYearOptions(records);

    const yearFilter = els.commFilterYear ? els.commFilterYear.value : 'all';
    const monthFilter = els.commFilterMonth ? els.commFilterMonth.value : 'all';
    const firmScope = els.commFilterFirm ? els.commFilterFirm.value : 'all';
    const showEmptyMonths = Boolean(els.commShowEmptyMonths && els.commShowEmptyMonths.checked);

    // 1. Yearly summary buckets across all years
    const yearlyMap = new Map();
    records.forEach((rec) => {
      if (!yearlyMap.has(rec.year)) {
        yearlyMap.set(rec.year, createCombinedPeriodBucket(rec.year, { year: rec.year }));
      }
      addBillToPeriodBucket(yearlyMap.get(rec.year), rec.firmId, rec.metrics);
    });

    const yearlyBuckets = Array.from(yearlyMap.values()).sort((a, b) => {
      if (a.year === 'Unknown') return 1;
      if (b.year === 'Unknown') return -1;
      return b.year.localeCompare(a.year);
    });

    // 2. Monthly summary buckets (filtered by Year, keeping both firms inside each bucket)
    const monthlyMap = new Map();
    if (yearFilter !== 'all' && yearFilter !== 'Unknown' && showEmptyMonths) {
      for (let m = 1; m <= 12; m += 1) {
        const mStr = String(m).padStart(2, '0');
        const ymKey = `${yearFilter}-${mStr}`;
        monthlyMap.set(ymKey, createCombinedPeriodBucket(ymKey, { year: yearFilter, month: mStr }));
      }
    }

    records.forEach((rec) => {
      if (yearFilter !== 'all' && rec.year !== yearFilter) return;
      if (!monthlyMap.has(rec.ym)) {
        monthlyMap.set(rec.ym, createCombinedPeriodBucket(rec.ym, { year: rec.year, month: rec.month }));
      }
      addBillToPeriodBucket(monthlyMap.get(rec.ym), rec.firmId, rec.metrics);
    });

    const monthlyBuckets = Array.from(monthlyMap.values()).sort((a, b) => {
      if (yearFilter !== 'all') {
        return a.month.localeCompare(b.month);
      }
      if (a.key === 'Unknown') return 1;
      if (b.key === 'Unknown') return -1;
      return b.key.localeCompare(a.key);
    });

    // 3. Period & bill-wise filtered records (Year + Month)
    const periodRecords = records.filter((rec) => {
      if (yearFilter !== 'all' && rec.year !== yearFilter) return false;
      if (monthFilter !== 'all' && rec.month !== monthFilter) return false;
      return true;
    });

    const firmScopedBills = periodRecords
      .filter((rec) => firmScope === 'all' || rec.firmId === firmScope)
      .sort((a, b) => {
        const dCmp = String(b.bill.date || '').localeCompare(String(a.bill.date || ''));
        if (dCmp !== 0) return dCmp;
        return parseNum(b.bill.billNo) - parseNum(a.bill.billNo);
      });

    return {
      records,
      yearFilter,
      monthFilter,
      firmScope,
      yearlyBuckets,
      monthlyBuckets,
      periodRecords,
      firmScopedBills
    };
  }

  function renderCommissionTracker() {
    if (!els.panelCommission) return;

    const report = buildCommissionReportData();
    const {
      records,
      yearFilter,
      monthFilter,
      firmScope,
      yearlyBuckets,
      monthlyBuckets,
      periodRecords,
      firmScopedBills
    } = report;

    if (els.commissionCountBadge) {
      els.commissionCountBadge.textContent = String(records.length);
    }

    const f1Name = (state.firms.firm1 && state.firms.firm1.name) || DEFAULT_FIRMS.firm1.name;
    const f2Name = (state.firms.firm2 && state.firms.firm2.name) || DEFAULT_FIRMS.firm2.name;

    // Update KPI cards from selected Year + Month scope
    const periodBucket = createCombinedPeriodBucket('period');
    periodRecords.forEach((rec) => addBillToPeriodBucket(periodBucket, rec.firmId, rec.metrics));
    const scopedTotal = getScopedBucketStats(periodBucket, firmScope);

    const periodDesc = [
      yearFilter === 'all' ? 'All Years' : `Year ${yearFilter}`,
      monthFilter === 'all' ? 'Full Year' : MONTH_NAMES[parseInt(monthFilter, 10) - 1],
      firmScope === 'firm1' ? f1Name : (firmScope === 'firm2' ? f2Name : 'Both Firms')
    ].join(' · ');

    els.commKpiNetLabel.textContent = `Net Commission (${yearFilter === 'all' ? 'All Time' : (monthFilter === 'all' ? yearFilter : `${MONTH_NAMES[parseInt(monthFilter, 10) - 1]} ${yearFilter}`)})`;
    els.commKpiNet.textContent = formatINR(scopedTotal.netCommission);
    els.commKpiNet.className = `kpi-value tabular ${scopedTotal.netCommission < 0 ? 'comm-net-negative' : ''}`;
    els.commKpiNetSub.textContent = `2%: ${formatINR(scopedTotal.grossCommission)} − Less: ${formatINR(scopedTotal.lessAmount)} · ${scopedTotal.count} bill(s)`;

    els.commKpiFirm1Label.textContent = `${f1Name} (Net)`;
    els.commKpiFirm1Net.textContent = formatINR(periodBucket.firm1.netCommission);
    els.commKpiFirm1Sub.textContent = `2%: ${formatINR(periodBucket.firm1.grossCommission)} − Less: ${formatINR(periodBucket.firm1.lessAmount)} (${periodBucket.firm1.count})`;

    els.commKpiFirm2Label.textContent = `${f2Name} (Net)`;
    els.commKpiFirm2Net.textContent = formatINR(periodBucket.firm2.netCommission);
    els.commKpiFirm2Sub.textContent = `2%: ${formatINR(periodBucket.firm2.grossCommission)} − Less: ${formatINR(periodBucket.firm2.lessAmount)} (${periodBucket.firm2.count})`;

    // 4th KPI: Active/Selected Month snapshot (current month or latest active month when Month='all')
    let snapYm = '';
    if (monthFilter !== 'all') {
      snapYm = yearFilter !== 'all' ? `${yearFilter}-${monthFilter}` : '';
    }
    if (monthFilter !== 'all' && yearFilter === 'all') {
      const monthRecs = periodRecords.slice().sort((a, b) => b.ym.localeCompare(a.ym));
      snapYm = monthRecs[0] ? monthRecs[0].ym : '';
    } else if (monthFilter === 'all') {
      const curYm = getTodayISO().slice(0, 7);
      const hasCurrent = records.some((r) => r.ym === curYm && (yearFilter === 'all' || r.year === yearFilter));
      if (hasCurrent) {
        snapYm = curYm;
      } else {
        const sortedActive = records
          .filter((r) => yearFilter === 'all' || r.year === yearFilter)
          .map((r) => r.ym)
          .sort((a, b) => b.localeCompare(a));
        snapYm = sortedActive[0] || curYm;
      }
    }
    const snapBucket = createCombinedPeriodBucket(snapYm);
    records.forEach((rec) => {
      if (snapYm ? rec.ym === snapYm : (monthFilter === 'all' || rec.month === monthFilter)) {
        addBillToPeriodBucket(snapBucket, rec.firmId, rec.metrics);
      }
    });
    const snapScoped = getScopedBucketStats(snapBucket, firmScope);
    const snapParts = snapYm.split('-');
    const snapTitle = snapParts.length === 2 ? formatMonthLabel(snapParts[0], snapParts[1]) : 'Selected Month';
    els.commKpiMonthLabel.textContent = `Monthly: ${snapTitle}`;
    els.commKpiMonthNet.textContent = formatINR(snapScoped.netCommission);
    els.commKpiMonthSub.textContent = `F1: ${formatINR(snapBucket.firm1.netCommission)} · F2: ${formatINR(snapBucket.firm2.netCommission)} (Less ${formatINR(snapScoped.lessAmount)})`;

    // Render Yearly Summary Table
    els.commYearlyTbody.innerHTML = '';
    els.commYearlyTfoot.innerHTML = '';
    els.commYearlyEmpty.classList.toggle('hidden', yearlyBuckets.length > 0);
    if (yearlyBuckets.length > 0) {
      const grandYearAcc = createCombinedPeriodBucket('all-years');
      yearlyBuckets.forEach((bucket) => {
        mergePeriodBuckets(grandYearAcc, bucket);
        const scoped = getScopedBucketStats(bucket, firmScope);
        const tr = document.createElement('tr');
        tr.className = `comm-row-clickable ${yearFilter === bucket.year ? 'comm-row-active' : ''}`;
        tr.dataset.year = bucket.year;
        const netCls = scoped.netCommission < 0 ? 'comm-net-negative' : 'comm-net-positive';
        tr.innerHTML = `
          <td><strong>${escapeHTML(bucket.year)}</strong></td>
          <td class="num-col tabular">${scoped.count}</td>
          <td class="num-col tabular">${formatINR(scoped.goodsValue)}</td>
          ${formatFirmBucketCellHtml(bucket.firm1, firmScope === 'firm2')}
          ${formatFirmBucketCellHtml(bucket.firm2, firmScope === 'firm1')}
          <td class="num-col tabular">${formatINR(scoped.grossCommission)}</td>
          <td class="num-col tabular comm-less-val">-${formatINR(scoped.lessAmount)}</td>
          <td class="num-col tabular"><span class="${netCls}">${formatINR(scoped.netCommission)}</span></td>
        `;
        els.commYearlyTbody.appendChild(tr);
      });

      const grandScoped = getScopedBucketStats(grandYearAcc, firmScope);
      els.commYearlyTfoot.innerHTML = `
        <tr>
          <td>Total (All Years)</td>
          <td class="num-col tabular">${grandScoped.count}</td>
          <td class="num-col tabular">${formatINR(grandScoped.goodsValue)}</td>
          ${formatFirmBucketCellHtml(grandYearAcc.firm1, firmScope === 'firm2')}
          ${formatFirmBucketCellHtml(grandYearAcc.firm2, firmScope === 'firm1')}
          <td class="num-col tabular">${formatINR(grandScoped.grossCommission)}</td>
          <td class="num-col tabular comm-less-val">-${formatINR(grandScoped.lessAmount)}</td>
          <td class="num-col tabular"><span class="${grandScoped.netCommission < 0 ? 'comm-net-negative' : 'comm-net-positive'}">${formatINR(grandScoped.netCommission)}</span></td>
        </tr>
      `;
    }

    // Render Monthly Summary Table
    els.commMonthlyTitle.textContent = yearFilter === 'all'
      ? 'Monthly 2% Commission Breakdown (All Years)'
      : `Monthly 2% Commission Breakdown (${yearFilter})`;
    els.commMonthlySubtitle.textContent = `Showing ${periodDesc} · Click any month row to filter bills below.`;

    els.commMonthlyTbody.innerHTML = '';
    els.commMonthlyTfoot.innerHTML = '';
    els.commMonthlyEmpty.classList.toggle('hidden', monthlyBuckets.length > 0);
    if (monthlyBuckets.length > 0) {
      const monthTotalAcc = createCombinedPeriodBucket('monthly-total');
      monthlyBuckets.forEach((bucket) => {
        mergePeriodBuckets(monthTotalAcc, bucket);
        const scoped = getScopedBucketStats(bucket, firmScope);
        const isSelectedMonth = monthFilter === bucket.month && (yearFilter === 'all' || yearFilter === bucket.year);
        const isEmptyRow = scoped.count === 0;
        const netCls = scoped.netCommission < 0 ? 'comm-net-negative' : (scoped.count > 0 ? 'comm-net-positive' : '');
        const tr = document.createElement('tr');
        tr.className = `comm-row-clickable ${isSelectedMonth ? 'comm-row-active' : ''} ${isEmptyRow ? 'comm-row-empty' : ''}`;
        tr.dataset.year = bucket.year;
        tr.dataset.month = bucket.month;
        tr.innerHTML = `
          <td><span class="comm-month-badge">${escapeHTML(formatMonthLabel(bucket.year, bucket.month))}</span></td>
          <td class="num-col tabular">${scoped.count}</td>
          <td class="num-col tabular">${formatINR(scoped.goodsValue)}</td>
          ${formatFirmBucketCellHtml(bucket.firm1, firmScope === 'firm2')}
          ${formatFirmBucketCellHtml(bucket.firm2, firmScope === 'firm1')}
          <td class="num-col tabular">${formatINR(scoped.grossCommission)}</td>
          <td class="num-col tabular comm-less-val">${scoped.lessAmount > 0 ? `-${formatINR(scoped.lessAmount)}` : formatINR(0)}</td>
          <td class="num-col tabular"><span class="${netCls}">${formatINR(scoped.netCommission)}</span></td>
        `;
        els.commMonthlyTbody.appendChild(tr);
      });

      const mTotScoped = getScopedBucketStats(monthTotalAcc, firmScope);
      els.commMonthlyTfoot.innerHTML = `
        <tr>
          <td>${yearFilter === 'all' ? 'All Months Total' : `${escapeHTML(yearFilter)} Annual Total`}</td>
          <td class="num-col tabular">${mTotScoped.count}</td>
          <td class="num-col tabular">${formatINR(mTotScoped.goodsValue)}</td>
          ${formatFirmBucketCellHtml(monthTotalAcc.firm1, firmScope === 'firm2')}
          ${formatFirmBucketCellHtml(monthTotalAcc.firm2, firmScope === 'firm1')}
          <td class="num-col tabular">${formatINR(mTotScoped.grossCommission)}</td>
          <td class="num-col tabular comm-less-val">-${formatINR(mTotScoped.lessAmount)}</td>
          <td class="num-col tabular"><span class="${mTotScoped.netCommission < 0 ? 'comm-net-negative' : 'comm-net-positive'}">${formatINR(mTotScoped.netCommission)}</span></td>
        </tr>
      `;
    }

    // Render Bill-Wise Commission & Less Statement
    els.commBillsTitle.textContent = `Unpaid Bill-Wise Commission Statement (${firmScopedBills.length})`;
    els.commBillsSubtitle.textContent = `Filter: ${periodDesc} · Less / Discount deducted from 2% Commission only.`;

    els.commBillsTbody.innerHTML = '';
    els.commBillsTfoot.innerHTML = '';
    els.commBillsEmpty.classList.toggle('hidden', firmScopedBills.length > 0);
    if (firmScopedBills.length > 0) {
      let sumGoods = 0;
      let sumGross = 0;
      let sumLess = 0;
      let sumNet = 0;

      firmScopedBills.forEach(({ bill, firmId, metrics }) => {
        const firm = resolveFirmForBill(bill);
        sumGoods = round2(sumGoods + metrics.goodsValue);
        sumGross = round2(sumGross + metrics.grossCommission);
        sumLess = round2(sumLess + metrics.lessAmount);
        sumNet = round2(sumNet + metrics.netCommission);

        const discBadge = metrics.lessMode === 'percent' && metrics.lessPercent > 0
          ? `<br><span class="comm-disc-pill">${metrics.lessPercent}% Less</span>`
          : '';
        const lessCell = metrics.lessAmount > 0
          ? `<span class="comm-less-val">-${formatINR(metrics.lessAmount)}</span>${discBadge}`
          : '—';
        const netCls = metrics.netCommission < 0 ? 'comm-net-negative' : 'comm-net-positive';

        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="tabular"><strong>#${escapeHTML(bill.billNo)}</strong></td>
          <td class="tabular">${escapeHTML(formatDateDDMMYYYY(bill.date))}</td>
          <td>
            <span class="firm-mini-pill ${firmId === 'firm2' ? 'firm-mini-2' : 'firm-mini-1'}">
              ${escapeHTML(firm.name)}
            </span>
          </td>
          <td>
            <strong>${escapeHTML(bill.buyerName || '—')}</strong>
          </td>
          <td class="num-col tabular">${formatINR(metrics.goodsValue)}</td>
          <td class="num-col tabular">${formatINR(metrics.grossCommission)}</td>
          <td class="num-col tabular">${lessCell}</td>
          <td class="num-col tabular"><span class="${netCls}">${formatINR(metrics.netCommission)}</span></td>
          <td class="actions-col">
            <div class="row-actions">
              <button type="button" class="btn btn-sm btn-secondary btn-comm-view-bill" data-bill-id="${escapeHTML(bill.id)}">View</button>
              <button type="button" class="btn btn-sm btn-outline btn-comm-edit-bill" data-bill-id="${escapeHTML(bill.id)}">Edit</button>
            </div>
          </td>
        `;
        els.commBillsTbody.appendChild(tr);
      });

      els.commBillsTfoot.innerHTML = `
        <tr>
          <td colspan="4">Filtered Bills Total (${firmScopedBills.length})</td>
          <td class="num-col tabular">${formatINR(sumGoods)}</td>
          <td class="num-col tabular">${formatINR(sumGross)}</td>
          <td class="num-col tabular comm-less-val">-${formatINR(sumLess)}</td>
          <td class="num-col tabular"><span class="${sumNet < 0 ? 'comm-net-negative' : 'comm-net-positive'}">${formatINR(sumNet)}</span></td>
          <td></td>
        </tr>
      `;
    }
  }

  function exportCommissionCsv() {
    const report = buildCommissionReportData();
    if (report.records.length === 0) {
      showToast('No Unpaid bills available to export Commission statement.', true);
      return;
    }

    const f1Name = (state.firms.firm1 && state.firms.firm1.name) || DEFAULT_FIRMS.firm1.name;
    const f2Name = (state.firms.firm2 && state.firms.firm2.name) || DEFAULT_FIRMS.firm2.name;
    const lines = [];

    lines.push(['APMC 2% COMMISSION TRACKER STATEMENT', `Scope: ${report.yearFilter} / Month: ${report.monthFilter} / Firm: ${report.firmScope}`].map(csvCell).join(','));
    lines.push('');

    lines.push([
      'YEARLY SUMMARY', 'Unpaid Bills', 'Goods Value',
      `${f1Name} Net`, `${f1Name} 2%`, `${f1Name} Less`,
      `${f2Name} Net`, `${f2Name} 2%`, `${f2Name} Less`,
      'Combined Gross 2%', 'Combined Less', 'Combined Net Commission'
    ].map(csvCell).join(','));
    report.yearlyBuckets.forEach((b) => {
      const s = getScopedBucketStats(b, report.firmScope);
      lines.push([
        b.year, s.count, s.goodsValue.toFixed(2),
        b.firm1.netCommission.toFixed(2), b.firm1.grossCommission.toFixed(2), b.firm1.lessAmount.toFixed(2),
        b.firm2.netCommission.toFixed(2), b.firm2.grossCommission.toFixed(2), b.firm2.lessAmount.toFixed(2),
        s.grossCommission.toFixed(2), s.lessAmount.toFixed(2), s.netCommission.toFixed(2)
      ].map(csvCell).join(','));
    });

    lines.push('');
    lines.push([
      'MONTHLY SUMMARY', 'Unpaid Bills', 'Goods Value',
      `${f1Name} Net`, `${f1Name} 2%`, `${f1Name} Less`,
      `${f2Name} Net`, `${f2Name} 2%`, `${f2Name} Less`,
      'Scoped Gross 2%', 'Scoped Less', 'Scoped Net Commission'
    ].map(csvCell).join(','));
    report.monthlyBuckets.forEach((b) => {
      const s = getScopedBucketStats(b, report.firmScope);
      lines.push([
        formatMonthLabel(b.year, b.month), s.count, s.goodsValue.toFixed(2),
        b.firm1.netCommission.toFixed(2), b.firm1.grossCommission.toFixed(2), b.firm1.lessAmount.toFixed(2),
        b.firm2.netCommission.toFixed(2), b.firm2.grossCommission.toFixed(2), b.firm2.lessAmount.toFixed(2),
        s.grossCommission.toFixed(2), s.lessAmount.toFixed(2), s.netCommission.toFixed(2)
      ].map(csvCell).join(','));
    });

    lines.push('');
    lines.push(['BILL-WISE BREAKDOWN', 'Date', 'Firm', 'Buyer', 'Goods Value', '2% Commission', 'Less / Discount', 'Less %', 'Net Commission'].map(csvCell).join(','));
    report.firmScopedBills.forEach(({ bill, metrics }) => {
      const firm = resolveFirmForBill(bill);
      lines.push([
        `#${bill.billNo}`,
        formatDateDDMMYYYY(bill.date),
        firm.name,
        bill.buyerName || '',
        metrics.goodsValue.toFixed(2),
        metrics.grossCommission.toFixed(2),
        metrics.lessAmount.toFixed(2),
        metrics.lessMode === 'percent' && metrics.lessPercent > 0 ? `${metrics.lessPercent}%` : '',
        metrics.netCommission.toFixed(2)
      ].map(csvCell).join(','));
    });

    const csvContent = '\uFEFF' + lines.join('\r\n');
    downloadFile(csvContent, `apmc-commission-tracker-${getTodayISO()}.csv`, 'text/csv;charset=utf-8;');
    showToast(`Exported Commission statement (${report.firmScopedBills.length} bill(s)).`);
  }

  function refreshAllDerivedViews() {
    refreshDatalists();
    renderFirmUI();
    renderLedger();
    renderCommissionTracker();
    updateGtcoStockCountBadge();
  }

  /* ------------------------------------------------------------------------
     A4 Invoice Rendering & Print Preview
     ------------------------------------------------------------------------ */
  function resolveFirmForBill(bill) {
    const liveFirm = state.firms[bill.firmId];
    if (liveFirm) return liveFirm;
    return bill.firmSnapshot || getActiveFirm();
  }

  function renderA4Invoice(bill) {
    const firm = resolveFirmForBill(bill);
    const t = bill.totals || computeBillTotals(bill);
    const isUnpaid = bill.billType === 'unpaid';
    const items = t.computedItems || bill.items || [];

    const fillerCount = Math.max(0, 6 - items.length);
    const colCount = isUnpaid ? 7 : 6;

    const itemRowsHtml = items.map((item, idx) => `
      <tr>
        <td class="center-col tabular">${idx + 1}</td>
        <td>${escapeHTML(item.commodity)}</td>
        ${isUnpaid ? `<td>${escapeHTML(item.farmerName || '—')}</td>` : ''}
        <td class="num-col tabular">${formatBags(item.bags)}</td>
        <td class="num-col tabular">${formatQty(item.netQty)}</td>
        <td class="num-col tabular">${formatINR(item.rate)}</td>
        <td class="num-col tabular">${formatINR(item.value)}</td>
      </tr>
    `).join('');

    const fillerRowsHtml = Array.from({ length: fillerCount }, () => `
      <tr class="inv-filler-row">
        ${Array.from({ length: colCount }, () => '<td></td>').join('')}
      </tr>
    `).join('');

    const unpaidCalcRows = isUnpaid ? `
      <tr class="inv-apmc-row">
        <td>Add: APMC Trader Commission (2.00%)</td>
        <td class="num-col tabular">${formatINR(t.commission)}</td>
      </tr>
      <tr class="inv-apmc-row">
        <td>Add: APMC Tax / Market Fee (0.60%)</td>
        <td class="num-col tabular">${formatINR(t.apmcTax)}</td>
      </tr>
    ` : '';

    const partySectionHtml = `
      <div class="inv-party-single">
        <div class="inv-kv-line"><span class="inv-k">M/s.:</span><span class="inv-v"><strong>${escapeHTML(bill.buyerName || '—')}</strong></span></div>
        ${!isUnpaid && bill.brokerName ? `<div class="inv-kv-line"><span class="inv-k">Sales Through Broker:</span><span class="inv-v">${escapeHTML(bill.brokerName)}</span></div>` : ''}
      </div>
    `;

    const bottomLeftHtml = isUnpaid ? `
      <div class="inv-apmc-summary-box">
        <div>
          <div class="inv-freight-title">Farmer Produce Summary</div>
          <div class="inv-kv-line"><span class="inv-k">Total Lots / Entries:</span><span class="inv-v tabular">${items.length}</span></div>
          <div class="inv-kv-line"><span class="inv-k">Total Bags:</span><span class="inv-v tabular">${formatBags(t.totalBags)}</span></div>
          <div class="inv-kv-line"><span class="inv-k">Total Net Quantity:</span><span class="inv-v tabular"><strong>${formatQty(t.totalQty)} Qntl</strong></span></div>
        </div>
        <div class="inv-apmc-note">
          APMC Trader Commission (2.00%) and APMC Tax / Market Fee (0.60%) are calculated on Total Value of Goods.
        </div>
      </div>
    ` : `
      <div class="inv-apmc-summary-box">
        <div>
          <div class="inv-freight-title">Bill Quantity Summary</div>
          <div class="inv-kv-line"><span class="inv-k">Total Commodities:</span><span class="inv-v tabular">${items.length}</span></div>
          <div class="inv-kv-line"><span class="inv-k">Total Bags:</span><span class="inv-v tabular">${formatBags(t.totalBags)}</span></div>
          <div class="inv-kv-line"><span class="inv-k">Total Net Quantity:</span><span class="inv-v tabular"><strong>${formatQty(t.totalQty)} Qntl</strong></span></div>
        </div>
        <div class="inv-delivery-note">
          Tax-Paid Resale Bill &middot; Goods despatched at Buyer's risk only.
        </div>
      </div>
    `;

    const legacyAddLorryAdvRow = !isUnpaid && t.addLorryAdv > 0 ? `
      <tr>
        <td>Add Lorry F. Adv.</td>
        <td class="num-col tabular">${formatINR(t.addLorryAdv)}</td>
      </tr>
    ` : '';

    const lessLabel = t.lessMode === 'percent' && t.lessPercent > 0
      ? `Less / Discount (${t.lessPercent}%)`
      : 'Less / Discount';

    els.a4Sheet.innerHTML = `
      <div class="inv-firm-header">
        <h2>${escapeHTML(firm.name)}</h2>
      </div>

      <div class="inv-meta-strip">
        <span><strong>Bill No.:</strong> <span class="tabular">${escapeHTML(bill.billNo)}</span></span>
        <span class="inv-bill-badge ${isUnpaid ? 'badge-unpaid' : 'badge-tax-paid'}">
          ${isUnpaid ? 'UNPAID BILL (FARMER PRODUCE / APMC TAX PAYABLE)' : 'TAX PAID BILL'}
        </span>
        <span><strong>Date:</strong> <span class="tabular">${escapeHTML(formatDateDDMMYYYY(bill.date))}</span></span>
      </div>

      ${partySectionHtml}

      <table class="inv-items-table">
        <thead>
          <tr>
            <th class="center-col" style="width: 42px;">Sl.No.</th>
            <th>Name of the Commodity</th>
            ${isUnpaid ? '<th>Farmer Name</th>' : ''}
            <th class="num-col" style="width: 58px;">Bags</th>
            <th class="num-col" style="width: 86px;">Net Qty (Qntl)</th>
            <th class="num-col" style="width: 96px;">Rate / Qntl (₹)</th>
            <th class="num-col" style="width: 112px;">Value of Goods (₹)</th>
          </tr>
        </thead>
        <tbody>
          ${itemRowsHtml}
          ${fillerRowsHtml}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="${isUnpaid ? 3 : 2}" class="num-col">Total</td>
            <td class="num-col tabular">${formatBags(t.totalBags)}</td>
            <td class="num-col tabular">${formatQty(t.totalQty)} Qntl</td>
            <td></td>
            <td class="num-col tabular">${formatINR(t.subtotal)}</td>
          </tr>
        </tfoot>
      </table>

      <div class="inv-bottom-split">
        ${bottomLeftHtml}

        <div>
          <table class="inv-calc-table">
            <tbody>
              <tr>
                <td>Subtotal (Value of Goods)</td>
                <td class="num-col tabular"><strong>${formatINR(t.subtotal)}</strong></td>
              </tr>
              ${unpaidCalcRows}
              ${legacyAddLorryAdvRow}
              <tr>
                <td>Phone &amp; Postage</td>
                <td class="num-col tabular">${formatINR(t.phonePostage)}</td>
              </tr>
              <tr>
                <td>Others</td>
                <td class="num-col tabular">${formatINR(t.others)}</td>
              </tr>
              <tr class="inv-total-row">
                <td>Total</td>
                <td class="num-col tabular">${formatINR(t.preLessTotal)}</td>
              </tr>
              <tr>
                <td>${escapeHTML(lessLabel)}</td>
                <td class="num-col tabular">${formatINR(t.less)}</td>
              </tr>
              <tr class="inv-grand-row">
                <td>GRAND TOTAL</td>
                <td class="num-col tabular">${formatINR(t.grandTotal)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="inv-words-row">
        <strong>Total Rupees (in words):</strong> ${escapeHTML(t.amountInWords)}
      </div>

      <div class="inv-footer-grid">
        <div class="inv-terms-box">
          <div class="inv-box-heading">
            <span>Terms &amp; Conditions</span>
            <span>E. &amp; O.E.</span>
          </div>
          <ol class="inv-terms-list">
            <li>We are not responsible for any Payments made without our authority letter.</li>
            <li>Goods are despatched at Buyer's risk only.</li>
          </ol>
        </div>
      </div>

      <div class="inv-sign-strip">
        <div>Purchaser's Sign.</div>
        <div class="inv-sign-right">${escapeHTML(formatForSignature(firm.name))}</div>
      </div>
    `;
  }

  function openPrintModalForBill(bill, isDraft = false) {
    const firm = resolveFirmForBill(bill);
    els.printPreviewTitle.textContent = isDraft
      ? 'A4 Bill Print Preview (Unsaved Draft)'
      : `A4 Bill Print Preview — Bill #${bill.billNo || 'Draft'}`;
    els.printPreviewSubtitle.textContent = `${firm.name} · ${bill.billType === 'unpaid' ? 'Unpaid Bill' : 'Tax Paid Bill'}`;
    renderA4Invoice(bill);
    openModal('modal-print-preview');
  }

  function previewCurrentDraft() {
    const draft = readFormDraft();
    const totals = computeBillTotals(draft);
    const activeFirm = getActiveFirm();
    const previewBill = {
      ...draft,
      items: totals.computedItems,
      totals,
      firmSnapshot: { id: activeFirm.id, name: activeFirm.name }
    };
    openPrintModalForBill(previewBill, true);
  }

  /* ------------------------------------------------------------------------
     Firm Settings Modal
     ------------------------------------------------------------------------ */
  function populateFirmSettingsForm(firmId) {
    settingsFirmId = firmId === 'firm2' ? 'firm2' : 'firm1';
    const firm = state.firms[settingsFirmId];

    els.settingsTabFirm1.classList.toggle('active', settingsFirmId === 'firm1');
    els.settingsTabFirm2.classList.toggle('active', settingsFirmId === 'firm2');

    els.cfgFirmName.value = firm.name || '';
    els.cfgNextTaxPaid.value = String(firm.nextTaxPaidNo || 1);
    els.cfgNextUnpaid.value = String(firm.nextUnpaidNo || 1);
  }

  function saveFirmSettingsForm(event) {
    event.preventDefault();
    const name = String(els.cfgFirmName.value || '').trim();
    if (!name) {
      showToast('Shop / Firm Name cannot be empty.', true);
      els.cfgFirmName.focus();
      return;
    }

    state.firms[settingsFirmId] = {
      id: settingsFirmId,
      name,
      nextTaxPaidNo: Math.max(1, parseInt(els.cfgNextTaxPaid.value, 10) || 1),
      nextUnpaidNo: Math.max(1, parseInt(els.cfgNextUnpaid.value, 10) || 1)
    };

    saveState();
    refreshAllDerivedViews();
    closeModal('modal-firm-settings');
    showToast(`Saved settings for ${name}.`);
  }

  /* ------------------------------------------------------------------------
     CSV Export & JSON Backup / Restore
     ------------------------------------------------------------------------ */
  function csvCell(val) {
    const str = String(val ?? '');
    return `"${str.replace(/"/g, '""')}"`;
  }

  function downloadFile(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportFilteredCsv() {
    const filtered = getFilteredBills();
    if (filtered.length === 0) {
      showToast('No bills in the current filter to export.', true);
      return;
    }

    const headers = [
      'Firm',
      'Bill Type',
      'Bill No.',
      'Date',
      'Buyer Trader',
      'Farmers/Commodities',
      'Total Bags',
      'Total Qntl',
      'Value of Goods',
      '2% Commission',
      'Net Commission (After Less)',
      '0.60% APMC Tax',
      'Less / Discount',
      'Grand Total'
    ];

    const rows = filtered.map((bill) => {
      const firm = resolveFirmForBill(bill);
      const t = bill.totals || computeBillTotals(bill);
      const m = computeBillCommissionMetrics(bill);
      const isUnpaid = m.isUnpaid;
      const discText = t.lessMode === 'percent' && t.lessPercent > 0
        ? `${t.less.toFixed(2)} (${t.lessPercent}%)`
        : t.less.toFixed(2);
      return [
        firm.name,
        isUnpaid ? 'Unpaid' : 'Tax Paid',
        bill.billNo,
        formatDateDDMMYYYY(bill.date),
        bill.buyerName,
        summarizeItemsForDisplay(bill),
        formatBags(t.totalBags),
        formatQty(t.totalQty),
        m.goodsValue.toFixed(2),
        m.grossCommission.toFixed(2),
        m.netCommission.toFixed(2),
        m.apmcTax.toFixed(2),
        discText,
        m.grandTotal.toFixed(2)
      ].map(csvCell).join(',');
    });

    const csvContent = '\uFEFF' + [headers.map(csvCell).join(','), ...rows].join('\r\n');
    downloadFile(csvContent, `apmc-bills-ledger-${getTodayISO()}.csv`, 'text/csv;charset=utf-8;');
    showToast(`Exported ${filtered.length} bill(s) to CSV.`);
  }

  function backupAllJson() {
    const payload = {
      app: 'apmc-billing-portal',
      version: 1,
      exportedAt: new Date().toISOString(),
      activeFirmId: state.activeFirmId,
      firms: state.firms,
      bills: state.bills
    };
    downloadFile(
      JSON.stringify(payload, null, 2),
      `apmc-billing-backup-${getTodayISO()}.json`,
      'application/json;charset=utf-8;'
    );
    showToast(`Downloaded JSON backup (${state.bills.length} bill(s)).`);
  }

  function handleRestoreJsonFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        if (parsed && typeof parsed === 'object' && (parsed.app === 'gtco-apmc-unified-backup' || (parsed.gtco_stock_tracker_v6 && typeof parsed.gtco_stock_tracker_v6 === 'object') || (parsed.apmc_billing_portal_v1 && typeof parsed.apmc_billing_portal_v1 === 'object') || Array.isArray(parsed.inwardLots))) {
          if (!window.GtcoSyncEngine) {
            showToast('Sync engine unavailable. Reload the page.', true);
            return;
          }
          const gLots = parsed.gtco_stock_tracker_v6 && Array.isArray(parsed.gtco_stock_tracker_v6.inwardLots)
            ? parsed.gtco_stock_tracker_v6.inwardLots.length
            : (Array.isArray(parsed.inwardLots) ? parsed.inwardLots.length : 0);
          const aBills = parsed.apmc_billing_portal_v1 && Array.isArray(parsed.apmc_billing_portal_v1.bills)
            ? parsed.apmc_billing_portal_v1.bills.length
            : 0;
          askInPageConfirm({
            title: 'Restore Unified Backup?',
            message: `This backup contains ${gLots} GTCO stock lot(s) and ${aBills} APMC bill(s). Restoring replaces local data on this device.`,
            confirmText: 'Restore Data',
            danger: true,
            onConfirm: () => {
              suppressCloudMark = true;
              try {
                const res = window.GtcoSyncEngine.applyBackupObject(parsed);
                loadState();
                resetBillForm({ keepFirm: true, keepType: true });
                refreshAllDerivedViews();
                showToast(`Restored ${res.gtcoLots} lot(s) & ${res.apmcBills} bill(s).`);
              } catch (err) {
                showToast((err && err.message) || 'Could not restore backup file.', true);
              } finally {
                suppressCloudMark = false;
              }
            }
          });
          return;
        }
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.bills) || !parsed.firms) {
          showToast('Invalid backup file: expected APMC Billing Portal or GTCO Unified JSON.', true);
          return;
        }
        const defaults = cloneDefaults();
        const restoredFirms = {
          firm1: mergeFirm(defaults.firm1, parsed.firms.firm1),
          firm2: mergeFirm(defaults.firm2, parsed.firms.firm2)
        };
        const restoredBills = parsed.bills.map((bill) => {
          const clean = sanitizeSavedBill(bill);
          const totals = computeBillTotals(clean);
          return {
            ...clean,
            firmId: clean.firmId === 'firm2' ? 'firm2' : 'firm1',
            billType: clean.billType === 'unpaid' ? 'unpaid' : 'tax_paid',
            items: totals.computedItems,
            totals
          };
        });

        askInPageConfirm({
          title: 'Restore Backup JSON',
          message: `This will replace your current portal data with ${restoredBills.length} bill(s) and firm settings from "${file.name}". Continue?`,
          confirmText: 'Restore Backup',
          danger: false,
          onConfirm: () => {
            state = {
              activeFirmId: parsed.activeFirmId === 'firm2' ? 'firm2' : 'firm1',
              firms: restoredFirms,
              bills: restoredBills
            };
            saveState();
            resetBillForm({ keepFirm: true, keepType: true });
            refreshAllDerivedViews();
            showToast(`Restored ${restoredBills.length} bill(s) and firm settings.`);
          }
        });
      } catch (err) {
        showToast('Could not parse JSON backup file.', true);
      } finally {
        els.restoreJsonInput.value = '';
      }
    };
    reader.readAsText(file);
  }

  /* ------------------------------------------------------------------------
     GTCO Stock Tracker Integration (Shared Domain localStorage Sync)
     ------------------------------------------------------------------------ */
  function loadGtcoRawState() {
    for (const key of GTCO_STORAGE_KEYS) {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.inwardLots)) {
          return { key, data: parsed };
        }
      } catch (err) {
        // Skip unreadable key
      }
    }
    return null;
  }

  function mapGtcoCommodityName(comm) {
    if (!comm) return 'Unknown Commodity';
    const id = String(comm.id || '').toLowerCase();
    const combined = `${comm.name || ''} ${comm.localName || ''}`;
    if (id === 'comm_tr' || /pigeon\s*pea|toor|tuvar|\btur\b/i.test(combined)) return 'Tur (Pigeon Pea)';
    if (id === 'comm_mg' || /green\s*gram|moong/i.test(combined)) return 'Moong';
    if (id === 'comm_ud' || /black\s*gram|urad/i.test(combined)) return 'Urad';
    if (id === 'comm_ch' || /bengal\s*gram|chana/i.test(combined)) return 'Chana (Bengal Gram)';
    if (/soyabean|soybean/i.test(combined)) return 'Soyabean';
    if (comm.localName && comm.name && comm.localName.toLowerCase() !== comm.name.toLowerCase()) {
      return `${comm.localName} (${comm.name})`;
    }
    return comm.name || comm.localName || 'Unknown Commodity';
  }

  function getGtcoStockData() {
    const loaded = loadGtcoRawState();
    if (!loaded) {
      return { found: false, storageKey: GTCO_STORAGE_KEYS[0], shops: [], entries: [] };
    }

    const gtco = loaded.data;
    const masters = gtco.masters || {};
    const farmers = masters.farmers || [];
    const commodities = masters.commodities || [];
    const shops = masters.shops || [];
    const locations = masters.locations || [];
    const buyers = masters.buyers || [];
    const outwardDispatches = gtco.outwardDispatches || [];

    const farmerMap = new Map(farmers.map((f) => [f.id, f]));
    const commMap = new Map(commodities.map((c) => [c.id, c]));
    const shopMap = new Map(shops.map((s) => [s.id, s]));
    const locMap = new Map(locations.map((l) => [l.id, l]));
    const buyerMap = new Map(buyers.map((b) => [b.id, b]));

    const entries = [];

    (gtco.inwardLots || []).forEach((lot) => {
      if (!lot) return;
      const comm = commMap.get(lot.commodityId);
      const commodityName = mapGtcoCommodityName(comm);
      const unitKg = parseNum(lot.weighUnitKg) || (comm && parseNum(comm.unitKg)) || 50;

      const outwardBags = outwardDispatches
        .filter((o) => o && o.lotId === lot.lotId)
        .reduce((sum, o) => sum + (parseNum(o.bags) || 0), 0);

      const isSold = lot.status === 'Sold';
      const isWeighed = lot.status === 'Weighed (Not Sold)';
      const baseBags = (isWeighed || isSold) && parseNum(lot.weighedBags) > 0
        ? parseNum(lot.weighedBags)
        : parseNum(lot.unweighedBags);
      const availBags = Math.max(0, round2(baseBags - outwardBags));
      const bags = isSold ? Math.max(availBags, parseNum(lot.weighedBags) || parseNum(lot.unweighedBags)) : availBags;
      const baseInitialKg = parseNum(lot.initialWeighedNetKg) > 0 ? parseNum(lot.initialWeighedNetKg) : round2(baseBags * unitKg);
      const initialWeighedKg = baseBags > 0 ? round2((bags / baseBags) * baseInitialKg) : round2(bags * unitKg);
      const currentKgRaw = isSold
        ? (parseNum(lot.soldNetKg) > 0 ? parseNum(lot.soldNetKg) : initialWeighedKg)
        : (parseNum(lot.currentNetKg) > 0 ? (baseBags > 0 ? round2((bags / baseBags) * parseNum(lot.currentNetKg)) : parseNum(lot.currentNetKg)) : initialWeighedKg);
      const netQtyQntl = round3(currentKgRaw / 100);
      const weighedNetQtyQntl = round3(initialWeighedKg / 100);
      const weighedRatePerQtl = parseNum(lot.weighedRatePerQtl) || parseNum(lot.purchaseRatePerQtl) || 0;

      const farmer = farmerMap.get(lot.farmerId);
      const farmerName = lot.sourceType === 'market'
        ? (lot.purchaseSource ? `Market: ${lot.purchaseSource}` : 'Own Market Purchase')
        : ((farmer && farmer.name) ? farmer.name : 'Unknown Farmer');
      const farmerSub = lot.sourceType === 'market'
        ? 'Market Purchase'
        : ((farmer && farmer.village) ? farmer.village : '');

      const shopId = lot.currentShopId || lot.shopId || '';
      const shop = shopMap.get(shopId);
      const loc = locMap.get(lot.locationId);
      const buyer = lot.buyerId ? buyerMap.get(lot.buyerId) : null;

      entries.push({
        uid: `lot_${lot.lotId}`,
        sourceKind: 'inward',
        targetType: 'farmer',
        targetId: lot.lotId || '',
        lotId: lot.lotId || '—',
        farmerName,
        farmerSub,
        commodityName,
        shopId,
        shopName: shop ? (shop.shortName || shop.name) : (shopId || 'Shop'),
        locationName: loc ? loc.name : '',
        bags,
        unitKg,
        netQtyQntl,
        weighedNetQtyQntl,
        weighedRatePerQtl,
        ratePerQtl: isSold && parseNum(lot.ratePerQtl) > 0 ? parseNum(lot.ratePerQtl) : 0,
        buyerName: isSold && buyer ? buyer.name : '',
        status: lot.status || 'Stored (Unweighed)',
        isSold,
        isWeighed,
        isActive: !isSold && bags > 0,
        isEstimated: !isWeighed && !isSold,
        dateTime: lot.weighedDateTime || lot.arrivalDateTime || ''
      });
    });

    (gtco.shopStockLots || []).forEach((sl) => {
      if (!sl) return;
      const comm = commMap.get(sl.commodityId);
      const commodityName = mapGtcoCommodityName(comm);
      const unitKg = parseNum(sl.bagSizeKg) || 50;
      const bags = parseNum(sl.bags);
      const isSold = sl.status === 'Sold';
      const totalKg = parseNum(sl.totalKg) > 0 ? parseNum(sl.totalKg) : round2(bags * unitKg);
      const initialKg = parseNum(sl.initialWeighedNetKg) > 0 ? parseNum(sl.initialWeighedNetKg) : totalKg;
      const activeKg = isSold && parseNum(sl.soldNetKg) > 0 ? parseNum(sl.soldNetKg) : totalKg;
      const netQtyQntl = round3(activeKg / 100);
      const weighedNetQtyQntl = round3(initialKg / 100);
      const weighedRatePerQtl = parseNum(sl.weighedRatePerQtl) || 0;
      const shopId = sl.shopId || '';
      const shop = shopMap.get(shopId);
      const loc = locMap.get(sl.locationId);
      const buyer = sl.buyerId ? buyerMap.get(sl.buyerId) : null;

      entries.push({
        uid: `shop_${sl.id || sl.shopLotId}`,
        sourceKind: 'shop',
        targetType: 'shop',
        targetId: sl.id || '',
        lotId: sl.shopLotId || '—',
        farmerName: 'SHOP OWNER (50kg Conv.)',
        farmerSub: 'Converted Loose Stock',
        commodityName,
        shopId,
        shopName: shop ? (shop.shortName || shop.name) : (shopId || 'Shop'),
        locationName: loc ? loc.name : '',
        bags,
        unitKg,
        netQtyQntl,
        weighedNetQtyQntl,
        weighedRatePerQtl,
        ratePerQtl: isSold && parseNum(sl.ratePerQtl) > 0 ? parseNum(sl.ratePerQtl) : 0,
        buyerName: isSold && buyer ? buyer.name : '',
        status: sl.status || 'Weighed (Not Sold)',
        isSold,
        isWeighed: !isSold,
        isActive: !isSold && bags > 0,
        isEstimated: false,
        dateTime: sl.dateTime || ''
      });
    });

    return { found: true, storageKey: loaded.key, shops, entries };
  }

  function updateGtcoStockCountBadge() {
    const { found, entries } = getGtcoStockData();
    const activeCount = entries.filter((e) => e.isActive).length;
    if (els.gtcoStockCountBadge) {
      els.gtcoStockCountBadge.textContent = found ? String(activeCount) : '0';
    }
  }

  function populateGtcoShopFilter(shops) {
    const prev = els.gtcoFilterShop.value || 'all';
    els.gtcoFilterShop.innerHTML = '<option value="all">All Shops &amp; Godown</option>' +
      shops.map((s) => `<option value="${escapeHTML(s.id)}">${escapeHTML(s.shortName || s.name)}</option>`).join('');
    if (prev === 'all' || shops.some((s) => s.id === prev)) {
      els.gtcoFilterShop.value = prev;
    }
  }

  function renderGtcoStockModal() {
    const { found, storageKey, shops, entries } = getGtcoStockData();
    populateGtcoShopFilter(shops);

    const activeCount = entries.filter((e) => e.isActive).length;
    const weighedCount = entries.filter((e) => e.isActive && e.isWeighed).length;
    const unweighedCount = entries.filter((e) => e.isActive && !e.isWeighed).length;
    const soldCount = entries.filter((e) => e.isSold).length;

    if (found && entries.length > 0 && activeCount === 0 && !gtcoStatusFilterTouched && els.gtcoFilterStatus.value === 'active') {
      els.gtcoFilterStatus.value = 'all';
    }

    if (found) {
      els.gtcoSyncStatus.className = 'gtco-sync-banner synced';
      els.gtcoSyncStatus.innerHTML = `
        <span>&#9989; Live synced with GTCO Stock Tracker: <strong>${activeCount} active lot(s)</strong> (${weighedCount} weighed · ${unweighedCount} stored unweighed${soldCount > 0 ? ` · ${soldCount} sold` : ''})</span>
        <span>Total entries in tracker: ${entries.length}</span>
      `;
      els.gtcoSyncKeyInfo.innerHTML = `Synced via shared storage (<code>${escapeHTML(storageKey)}</code>)`;
    } else {
      els.gtcoSyncStatus.className = 'gtco-sync-banner empty';
      els.gtcoSyncStatus.innerHTML = `
        <span>&#9432; No GTCO Stock Tracker entries found in this browser's storage yet.</span>
        <span>Click <strong>Open GTCO Stock Tracker</strong> to view &amp; pick live stock, or import a JSON backup.</span>
      `;
      els.gtcoSyncKeyInfo.innerHTML = `Waiting for shared storage (<code>gtco_stock_tracker_v6</code>)`;
    }

    const query = String(els.gtcoSearch.value || '').trim().toLowerCase();
    const shopFilter = els.gtcoFilterShop.value;
    const statusFilter = els.gtcoFilterStatus.value;

    const filtered = entries.filter((entry) => {
      if (shopFilter !== 'all' && entry.shopId !== shopFilter) return false;
      if (statusFilter === 'active' && !entry.isActive) return false;
      if (statusFilter === 'weighed' && !(entry.isActive && entry.isWeighed)) return false;
      if (statusFilter === 'unweighed' && !(entry.isActive && !entry.isWeighed)) return false;
      if (statusFilter === 'sold' && !entry.isSold) return false;

      if (query) {
        const hay = [
          entry.lotId,
          entry.farmerName,
          entry.farmerSub,
          entry.commodityName,
          entry.shopName,
          entry.locationName,
          entry.status
        ].join(' ').toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    els.gtcoStockTbody.innerHTML = '';
    els.gtcoEmptyState.classList.toggle('hidden', filtered.length > 0);
    if (!found) {
      els.gtcoEmptyTitle.textContent = 'No GTCO Stock Tracker data found in this browser.';
    } else {
      els.gtcoEmptyTitle.textContent = 'No matching GTCO Stock Tracker lots found.';
    }

    const inBillRowMap = new Map();
    formItems.forEach((r, idx) => {
      if (!r || !r.gtcoLotId) return;
      if (!inBillRowMap.has(r.gtcoLotId)) inBillRowMap.set(r.gtcoLotId, []);
      inBillRowMap.get(r.gtcoLotId).push(idx + 1);
    });

    const visibleUids = new Set(filtered.map((e) => e.uid));
    filtered.forEach((entry) => {
      const statusCls = entry.isSold
        ? 'gtco-status-sold'
        : (entry.isWeighed ? 'gtco-status-weighed' : 'gtco-status-unweighed');
      const isChecked = gtcoSelectedUids.has(entry.uid);
      const usedRows = inBillRowMap.get(entry.lotId) || [];

      const tr = document.createElement('tr');
      tr.className = `gtco-stock-row ${isChecked ? 'gtco-row-selected' : ''}`;
      tr.dataset.gtcoUid = entry.uid;
      tr.innerHTML = `
        <td class="center-col gtco-chk-cell">
          <input type="checkbox" class="gtco-select-chk" data-gtco-uid="${escapeHTML(entry.uid)}" ${isChecked ? 'checked' : ''} aria-label="Select ${escapeHTML(entry.lotId)}">
        </td>
        <td>
          <span class="gtco-lot-badge ${entry.sourceKind === 'shop' ? 'shop-lot' : ''}">${escapeHTML(entry.lotId)}</span>
          ${usedRows.length > 0 ? `<br><span class="gtco-in-bill-pill">In Bill (Row #${usedRows.join(', #')})</span>` : ''}
        </td>
        <td>
          <strong>${escapeHTML(entry.farmerName)}</strong>
          ${entry.farmerSub ? `<br><small>${escapeHTML(entry.farmerSub)}</small>` : ''}
        </td>
        <td><strong>${escapeHTML(entry.commodityName)}</strong></td>
        <td>
          ${escapeHTML(entry.shopName)}
          ${entry.locationName ? `<br><small>${escapeHTML(entry.locationName)}</small>` : ''}
        </td>
        <td class="num-col tabular"><strong>${formatBags(entry.bags)}</strong> <small>(${entry.unitKg}kg)</small></td>
        <td class="num-col tabular">
          <strong>${formatQty(entry.netQtyQntl)}</strong>
          ${entry.weighedNetQtyQntl > 0 && round2(entry.weighedNetQtyQntl * 100) !== round2(entry.netQtyQntl * 100) ? `<br><small>(wgh: ${formatQty(entry.weighedNetQtyQntl)})</small>` : ''}
          ${entry.weighedRatePerQtl > 0 ? `<br><small>@ ₹${entry.weighedRatePerQtl}</small>` : ''}
          ${entry.isEstimated ? '<br><small>(est. unweighed)</small>' : ''}
        </td>
        <td><span class="gtco-status-badge ${statusCls}">${escapeHTML(entry.status)}</span></td>
        <td class="actions-col">
          <button type="button" class="btn btn-sm btn-primary btn-select-gtco-row" data-gtco-uid="${escapeHTML(entry.uid)}">
            Select
          </button>
        </td>
      `;
      els.gtcoStockTbody.appendChild(tr);
    });

    updateGtcoSelectionUI(visibleUids);
  }

  function updateGtcoSelectionUI(visibleUids = null) {
    const selectedCount = gtcoSelectedUids.size;
    if (els.btnAddSelectedGtco) {
      els.btnAddSelectedGtco.classList.toggle('hidden', selectedCount === 0);
      els.btnAddSelectedGtco.textContent = `Add Selected Lots (${selectedCount})`;
    }
    if (els.gtcoSelectAllVisible) {
      const visible = visibleUids || new Set(
        Array.from(els.gtcoStockTbody.querySelectorAll('tr[data-gtco-uid]')).map((tr) => tr.dataset.gtcoUid)
      );
      const visibleCount = visible.size;
      let checkedVisible = 0;
      visible.forEach((uid) => {
        if (gtcoSelectedUids.has(uid)) checkedVisible += 1;
      });
      els.gtcoSelectAllVisible.checked = visibleCount > 0 && checkedVisible === visibleCount;
      els.gtcoSelectAllVisible.indeterminate = checkedVisible > 0 && checkedVisible < visibleCount;
    }
  }

  let lastHandledGtcoBridgeMsgId = '';

  function openGtcoStockModal(targetRowId = null) {
    gtcoPickerTargetRowId = targetRowId;
    gtcoSelectedUids = new Set();
    gtcoStatusFilterTouched = false;
    if (els.gtcoFilterStatus) els.gtcoFilterStatus.value = 'active';
    if (targetRowId) {
      const idx = formItems.findIndex((r) => r.id === targetRowId);
      els.gtcoTargetRowLabel.textContent = idx >= 0
        ? `Selecting stock for Row #${idx + 1} · Click a row to fill Row #${idx + 1}, or tick checkboxes to add multiple lots`
        : 'Click any stock row to auto-fill, or tick multiple lots for multi-item billing';
    } else {
      els.gtcoTargetRowLabel.textContent = 'Click any stock row for single item, or tick multiple lots to add Sl.No. 1, 2, 3 together';
    }
    renderGtcoStockModal();
    openModal('modal-gtco-stock');
  }

  function normalizeGtcoPayload(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const commodityName = raw.commodityName || raw.commodity || '';
    const farmerName = raw.farmerName || raw.farmer || '';
    const bags = parseNum(raw.bags);
    const netQtyQntl = parseNum(raw.netQtyQntl !== undefined ? raw.netQtyQntl : raw.netQty);
    const weighedNetQtyQntl = parseNum(
      raw.weighedNetQtyQntl !== undefined ? raw.weighedNetQtyQntl : (raw.weighedNetQty !== undefined ? raw.weighedNetQty : netQtyQntl)
    );
    const weighedRatePerQtl = parseNum(raw.weighedRatePerQtl);
    const ratePerQtl = parseNum(raw.ratePerQtl);

    return {
      lotId: String(raw.lotId || ''),
      targetType: String(raw.targetType || ''),
      targetId: String(raw.targetId || ''),
      unitKg: parseNum(raw.unitKg) || 50,
      commodityName,
      farmerName,
      bags,
      netQtyQntl,
      weighedNetQtyQntl,
      weighedRatePerQtl,
      ratePerQtl,
      buyerName: String(raw.buyerName || '')
    };
  }

  function findAutoTargetBillRow() {
    const emptyRow = formItems.find((r) =>
      !r.gtcoLotId &&
      !String(r.commodity || '').trim() &&
      !String(r.farmerName || '').trim() &&
      !parseNum(r.netQty) &&
      !parseNum(r.bags)
    );
    if (emptyRow) return emptyRow;

    // Also reuse an unlinked commodity-only stub row (e.g., after Quick Add or typing commodity first)
    return formItems.find((r) =>
      !r.gtcoLotId &&
      !String(r.farmerName || '').trim() &&
      !parseNum(r.netQty) &&
      !parseNum(r.bags)
    ) || null;
  }

  function applyGtcoPayloadToBill(raw, options = {}) {
    const { keepModalOpen = false, silentToast = false } = options;
    const entry = normalizeGtcoPayload(raw);
    if (!entry) return null;

    let targetRow = gtcoPickerTargetRowId
      ? formItems.find((r) => r.id === gtcoPickerTargetRowId)
      : findAutoTargetBillRow();

    if (!targetRow) {
      targetRow = createEmptyItem();
      formItems.push(targetRow);
    }

    targetRow.commodity = entry.commodityName;
    targetRow.farmerName = entry.farmerName;
    targetRow.bags = entry.bags > 0 ? String(entry.bags) : '';
    targetRow.netQty = entry.netQtyQntl > 0 ? String(entry.netQtyQntl) : '';
    targetRow.gtcoLotId = entry.lotId;
    targetRow.gtcoTargetType = entry.targetType || '';
    targetRow.gtcoTargetId = entry.targetId || '';
    targetRow.gtcoUnitKg = entry.unitKg || 50;
    targetRow.gtcoWeighedNetQty = entry.weighedNetQtyQntl > 0 ? String(entry.weighedNetQtyQntl) : (entry.netQtyQntl > 0 ? String(entry.netQtyQntl) : '');
    targetRow.gtcoWeighedRate = entry.weighedRatePerQtl > 0 ? String(entry.weighedRatePerQtl) : '';
    targetRow.gtcoSyncId = '';
    targetRow.gtcoSyncedBillNo = '';

    if (entry.ratePerQtl > 0 && !parseNum(targetRow.rate)) {
      targetRow.rate = String(entry.ratePerQtl);
    }
    if (entry.buyerName && !els.buyerName.value.trim()) {
      els.buyerName.value = entry.buyerName;
    }

    gtcoPickerTargetRowId = null;

    if (!keepModalOpen) {
      closeModal('modal-gtco-stock');
      renderItemsTable();
      recalculateFormTotals();

      const rowEl = els.itemsTbody.querySelector(`tr[data-row-id="${targetRow.id}"]`);
      if (rowEl) {
        const rateInput = rowEl.querySelector('[data-field="rate"]');
        if (rateInput && !parseNum(targetRow.rate)) rateInput.focus();
      }
    }

    if (!silentToast) {
      showToast(`Auto-filled Lot ${entry.lotId}: ${entry.farmerName} · ${entry.commodityName} (${formatBags(entry.bags)} bags / ${formatQty(entry.netQtyQntl)} Qntl).`);
    }
    return targetRow;
  }

  function applyGtcoEntryToBill(uid) {
    const { entries } = getGtcoStockData();
    const entry = entries.find((e) => e.uid === uid);
    if (!entry) return;
    applyGtcoPayloadToBill(entry);
  }

  function addSelectedGtcoLotsToBill() {
    if (gtcoSelectedUids.size === 0) {
      showToast('Tick at least one lot checkbox first, or click any row directly.', true);
      return;
    }
    const { entries } = getGtcoStockData();
    const chosen = entries.filter((e) => gtcoSelectedUids.has(e.uid));
    if (chosen.length === 0) {
      showToast('Selected lots are no longer available.', true);
      return;
    }

    let firstFilledRow = null;
    chosen.forEach((entry) => {
      const filled = applyGtcoPayloadToBill(entry, { keepModalOpen: true, silentToast: true });
      if (!firstFilledRow && filled) firstFilledRow = filled;
    });

    gtcoSelectedUids = new Set();
    gtcoPickerTargetRowId = null;
    closeModal('modal-gtco-stock');
    renderItemsTable();
    recalculateFormTotals();

    if (firstFilledRow) {
      const rowEl = els.itemsTbody.querySelector(`tr[data-row-id="${firstFilledRow.id}"]`);
      if (rowEl) {
        const rateInput = rowEl.querySelector('[data-field="rate"]');
        if (rateInput && !parseNum(firstFilledRow.rate)) rateInput.focus();
      }
    }
    showToast(`Added ${chosen.length} lot(s) from GTCO Stock Tracker to bill.`);
  }

  function syncGtcoSnapshotFromMessage(snapshot) {
    if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.inwardLots)) return false;
    try {
      localStorage.setItem(GTCO_STORAGE_KEYS[0], JSON.stringify(snapshot));
      updateGtcoStockCountBadge();
      refreshDatalists();
      if (!els.modalGtcoStock.classList.contains('hidden')) {
        renderGtcoStockModal();
      }
      return true;
    } catch (err) {
      console.warn('Could not sync GTCO snapshot to storage', err);
      return false;
    }
  }

  function resolveGtcoTrackerBaseUrl() {
    if (typeof window !== 'undefined' && window.GTCO_TRACKER_BASE_URL) {
      return window.GTCO_TRACKER_BASE_URL;
    }
    if (typeof window !== 'undefined' && /^\/APMC-BILLS(?:\/|$)/i.test(window.location.pathname || '')) {
      return `${window.location.origin}/GTCO-STOCK-TRACKEr/`;
    }
    return GTCO_TRACKER_URL;
  }

  function openGtcoWindowPicker() {
    const baseUrl = resolveGtcoTrackerBaseUrl();
    const sep = baseUrl.includes('?') ? '&' : '?';
    const pickerUrl = `${baseUrl}${sep}pickFor=apmc-bills`;
    const popup = window.open(pickerUrl, 'gtcoStockPicker');
    if (popup) {
      try { popup.focus(); } catch (err) { /* ignore focus errors */ }
      showToast('Opened GTCO Stock Tracker — click Sell / Select for Bill on any lot to bring it here.');
    } else {
      window.location.href = pickerUrl;
    }
  }

  function handleGtcoBridgeMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.msgId && msg.msgId === lastHandledGtcoBridgeMsgId) return;
    if (msg.msgId) lastHandledGtcoBridgeMsgId = msg.msgId;

    if (msg.snapshot) {
      syncGtcoSnapshotFromMessage(msg.snapshot);
    }
    if (msg.type === 'GTCO_SELECT_LOT' && msg.payload) {
      try { localStorage.removeItem(PENDING_BILL_HANDOFF_KEY); } catch (err) { /* ignore */ }
      applyGtcoPayloadToBill(msg.payload);
    }
  }

  function applyIncomingGtcoHandoff() {
    const params = new URLSearchParams(window.location.search || '');
    let handoff = null;

    if (params.get('from') === 'gtco') {
      handoff = {
        targetType: params.get('targetType') || '',
        targetId: params.get('targetId') || '',
        lotId: params.get('lotId') || '',
        shopId: params.get('shopId') || '',
        firmId: params.get('firmId') === 'firm2' ? 'firm2' : 'firm1',
        billType: params.get('billType') === 'tax_paid' ? 'tax_paid' : 'unpaid',
        sourceType: params.get('sourceType') || 'farmer',
        farmer: params.get('farmer') || '',
        commodity: params.get('commodity') || '',
        bags: params.get('bags') || '',
        netQty: params.get('netQty') || '',
        weighedNetQty: params.get('weighedNetQty') || '',
        weighedRatePerQtl: params.get('weighedRatePerQtl') || '',
        unitKg: parseNum(params.get('unitKg')) || 50
      };
    } else {
      try {
        const raw = localStorage.getItem(PENDING_BILL_HANDOFF_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.lotId) handoff = parsed;
        }
      } catch (err) {
        // Ignore storage parse failure
      }
    }

    if (!handoff) return;

    try { localStorage.removeItem(PENDING_BILL_HANDOFF_KEY); } catch (err) { /* ignore */ }

    state.activeFirmId = handoff.firmId === 'firm2' ? 'firm2' : 'firm1';
    currentBillType = handoff.billType === 'tax_paid' ? 'tax_paid' : 'unpaid';
    billNoManuallyEdited = false;

    formItems = [{
      id: createRowId(),
      commodity: handoff.commodity || '',
      farmerName: handoff.farmer || '',
      bags: handoff.bags ? String(handoff.bags) : '',
      netQty: handoff.netQty ? String(handoff.netQty) : '',
      rate: '',
      gtcoLotId: handoff.lotId || '',
      gtcoTargetType: handoff.targetType || '',
      gtcoTargetId: handoff.targetId || '',
      gtcoUnitKg: handoff.unitKg || 50,
      gtcoWeighedNetQty: handoff.weighedNetQty || handoff.netQty || '',
      gtcoWeighedRate: handoff.weighedRatePerQtl || '',
      gtcoSyncId: '',
      gtcoSyncedBillNo: ''
    }];

    renderFirmUI();
    setBillType(currentBillType);
    els.billNo.value = String(getNextBillNo(state.activeFirmId, currentBillType));
    recalculateFormTotals();

    const wghQ = parseNum(handoff.weighedNetQty || handoff.netQty);
    const wghRate = parseNum(handoff.weighedRatePerQtl);
    const wghRefText = `${wghQ > 0 ? ` · Weighed: ${formatQty(wghQ)} Qtl` : ''}${wghRate > 0 ? ` @ ₹${wghRate}/Qtl` : ''}`;
    els.gtcoHandoffLabel.textContent =
      `Lot ${handoff.lotId} · ${handoff.farmer || 'Stock'} · ${handoff.commodity} (${handoff.bags || 0} Bags / ${handoff.netQty || 0} Qntl${wghRefText}) — Adjust Net Qty if weight varied, enter Buyer & Rate and click Save Bill.`;
    els.gtcoHandoffBanner.classList.remove('hidden');

    if (params.get('from') === 'gtco' && window.history && window.history.replaceState) {
      window.history.replaceState({}, document.title, window.location.pathname);
    }

    setTimeout(() => {
      if (els.buyerName) els.buyerName.focus();
    }, 60);
    showToast(`Loaded Lot ${handoff.lotId} from GTCO Stock Tracker.`);
  }

  function nextSplitLotCode(baseCode, list, field) {
    const cleanBase = String(baseCode || '').replace(/-(?:T|S)\d+$/, '');
    let n = 1;
    while (list.some((x) => x && x[field] === `${cleanBase}-S${n}`)) {
      n += 1;
    }
    return `${cleanBase}-S${n}`;
  }

  function broadcastGtcoStateSync(snapshot) {
    if (!gtcoBridgeChannel || !snapshot) return;
    try {
      gtcoBridgeChannel.postMessage({
        type: 'GTCO_STATE_SYNC',
        source: 'apmc',
        msgId: createUniqueId('apmc_sync'),
        snapshot
      });
    } catch (err) {
      console.warn('BroadcastChannel GTCO_STATE_SYNC failed', err);
    }
  }

  function updateExistingSyncedGtcoItem(gtco, savedBill, item, buyer) {
    const syncId = String(item.gtcoSyncId || '').trim();
    const prevBillNo = String(item.gtcoSyncedBillNo || '').trim();
    const lotId = String(item.gtcoLotId || '').trim();
    const soldNetKg = parseNum(item.netQty) > 0 ? round2(parseNum(item.netQty) * 100) : 0;
    const totalPayable = item.value > 0 ? item.value : round2((soldNetKg * item.rate) / 100);

    // Match by exact apmcBillId + apmcSyncId first, or backfill legacy synced items matching prior bill number & lotId
    const matchingSales = (gtco.sales || []).filter((s) => {
      if (!s) return false;
      if (syncId && s.apmcBillId === savedBill.id && s.apmcSyncId === syncId) return true;
      if (!syncId && prevBillNo && s.billNumber === prevBillNo && (s.lotId === lotId || s.parentLotId === lotId)) return true;
      return false;
    });

    const matchedShopLots = (gtco.shopStockLots || []).filter((s) => {
      if (!s) return false;
      if (syncId && s.apmcBillId === savedBill.id && s.apmcSyncId === syncId) return true;
      if (Array.isArray(s.partialSales) && s.partialSales.some((p) => p && ((syncId && p.apmcBillId === savedBill.id && p.apmcSyncId === syncId) || (!syncId && prevBillNo && p.billNumber === prevBillNo)))) {
        return true;
      }
      return false;
    });

    const matchedInwardLot = (gtco.inwardLots || []).find((l) => {
      if (!l) return false;
      if (syncId && l.apmcBillId === savedBill.id && l.apmcSyncId === syncId) return true;
      if (Array.isArray(l.partialSales) && l.partialSales.some((p) => p && ((syncId && p.apmcBillId === savedBill.id && p.apmcSyncId === syncId) || (!syncId && prevBillNo && p.billNumber === prevBillNo)))) {
        return true;
      }
      return false;
    });

    if (matchingSales.length === 0 && matchedShopLots.length === 0 && !matchedInwardLot) {
      return { handled: false, mutated: false };
    }

    const effectiveSyncId = syncId || createUniqueId('apmc_item');
    item.gtcoSyncId = effectiveSyncId;
    item.gtcoSyncedBillNo = savedBill.billNo;

    matchingSales.forEach((s) => {
      s.apmcBillId = savedBill.id;
      s.apmcSyncId = effectiveSyncId;
      s.billNumber = savedBill.billNo;
      s.buyerId = buyer.id;
      s.ratePerQtl = item.rate;
      if (totalPayable > 0) s.totalBuyerPayable = totalPayable;
    });

    matchedShopLots.forEach((s) => {
      if ((s.apmcBillId === savedBill.id && s.apmcSyncId === effectiveSyncId) || (!syncId && s.billNumber === prevBillNo)) {
        s.apmcBillId = savedBill.id;
        s.apmcSyncId = effectiveSyncId;
        s.billNumber = savedBill.billNo;
        s.buyerId = buyer.id;
        s.ratePerQtl = item.rate;
        if (totalPayable > 0) s.totalBuyerPayable = totalPayable;
      }
      if (Array.isArray(s.partialSales)) {
        s.partialSales.forEach((p) => {
          if (p && ((p.apmcBillId === savedBill.id && p.apmcSyncId === effectiveSyncId) || (!syncId && prevBillNo && p.billNumber === prevBillNo))) {
            p.apmcBillId = savedBill.id;
            p.apmcSyncId = effectiveSyncId;
            p.billNumber = savedBill.billNo;
            p.buyerId = buyer.id;
            p.buyerName = buyer.name;
            p.ratePerQtl = item.rate;
            if (totalPayable > 0) p.totalPayable = totalPayable;
          }
        });
      }
    });

    if (matchedInwardLot) {
      if (Array.isArray(matchedInwardLot.partialSales)) {
        matchedInwardLot.partialSales.forEach((p) => {
          if (p && ((p.apmcBillId === savedBill.id && p.apmcSyncId === effectiveSyncId) || (!syncId && prevBillNo && p.billNumber === prevBillNo))) {
            p.apmcBillId = savedBill.id;
            p.apmcSyncId = effectiveSyncId;
            p.billNumber = savedBill.billNo;
            p.buyerId = buyer.id;
            p.buyerName = buyer.name;
            p.ratePerQtl = item.rate;
            if (totalPayable > 0) p.totalPayable = totalPayable;
          }
        });
        const allPartBills = matchedInwardLot.partialSales.map((p) => String(p.billNumber || '').trim()).filter(Boolean);
        matchedInwardLot.billNumber = allPartBills.join(', ') || savedBill.billNo;
        if (matchedInwardLot.status === 'Sold') {
          matchedInwardLot.buyerId = buyer.id;
          matchedInwardLot.ratePerQtl = item.rate;
          const totalPay = round2(matchedInwardLot.partialSales.reduce((s, p) => s + parseNum(p.totalPayable), 0));
          if (totalPay > 0) matchedInwardLot.totalBuyerPayable = totalPay;
        }
      } else {
        matchedInwardLot.billNumber = savedBill.billNo;
      }
    }

    return { handled: true, mutated: true };
  }

  function syncBillToGtcoStockTracker(savedBill) {
    const gtcoItems = (savedBill.items || []).filter((item) => item && item.gtcoLotId);
    if (gtcoItems.length === 0) return 0;

    const loaded = loadGtcoRawState();
    if (!loaded || !loaded.data) return 0;

    const gtco = loaded.data;
    if (!gtco.masters) gtco.masters = {};
    if (!Array.isArray(gtco.masters.buyers)) gtco.masters.buyers = [];
    if (!Array.isArray(gtco.sales)) gtco.sales = [];
    if (!Array.isArray(gtco.inwardLots)) gtco.inwardLots = [];
    if (!Array.isArray(gtco.shopStockLots)) gtco.shopStockLots = [];

    const buyerNameClean = String(savedBill.buyerName || '').trim();
    let buyer = gtco.masters.buyers.find(
      (b) => String(b.name || '').trim().toLowerCase() === buyerNameClean.toLowerCase()
    );
    if (!buyer) {
      buyer = {
        id: createUniqueId('buy'),
        name: buyerNameClean,
        contact: '',
        license: ''
      };
      gtco.masters.buyers.unshift(buyer);
    }

    const soldDateTime = `${savedBill.date || getTodayISO()}T12:00`;
    let newlySyncedCount = 0;
    let mutatedGtco = false;

    gtcoItems.forEach((item) => {
      // If editing an already-synced bill row, update bill number/buyer/rate cleanly without double-deducting bags
      if (item.gtcoSyncId || item.gtcoSyncedBillNo) {
        const res = updateExistingSyncedGtcoItem(gtco, savedBill, item, buyer);
        if (res.handled) {
          if (res.mutated) mutatedGtco = true;
          return;
        }
      }

      const lotId = item.gtcoLotId;
      const syncId = item.gtcoSyncId || createUniqueId('apmc_item');
      const sl = (item.gtcoTargetType === 'shop' || String(lotId).startsWith('SL-'))
        ? (gtco.shopStockLots || []).find((s) => (item.gtcoTargetId && s.id === item.gtcoTargetId) || s.shopLotId === lotId)
        : null;

      if (sl) {
        if (sl.status === 'Sold') return;

        const availBags = parseNum(sl.bags);
        const unitKg = parseNum(sl.bagSizeKg) || item.gtcoUnitKg || 50;
        const sellBags = Math.min(availBags, Math.max(1, Math.round(item.bags) || availBags));
        if (sellBags <= 0) return;

        const parentWeighedKg = parseNum(sl.initialWeighedNetKg) > 0
          ? parseNum(sl.initialWeighedNetKg)
          : (parseNum(sl.totalKg) > 0 ? parseNum(sl.totalKg) : round2(availBags * unitKg));
        const isPartial = sellBags < availBags;
        const weighedShareKg = isPartial && availBags > 0 ? round2((sellBags / availBags) * parentWeighedKg) : parentWeighedKg;
        const soldNetKg = parseNum(item.netQty) > 0 ? round2(parseNum(item.netQty) * 100) : weighedShareKg;
        const weightVarianceKg = round2(soldNetKg - weighedShareKg);
        const totalPayable = item.value > 0 ? item.value : round2((soldNetKg * item.rate) / 100);

        if (isPartial) {
          const soldCode = nextSplitLotCode(sl.shopLotId, gtco.shopStockLots, 'shopLotId');
          const soldKg = round2(sellBags * unitKg);
          const remBags = availBags - sellBags;
          const remKg = round2(remBags * unitKg);

          const soldChild = {
            id: createUniqueId('shoplot'),
            shopLotId: soldCode,
            parentShopLotId: sl.shopLotId,
            dateTime: sl.dateTime,
            shopId: sl.shopId,
            originShopId: sl.originShopId || sl.shopId,
            locationId: sl.locationId,
            commodityId: sl.commodityId,
            bags: sellBags,
            bagSizeKg: unitKg,
            initialWeighedNetKg: weighedShareKg,
            soldNetKg,
            weightVarianceKg,
            totalKg: soldKg,
            status: 'Sold',
            buyerId: buyer.id,
            billNumber: savedBill.billNo,
            apmcBillId: savedBill.id,
            apmcSyncId: syncId,
            ratePerQtl: item.rate,
            totalBuyerPayable: totalPayable,
            soldDateTime,
            movementHistory: JSON.parse(JSON.stringify(sl.movementHistory || []))
          };
          sl.bags = remBags;
          sl.totalKg = remKg;
          sl.initialWeighedNetKg = remKg;
          if (!Array.isArray(sl.partialSales)) sl.partialSales = [];
          sl.partialSales.push({
            apmcBillId: savedBill.id,
            apmcSyncId: syncId,
            billNumber: savedBill.billNo,
            soldCode,
            buyerId: buyer.id,
            buyerName: buyer.name,
            bags: sellBags,
            soldNetKg,
            ratePerQtl: item.rate,
            totalPayable,
            soldDateTime
          });

          const origConv = (gtco.looseConversions || []).find((c) => c.shopLotId === sl.shopLotId);
          if (origConv) {
            origConv.bagsConverted = remBags;
            origConv.kgUsed = remKg;
            gtco.looseConversions.unshift({
              id: createUniqueId('conv'),
              dateTime: origConv.dateTime,
              commodityId: sl.commodityId,
              shopId: sl.shopId,
              bagsConverted: sellBags,
              bagSizeKg: unitKg,
              kgUsed: soldKg,
              shopLotId: soldCode
            });
          }

          gtco.shopStockLots.unshift(soldChild);
          gtco.sales.unshift({
            id: createUniqueId('sale_shop'),
            ownerType: 'shop',
            shopId: sl.shopId,
            shopLotRefId: soldChild.id,
            lotId: soldCode,
            parentLotId: sl.shopLotId,
            isSplitSale: true,
            apmcBillId: savedBill.id,
            apmcSyncId: syncId,
            farmerId: '',
            commodityId: sl.commodityId,
            buyerId: buyer.id,
            billNumber: savedBill.billNo,
            dateTime: soldDateTime,
            soldBags: sellBags,
            bagSizeKg: unitKg,
            weighedNetKg: weighedShareKg,
            soldNetKg,
            weightVarianceKg,
            residualLooseKg: 0,
            ratePerQtl: item.rate,
            totalBuyerPayable: totalPayable
          });
        } else {
          sl.status = 'Sold';
          sl.initialWeighedNetKg = parentWeighedKg;
          sl.soldNetKg = soldNetKg;
          sl.weightVarianceKg = weightVarianceKg;
          sl.buyerId = buyer.id;
          sl.billNumber = savedBill.billNo;
          sl.apmcBillId = savedBill.id;
          sl.apmcSyncId = syncId;
          sl.ratePerQtl = item.rate;
          sl.totalBuyerPayable = totalPayable;
          sl.soldDateTime = soldDateTime;

          gtco.sales.unshift({
            id: createUniqueId('sale_shop'),
            ownerType: 'shop',
            shopId: sl.shopId,
            shopLotRefId: sl.id,
            lotId: sl.shopLotId,
            apmcBillId: savedBill.id,
            apmcSyncId: syncId,
            farmerId: '',
            commodityId: sl.commodityId,
            buyerId: buyer.id,
            billNumber: savedBill.billNo,
            dateTime: soldDateTime,
            soldBags: sellBags,
            bagSizeKg: unitKg,
            weighedNetKg: parentWeighedKg,
            soldNetKg,
            weightVarianceKg,
            residualLooseKg: 0,
            ratePerQtl: item.rate,
            totalBuyerPayable: totalPayable
          });
        }
        item.gtcoSyncId = syncId;
        item.gtcoSyncedBillNo = savedBill.billNo;
        newlySyncedCount += 1;
        mutatedGtco = true;
      } else {
        const lot = gtco.inwardLots.find((l) => l.lotId === lotId || (item.gtcoTargetId && l.lotId === item.gtcoTargetId));
        if (!lot || lot.status === 'Sold') return;

        const wasUnweighed = lot.status === 'Stored (Unweighed)';
        const outwardBags = (gtco.outwardDispatches || [])
          .filter((o) => o && o.lotId === lot.lotId)
          .reduce((sum, o) => sum + parseNum(o.bags), 0);
        const baseBags = lot.status === 'Weighed (Not Sold)' && parseNum(lot.weighedBags) > 0
          ? parseNum(lot.weighedBags)
          : parseNum(lot.unweighedBags);
        const availBags = Math.max(0, round2(baseBags - outwardBags));
        if (availBags <= 0) return;

        const unitKg = parseNum(lot.weighUnitKg) || item.gtcoUnitKg || 50;
        const sellBags = Math.min(availBags, Math.max(1, Math.round(item.bags) || availBags));
        const origWeighedBags = parseNum(lot.weighedBags) || availBags;
        const parentWeighedKg = parseNum(lot.initialWeighedNetKg) > 0
          ? parseNum(lot.initialWeighedNetKg)
          : round2(origWeighedBags * unitKg);
        const isPartial = sellBags < availBags;
        const childWeighedKg = isPartial && origWeighedBags > 0
          ? round2((sellBags / origWeighedBags) * parentWeighedKg)
          : parentWeighedKg;
        const soldNetKg = parseNum(item.netQty) > 0 ? round2(parseNum(item.netQty) * 100) : childWeighedKg;
        const weightVarianceKg = round2(soldNetKg - childWeighedKg);
        const weighedRatePerQtl = parseNum(lot.weighedRatePerQtl) || parseNum(lot.purchaseRatePerQtl) || 0;
        const totalPayable = item.value > 0 ? item.value : round2((soldNetKg * item.rate) / 100);

        if (!lot.originalWeighedBags) lot.originalWeighedBags = origWeighedBags;
        if (!lot.originalWeighedNetKg) lot.originalWeighedNetKg = parentWeighedKg;
        if (!Array.isArray(lot.partialSales)) lot.partialSales = [];

        lot.partialSales.push({
          apmcBillId: savedBill.id,
          apmcSyncId: syncId,
          billNumber: savedBill.billNo,
          buyerId: buyer.id,
          buyerName: buyer.name,
          bags: sellBags,
          weighedKg: childWeighedKg,
          soldNetKg,
          varianceKg: weightVarianceKg,
          ratePerQtl: item.rate,
          totalPayable,
          soldDateTime
        });

        const allPartBills = lot.partialSales.map((p) => String(p.billNumber || '').trim()).filter(Boolean);
        const remBags = Math.max(0, origWeighedBags - sellBags);
        const totalSoldNetKg = round2(lot.partialSales.reduce((s, p) => s + parseNum(p.soldNetKg), 0));
        const totalLotVarianceKg = round2(totalSoldNetKg - parseNum(lot.originalWeighedNetKg));

        if (isPartial && remBags > 0) {
          lot.weighedBags = remBags;
          if (wasUnweighed) {
            lot.unweighedBags = Math.max(remBags, Math.round((parseNum(lot.unweighedBags) - sellBags) * 10) / 10);
            lot.weighedDateTime = lot.weighedDateTime || soldDateTime;
            lot.weighUnitKg = unitKg;
          }
          lot.initialWeighedNetKg = Math.max(0, round2(parentWeighedKg - childWeighedKg));
          lot.currentNetKg = Math.max(0, round2((parseNum(lot.currentNetKg) > 0 ? parseNum(lot.currentNetKg) : parentWeighedKg) - childWeighedKg));
          lot.status = 'Weighed (Not Sold)';
          lot.billNumber = allPartBills.join(', ') || savedBill.billNo;
          lot.buyerId = buyer.id;
          lot.ratePerQtl = item.rate;

          if (!Array.isArray(lot.movementHistory)) lot.movementHistory = [];
          lot.movementHistory.push({
            id: createUniqueId('mv'),
            dateTime: soldDateTime,
            action: `Partial Sale (${sellBags} Bags)`,
            fromShopId: lot.currentShopId,
            fromLocationId: lot.locationId,
            toShopId: lot.currentShopId,
            toLocationId: lot.locationId,
            bags: sellBags,
            reason: `Partial sale (${sellBags} bags, ${soldNetKg} kg) to ${buyer.name} via APMC-BILLS (Bill #${savedBill.billNo}); ${remBags} bags left`,
            vehicleNo: '',
            notes: ''
          });

          gtco.sales.unshift({
            id: createUniqueId('sale'),
            ownerType: 'farmer',
            shopId: lot.currentShopId,
            sourceType: lot.sourceType || 'farmer',
            purchaseSource: lot.purchaseSource || '',
            lotId: lot.lotId,
            parentLotId: lot.lotId,
            isSplitSale: true,
            apmcBillId: savedBill.id,
            apmcSyncId: syncId,
            farmerId: lot.farmerId || '',
            commodityId: lot.commodityId,
            buyerId: buyer.id,
            billNumber: savedBill.billNo,
            dateTime: soldDateTime,
            soldBags: sellBags,
            bagSizeKg: unitKg,
            weighedNetKg: childWeighedKg,
            soldNetKg,
            weightVarianceKg,
            weighedRatePerQtl,
            residualLooseKg: 0,
            ratePerQtl: item.rate,
            totalBuyerPayable: totalPayable
          });
        } else {
          lot.status = 'Sold';
          lot.weighedBags = lot.originalWeighedBags;
          lot.weighUnitKg = unitKg;
          lot.initialWeighedNetKg = lot.originalWeighedNetKg;
          lot.soldNetKg = totalSoldNetKg;
          lot.currentNetKg = totalSoldNetKg;
          lot.weightVarianceKg = totalLotVarianceKg;
          lot.weighedRatePerQtl = weighedRatePerQtl;
          lot.weighedDateTime = lot.weighedDateTime || soldDateTime;
          lot.buyerId = buyer.id;
          lot.billNumber = allPartBills.join(', ') || savedBill.billNo;
          lot.apmcBillId = savedBill.id;
          lot.apmcSyncId = syncId;
          lot.ratePerQtl = item.rate;
          lot.totalBuyerPayable = round2(lot.partialSales.reduce((s, p) => s + parseNum(p.totalPayable), 0)) || totalPayable;
          lot.soldDateTime = soldDateTime;

          if (!Array.isArray(lot.movementHistory)) lot.movementHistory = [];
          lot.movementHistory.push({
            id: createUniqueId('mv'),
            dateTime: soldDateTime,
            action: 'Sold to Buyer',
            fromShopId: lot.currentShopId,
            fromLocationId: lot.locationId,
            toShopId: lot.currentShopId,
            toLocationId: lot.locationId,
            bags: sellBags,
            reason: `Sold to ${buyer.name} via APMC-BILLS (${soldNetKg} kg sold vs ${parentWeighedKg} kg weighed${weightVarianceKg ? `, ${weightVarianceKg > 0 ? '+' : ''}${weightVarianceKg}kg` : ''}) (Bill #${savedBill.billNo})`,
            vehicleNo: '',
            notes: ''
          });

          gtco.sales.unshift({
            id: createUniqueId('sale'),
            ownerType: 'farmer',
            shopId: lot.currentShopId,
            sourceType: lot.sourceType || 'farmer',
            purchaseSource: lot.purchaseSource || '',
            lotId: lot.lotId,
            apmcBillId: savedBill.id,
            apmcSyncId: syncId,
            farmerId: lot.farmerId || '',
            commodityId: lot.commodityId,
            buyerId: buyer.id,
            billNumber: savedBill.billNo,
            dateTime: soldDateTime,
            soldBags: sellBags,
            bagSizeKg: unitKg,
            weighedNetKg: parentWeighedKg,
            soldNetKg,
            weightVarianceKg,
            weighedRatePerQtl,
            residualLooseKg: lot.residualLooseKg || 0,
            ratePerQtl: item.rate,
            totalBuyerPayable: totalPayable
          });
        }
        item.gtcoSyncId = syncId;
        item.gtcoSyncedBillNo = savedBill.billNo;
        newlySyncedCount += 1;
        mutatedGtco = true;
      }
    });

    if (mutatedGtco) {
      try {
        localStorage.setItem(loaded.key, JSON.stringify(gtco));
        broadcastGtcoStateSync(gtco);
        if (window.GtcoSyncEngine && !suppressCloudMark) {
          window.GtcoSyncEngine.markLocalChanged('gtco');
          window.GtcoSyncEngine.syncNow('push').catch(() => {});
        }
      } catch (err) {
        return 0;
      }
    }
    return newlySyncedCount;
  }

  function handleImportGtcoJsonFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const rawParsed = JSON.parse(String(reader.result || ''));
        const payload = (rawParsed && rawParsed.gtco_stock_tracker_v6 && typeof rawParsed.gtco_stock_tracker_v6 === 'object')
          ? rawParsed.gtco_stock_tracker_v6
          : rawParsed;

        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.inwardLots)) {
          showToast('Invalid GTCO Stock JSON: expected inwardLots array.', true);
          return;
        }
        try {
          localStorage.setItem(GTCO_STORAGE_KEYS[0], JSON.stringify(payload));
        } catch (err) {
          showToast('Could not write GTCO stock data to browser storage.', true);
          return;
        }
        renderGtcoStockModal();
        updateGtcoStockCountBadge();
        refreshDatalists();
        showToast(`Loaded ${payload.inwardLots.length} GTCO lot(s) into Stock Tracker sync.`);
      } catch (err) {
        showToast('Could not parse GTCO Stock JSON file.', true);
      } finally {
        els.gtcoJsonInput.value = '';
      }
    };
    reader.readAsText(file);
  }

  /* ------------------------------------------------------------------------
     Event Wiring
     ------------------------------------------------------------------------ */
  function attachEvents() {
    // Firm Switcher
    els.switchFirm1.addEventListener('click', () => switchActiveFirm('firm1'));
    els.switchFirm2.addEventListener('click', () => switchActiveFirm('firm2'));

    // Tabs
    els.tabNewBill.addEventListener('click', () => switchTab('new-bill'));
    els.tabLedger.addEventListener('click', () => switchTab('ledger'));
    if (els.tabCommission) {
      els.tabCommission.addEventListener('click', () => switchTab('commission'));
    }

    // Bill Type Toggle
    els.btnTypeTaxPaid.addEventListener('click', () => setBillType('tax_paid'));
    els.btnTypeUnpaid.addEventListener('click', () => setBillType('unpaid'));

    // Discount Mode Toggle (₹ vs %)
    els.btnLessAmount.addEventListener('click', () => setLessMode('amount'));
    els.btnLessPercent.addEventListener('click', () => setLessMode('percent'));

    // Cancel Edit & Clear GTCO Handoff
    els.btnCancelEdit.addEventListener('click', () => resetBillForm({ keepFirm: true, keepType: true }));
    els.btnClearHandoff.addEventListener('click', () => {
      try { localStorage.removeItem(PENDING_BILL_HANDOFF_KEY); } catch (e) { /* ignore */ }
      resetBillForm({ keepFirm: true, keepType: true });
    });

    // Track manual edits on Bill No.
    els.billNo.addEventListener('input', () => {
      billNoManuallyEdited = true;
    });

    [els.chargePhonePostage, els.chargeOthers, els.chargeLess].forEach((input) => {
      input.addEventListener('input', recalculateFormTotals);
    });

    // Quick Commodity Chips
    document.querySelectorAll('.chip-btn[data-commodity]').forEach((btn) => {
      btn.addEventListener('click', () => quickFillCommodity(btn.dataset.commodity));
    });

    // GTCO Stock Tracker Picker Modal
    els.btnOpenGtcoStock.addEventListener('click', () => openGtcoStockModal(null));
    els.btnRefreshGtcoStock.addEventListener('click', () => {
      renderGtcoStockModal();
      updateGtcoStockCountBadge();
      refreshDatalists();
      showToast('Refreshed GTCO Stock Tracker sync.');
    });
    if (els.btnPickInGtcoWindow) {
      els.btnPickInGtcoWindow.addEventListener('click', openGtcoWindowPicker);
    }
    if (els.btnEmptyOpenGtco) {
      els.btnEmptyOpenGtco.addEventListener('click', openGtcoWindowPicker);
    }
    els.gtcoSearch.addEventListener('input', renderGtcoStockModal);
    els.gtcoFilterShop.addEventListener('change', renderGtcoStockModal);
    els.gtcoFilterStatus.addEventListener('change', () => {
      gtcoStatusFilterTouched = true;
      renderGtcoStockModal();
    });

    if (els.gtcoSelectAllVisible) {
      els.gtcoSelectAllVisible.addEventListener('change', () => {
        const checked = els.gtcoSelectAllVisible.checked;
        Array.from(els.gtcoStockTbody.querySelectorAll('tr[data-gtco-uid]')).forEach((tr) => {
          const uid = tr.dataset.gtcoUid;
          const chk = tr.querySelector('.gtco-select-chk');
          if (checked) {
            gtcoSelectedUids.add(uid);
          } else {
            gtcoSelectedUids.delete(uid);
          }
          if (chk) chk.checked = checked;
          tr.classList.toggle('gtco-row-selected', checked);
        });
        updateGtcoSelectionUI();
      });
    }

    els.gtcoStockTbody.addEventListener('click', (event) => {
      const row = event.target.closest('tr[data-gtco-uid]');
      if (!row) return;
      const uid = row.dataset.gtcoUid;
      if (event.target.closest('.gtco-select-chk') || event.target.closest('.gtco-chk-cell')) {
        const chk = row.querySelector('.gtco-select-chk');
        const nextChecked = event.target.closest('.gtco-select-chk') ? chk.checked : !chk.checked;
        if (chk && !event.target.closest('.gtco-select-chk')) chk.checked = nextChecked;
        if (nextChecked) {
          gtcoSelectedUids.add(uid);
        } else {
          gtcoSelectedUids.delete(uid);
        }
        row.classList.toggle('gtco-row-selected', nextChecked);
        updateGtcoSelectionUI();
        return;
      }
      applyGtcoEntryToBill(uid);
    });
    if (els.btnAddSelectedGtco) {
      els.btnAddSelectedGtco.addEventListener('click', addSelectedGtcoLotsToBill);
    }
    els.btnImportGtcoJson.addEventListener('click', () => els.gtcoJsonInput.click());
    els.gtcoJsonInput.addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      if (file) handleImportGtcoJsonFile(file);
    });

    // Cross-tab & cross-window live sync with GTCO Stock Tracker
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        gtcoBridgeChannel = new BroadcastChannel(GTCO_BRIDGE_CHANNEL);
        gtcoBridgeChannel.onmessage = (event) => handleGtcoBridgeMessage(event.data);
      }
    } catch (err) {
      console.warn('BroadcastChannel unavailable for GTCO bridge', err);
    }

    window.addEventListener('message', (event) => {
      const allowedOrigins = new Set([window.location.origin]);
      try { allowedOrigins.add(new URL(GTCO_TRACKER_URL).origin); } catch (err) { /* ignore */ }
      if (typeof window.GTCO_TRACKER_BASE_URL === 'string' && window.GTCO_TRACKER_BASE_URL) {
        try {
          allowedOrigins.add(new URL(window.GTCO_TRACKER_BASE_URL, window.location.href).origin);
        } catch (err) { /* ignore */ }
      }
      if (!allowedOrigins.has(event.origin)) return;
      handleGtcoBridgeMessage(event.data);
    });

    window.addEventListener('storage', (event) => {
      if (GTCO_STORAGE_KEYS.includes(event.key)) {
        updateGtcoStockCountBadge();
        refreshDatalists();
        if (!els.modalGtcoStock.classList.contains('hidden')) {
          renderGtcoStockModal();
        }
      }
    });
    window.addEventListener('focus', () => {
      updateGtcoStockCountBadge();
      if (!els.modalGtcoStock.classList.contains('hidden')) {
        renderGtcoStockModal();
      }
    });

    // Add Row
    els.btnAddRow.addEventListener('click', () => addItemRow(''));

    // Commodity Table Delegated Input, Pick Stock & Delete (preserves focus while typing)
    els.itemsTbody.addEventListener('input', (event) => {
      const input = event.target.closest('.item-input');
      if (!input) return;
      const tr = input.closest('tr[data-row-id]');
      if (!tr) return;
      const item = formItems.find((r) => r.id === tr.dataset.rowId);
      if (!item) return;

      item[input.dataset.field] = input.value;
      const rowValue = round2(Math.max(0, parseNum(item.netQty)) * Math.max(0, parseNum(item.rate)));
      const amountCell = tr.querySelector('.row-amount-cell');
      if (amountCell) amountCell.textContent = formatINR(rowValue);
      const varEl = tr.querySelector('.gtco-qty-variance');
      if (varEl && item.gtcoLotId) {
        const vInfo = buildGtcoQtyVarianceInfo(item);
        varEl.textContent = vInfo.text;
        varEl.className = `gtco-qty-variance ${vInfo.cls}`;
      }
      recalculateFormTotals();
    });

    els.itemsTbody.addEventListener('click', (event) => {
      const unlinkBtn = event.target.closest('.btn-unlink-lot');
      if (unlinkBtn) {
        const tr = unlinkBtn.closest('tr[data-row-id]');
        if (!tr) return;
        const item = formItems.find((r) => r.id === tr.dataset.rowId);
        if (item) {
          item.gtcoLotId = '';
          item.gtcoTargetType = '';
          item.gtcoTargetId = '';
          item.gtcoUnitKg = '';
          item.gtcoWeighedNetQty = '';
          item.gtcoWeighedRate = '';
          item.gtcoSyncId = '';
          item.gtcoSyncedBillNo = '';
          renderItemsTable();
          showToast('Cleared GTCO stock link from row.');
        }
        return;
      }

      const pickBtn = event.target.closest('.btn-pick-row');
      if (pickBtn) {
        const tr = pickBtn.closest('tr[data-row-id]');
        if (tr) openGtcoStockModal(tr.dataset.rowId);
        return;
      }

      const delBtn = event.target.closest('.btn-del-row');
      if (!delBtn) return;
      const tr = delBtn.closest('tr[data-row-id]');
      if (!tr) return;

      if (formItems.length <= 1) {
        formItems[0] = createEmptyItem();
      } else {
        formItems = formItems.filter((r) => r.id !== tr.dataset.rowId);
      }
      renderItemsTable();
      recalculateFormTotals();
    });

    // Form Submit / Actions
    els.billForm.addEventListener('submit', (event) => {
      event.preventDefault();
      handleSaveBill(false);
    });
    els.btnSavePrint.addEventListener('click', () => handleSaveBill(true));
    els.btnPreviewDraft.addEventListener('click', previewCurrentDraft);
    els.btnResetForm.addEventListener('click', () => {
      askInPageConfirm({
        title: 'Reset Bill Form',
        message: 'Clear all entered fields on the current bill form?',
        confirmText: 'Reset Form',
        danger: false,
        onConfirm: () => resetBillForm({ keepFirm: true, keepType: true })
      });
    });

    // Ledger Filters & Actions
    [els.filterFirm, els.filterType, els.filterFrom, els.filterTo].forEach((el) => {
      el.addEventListener('change', renderLedger);
    });
    els.filterSearch.addEventListener('input', renderLedger);
    els.btnClearFilters.addEventListener('click', () => {
      els.filterFirm.value = 'all';
      els.filterType.value = 'all';
      els.filterSearch.value = '';
      els.filterFrom.value = '';
      els.filterTo.value = '';
      renderLedger();
    });

    els.ledgerTbody.addEventListener('click', (event) => {
      const viewBtn = event.target.closest('.btn-view-bill');
      if (viewBtn) {
        const bill = state.bills.find((b) => b.id === viewBtn.dataset.billId);
        if (bill) openPrintModalForBill(bill, false);
        return;
      }
      const editBtn = event.target.closest('.btn-edit-bill');
      if (editBtn) {
        loadBillIntoForm(editBtn.dataset.billId);
        return;
      }
      const delBtn = event.target.closest('.btn-delete-bill');
      if (delBtn) {
        requestDeleteBill(delBtn.dataset.billId);
      }
    });

    // Data Safety Controls
    els.btnExportCsv.addEventListener('click', exportFilteredCsv);
    els.btnBackupJson.addEventListener('click', backupAllJson);
    els.btnRestoreJsonTrigger.addEventListener('click', () => els.restoreJsonInput.click());
    els.restoreJsonInput.addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0];
      if (file) handleRestoreJsonFile(file);
    });

    // 2% Commission Tracker Filters, Drill-Down & Export
    if (els.commFilterYear) {
      els.commFilterYear.addEventListener('change', renderCommissionTracker);
    }
    if (els.commFilterMonth) {
      els.commFilterMonth.addEventListener('change', renderCommissionTracker);
    }
    if (els.commFilterFirm) {
      els.commFilterFirm.addEventListener('change', renderCommissionTracker);
    }
    if (els.commShowEmptyMonths) {
      els.commShowEmptyMonths.addEventListener('change', renderCommissionTracker);
    }
    if (els.btnCommResetFilters) {
      els.btnCommResetFilters.addEventListener('click', () => {
        commFilterYearInitialized = false;
        if (els.commFilterMonth) els.commFilterMonth.value = 'all';
        if (els.commFilterFirm) els.commFilterFirm.value = 'all';
        if (els.commShowEmptyMonths) els.commShowEmptyMonths.checked = false;
        renderCommissionTracker();
      });
    }
    if (els.btnExportCommCsv) {
      els.btnExportCommCsv.addEventListener('click', exportCommissionCsv);
    }
    if (els.commYearlyTbody) {
      els.commYearlyTbody.addEventListener('click', (event) => {
        const row = event.target.closest('tr[data-year]');
        if (!row) return;
        els.commFilterYear.value = row.dataset.year;
        els.commFilterMonth.value = 'all';
        renderCommissionTracker();
      });
    }
    if (els.commMonthlyTbody) {
      els.commMonthlyTbody.addEventListener('click', (event) => {
        const row = event.target.closest('tr[data-month]');
        if (!row) return;
        const rowYear = row.dataset.year;
        const rowMonth = row.dataset.month;
        if (rowMonth === '00') return;
        const alreadySelected = els.commFilterMonth.value === rowMonth &&
          (els.commFilterYear.value === 'all' || els.commFilterYear.value === rowYear);
        if (alreadySelected) {
          els.commFilterMonth.value = 'all';
        } else {
          if (rowYear && rowYear !== 'Unknown') els.commFilterYear.value = rowYear;
          els.commFilterMonth.value = rowMonth;
        }
        renderCommissionTracker();
      });
    }
    if (els.commBillsTbody) {
      els.commBillsTbody.addEventListener('click', (event) => {
        const viewBtn = event.target.closest('.btn-comm-view-bill');
        if (viewBtn) {
          const bill = state.bills.find((b) => b.id === viewBtn.dataset.billId);
          if (bill) openPrintModalForBill(bill, false);
          return;
        }
        const editBtn = event.target.closest('.btn-comm-edit-bill');
        if (editBtn) {
          loadBillIntoForm(editBtn.dataset.billId);
        }
      });
    }

    // Firm Settings Modal
    els.btnOpenFirmSettings.addEventListener('click', () => {
      populateFirmSettingsForm(state.activeFirmId);
      openModal('modal-firm-settings');
    });
    els.settingsTabFirm1.addEventListener('click', () => populateFirmSettingsForm('firm1'));
    els.settingsTabFirm2.addEventListener('click', () => populateFirmSettingsForm('firm2'));
    els.firmSettingsForm.addEventListener('submit', saveFirmSettingsForm);
    els.btnResetFirmDefaults.addEventListener('click', () => {
      const def = DEFAULT_FIRMS[settingsFirmId];
      state.firms[settingsFirmId] = { ...def };
      populateFirmSettingsForm(settingsFirmId);
      saveState();
      refreshAllDerivedViews();
      showToast(`Restored defaults for ${def.name}.`);
    });

    // Print Controls
    els.btnDoPrint.addEventListener('click', () => window.print());
    window.addEventListener('beforeprint', () => {
      if (els.modalPrintPreview.classList.contains('hidden')) {
        previewCurrentDraft();
      }
    });

    // Generic Modal Close + Confirm Modal
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (event) => {
        if (event.target === backdrop) closeModal(backdrop.id);
      });
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        ['modal-firm-settings', 'modal-print-preview', 'modal-confirm', 'modal-gtco-stock', 'modal-sync'].forEach(closeModal);
      }
    });

    els.btnConfirmProceed.addEventListener('click', () => {
      const action = pendingConfirmAction;
      pendingConfirmAction = null;
      closeModal('modal-confirm');
      if (typeof action === 'function') action();
    });
  }

  /* ------------------------------------------------------------------------
     Cross-Device Cloud Sync & Unified Backup Integration
     ------------------------------------------------------------------------ */
  function updateApmcSyncUI(summary) {
    const engine = window.GtcoSyncEngine;
    if (!engine) return;
    const s = summary || engine.getStatusSummary();
    const counts = engine.getBackupCounts();

    const dot = document.getElementById('sync-header-dot');
    const lbl = document.getElementById('sync-header-label');
    if (dot) {
      dot.classList.remove('synced', 'error');
      if (s.isSyncing || (s.configured && !s.lastError)) dot.classList.add('synced');
      else if (s.configured && s.lastError) dot.classList.add('error');
    }
    if (lbl) {
      if (s.isSyncing) lbl.textContent = 'Syncing...';
      else if (s.configured && s.lastError) lbl.textContent = 'Sync Err';
      else if (s.configured) lbl.textContent = 'Synced';
      else lbl.textContent = 'Sync / Backup';
    }

    const titleEl = document.getElementById('apmc-sync-status-title');
    const subEl = document.getElementById('apmc-sync-status-sub');
    if (titleEl) {
      if (!s.configured) titleEl.textContent = 'Local Mode (Device Only)';
      else if (s.isSyncing) titleEl.textContent = 'Syncing with Cloud...';
      else if (s.lastError) titleEl.textContent = `Cloud Error: ${s.lastError}`;
      else titleEl.textContent = `Connected (${s.provider === 'supabase' ? 'Supabase' : 'Firebase'} · ${s.roomId})`;
    }
    if (subEl) {
      const countsTxt = `On device: ${counts.lots} stock lot(s), ${counts.bills} APMC bill(s)`;
      if (s.lastCloudSyncAt) {
        const when = new Date(s.lastCloudSyncAt).toLocaleString('en-IN');
        subEl.textContent = `Last sync: ${when}${s.lastSyncedBy ? ` (${s.lastSyncedBy})` : ''} · ${countsTxt}`;
      } else {
        subEl.textContent = countsTxt;
      }
    }
  }

  function toggleApmcSyncProviderFields() {
    const providerEl = document.getElementById('apmc-sync-provider');
    const endpointLabel = document.getElementById('apmc-sync-endpoint-label');
    const endpointInput = document.getElementById('apmc-sync-endpoint');
    const apikeyLabel = document.getElementById('apmc-sync-apikey-label');
    const apikeyInput = document.getElementById('apmc-sync-apikey');
    const guideFb = document.getElementById('apmc-sync-guide-firebase');
    const guideSb = document.getElementById('apmc-sync-guide-supabase');
    if (!providerEl) return;

    const isSupa = providerEl.value === 'supabase';
    if (endpointLabel) endpointLabel.textContent = isSupa ? 'Supabase Project URL' : 'Firebase Realtime DB URL';
    if (endpointInput) endpointInput.placeholder = isSupa ? 'https://xxxx.supabase.co' : 'https://your-project-default-rtdb.firebaseio.com';
    if (apikeyLabel) apikeyLabel.textContent = isSupa ? 'Supabase Anon Key (Required)' : 'Database Secret / Auth (Optional)';
    if (apikeyInput) apikeyInput.placeholder = isSupa ? 'eyJhbGciOi...' : 'Leave blank if test mode';
    if (guideFb) guideFb.classList.toggle('hidden', isSupa);
    if (guideSb) guideSb.classList.toggle('hidden', !isSupa);
  }

  function openApmcSyncModal() {
    const engine = window.GtcoSyncEngine;
    if (!engine) {
      showToast('Sync engine unavailable.', true);
      return;
    }
    const cfg = engine.readCfg();
    const enabledEl = document.getElementById('apmc-sync-enabled');
    const providerEl = document.getElementById('apmc-sync-provider');
    const roomEl = document.getElementById('apmc-sync-room');
    const endpointEl = document.getElementById('apmc-sync-endpoint');
    const apikeyEl = document.getElementById('apmc-sync-apikey');
    const deviceEl = document.getElementById('apmc-sync-device');
    const autoEl = document.getElementById('apmc-sync-auto');

    if (enabledEl) enabledEl.checked = Boolean(cfg.enabled);
    if (providerEl) providerEl.value = cfg.provider || 'firebase';
    if (roomEl) roomEl.value = cfg.roomId || 'gtco-patil-main';
    if (endpointEl) endpointEl.value = cfg.endpoint || '';
    if (apikeyEl) apikeyEl.value = cfg.apiKey || '';
    if (deviceEl) deviceEl.value = cfg.deviceName || '';
    if (autoEl) autoEl.checked = cfg.autoSync !== false;

    toggleApmcSyncProviderFields();
    updateApmcSyncUI();
    openModal('modal-sync');
  }

  function saveApmcSyncFormConfig(requireEndpoint = true) {
    const engine = window.GtcoSyncEngine;
    if (!engine) return null;
    const enabled = Boolean(document.getElementById('apmc-sync-enabled')?.checked);
    const provider = document.getElementById('apmc-sync-provider')?.value || 'firebase';
    const roomId = (document.getElementById('apmc-sync-room')?.value || 'gtco-patil-main').trim();
    const endpoint = (document.getElementById('apmc-sync-endpoint')?.value || '').trim();
    const apiKey = (document.getElementById('apmc-sync-apikey')?.value || '').trim();
    const deviceName = (document.getElementById('apmc-sync-device')?.value || '').trim();
    const autoSync = Boolean(document.getElementById('apmc-sync-auto')?.checked);

    if ((enabled || requireEndpoint) && !endpoint) {
      showToast('Enter your Firebase or Supabase URL first.', true);
      return null;
    }
    if ((enabled || requireEndpoint) && provider === 'supabase' && !apiKey) {
      showToast('Enter your Supabase Anon Key.', true);
      return null;
    }

    return engine.saveCfg({
      enabled,
      provider,
      roomId: roomId || 'gtco-patil-main',
      endpoint,
      apiKey,
      deviceName,
      autoSync
    });
  }

  function initSyncIntegration() {
    const engine = window.GtcoSyncEngine;
    if (!engine) return;

    engine.init({
      appName: 'apmc',
      onRemoteDataApplied: (scopes, source) => {
        suppressCloudMark = true;
        try {
          if (scopes.includes('apmc')) {
            loadState();
            refreshAllDerivedViews();
          }
          if (scopes.includes('gtco') && typeof refreshGtcoPickerIfOpen === 'function') {
            refreshGtcoPickerIfOpen();
          }
          if (source === 'cloud') {
            showToast('Cloud update applied from linked device.');
          }
        } finally {
          suppressCloudMark = false;
          updateApmcSyncUI();
        }
      },
      onStatusChange: (summary) => updateApmcSyncUI(summary),
      onToast: (msg, isErr) => showToast(msg, isErr)
    });

    const openBtn = document.getElementById('btn-open-sync');
    const ledgerBtn = document.getElementById('btn-ledger-open-sync');
    const syncNowBtn = document.getElementById('btn-apmc-sync-now');
    const backupBtn = document.getElementById('btn-apmc-backup-all');
    const shareBtn = document.getElementById('btn-apmc-share-backup');
    const restoreBtn = document.getElementById('btn-apmc-restore-all');
    const restoreInput = document.getElementById('apmc-sync-restore-input');
    const formEl = document.getElementById('form-apmc-cloud-sync');
    const providerEl = document.getElementById('apmc-sync-provider');
    const endpointEl = document.getElementById('apmc-sync-endpoint');
    const enabledEl = document.getElementById('apmc-sync-enabled');
    const pushBtn = document.getElementById('btn-apmc-sync-push');
    const pullBtn = document.getElementById('btn-apmc-sync-pull');
    const copyLinkBtn = document.getElementById('btn-apmc-copy-link');
    const modalSyncEl = document.getElementById('modal-sync');

    if (openBtn) openBtn.addEventListener('click', openApmcSyncModal);
    if (ledgerBtn) ledgerBtn.addEventListener('click', openApmcSyncModal);
    if (providerEl) providerEl.addEventListener('change', toggleApmcSyncProviderFields);
    if (endpointEl && enabledEl) {
      endpointEl.addEventListener('input', () => {
        if (endpointEl.value.trim() && !enabledEl.checked && !engine.readCfg().endpoint) {
          enabledEl.checked = true;
        }
      });
    }
    if (modalSyncEl) {
      modalSyncEl.addEventListener('click', (event) => {
        if (event.target === modalSyncEl || event.target.closest('[data-close-modal="modal-sync"]')) {
          closeModal('modal-sync');
        }
      });
    }

    if (syncNowBtn) {
      syncNowBtn.addEventListener('click', async () => {
        try {
          const res = await engine.syncNow('auto');
          const msg = res.pulledScopes && res.pulledScopes.length
            ? `Pulled updates (${res.pulledScopes.join(', ')}).`
            : 'Cloud sync up to date.';
          showToast(msg);
          updateApmcSyncUI();
        } catch (err) {
          showToast((err && err.message) || 'Cloud sync failed.', true);
        }
      });
    }

    if (backupBtn) backupBtn.addEventListener('click', () => engine.downloadCombinedBackup());
    if (shareBtn) shareBtn.addEventListener('click', () => engine.shareCombinedBackup());
    if (restoreBtn && restoreInput) {
      restoreBtn.addEventListener('click', () => {
        restoreInput.value = '';
        restoreInput.click();
      });
      restoreInput.addEventListener('change', () => {
        const file = restoreInput.files && restoreInput.files[0];
        if (!file) return;
        suppressCloudMark = true;
        engine.restoreFromFile(
          file,
          () => {
            suppressCloudMark = false;
            loadState();
            resetBillForm({ keepFirm: true, keepType: true });
            refreshAllDerivedViews();
            updateApmcSyncUI();
            closeModal('modal-sync');
          },
          () => {
            suppressCloudMark = false;
          }
        );
      });
    }

    if (formEl) {
      formEl.addEventListener('submit', async (event) => {
        event.preventDefault();
        const saved = saveApmcSyncFormConfig(false);
        if (!saved) return;
        updateApmcSyncUI();
        if (saved.enabled && saved.endpoint) {
          try {
            await engine.syncNow('auto');
            showToast('Cloud Sync saved & connected.');
            updateApmcSyncUI();
          } catch (err) {
            showToast(`Saved settings, but sync failed: ${(err && err.message) || 'Check URL'}`, true);
          }
        } else {
          showToast('Cloud Sync settings saved.');
        }
      });
    }

    if (pushBtn) {
      pushBtn.addEventListener('click', async () => {
        if (!saveApmcSyncFormConfig(true)) return;
        try {
          await engine.syncNow('push');
          showToast('Pushed Shop PC/Device data to Cloud.');
          updateApmcSyncUI();
        } catch (err) {
          showToast((err && err.message) || 'Push failed.', true);
        }
      });
    }

    if (pullBtn) {
      pullBtn.addEventListener('click', async () => {
        if (!saveApmcSyncFormConfig(true)) return;
        try {
          await engine.syncNow('pull');
          showToast('Pulled latest Cloud data to this device.');
          updateApmcSyncUI();
        } catch (err) {
          showToast((err && err.message) || 'Pull failed.', true);
        }
      });
    }

    if (copyLinkBtn) {
      copyLinkBtn.addEventListener('click', async () => {
        if (!saveApmcSyncFormConfig(true)) return;
        try {
          const url = engine.buildMobileSetupLink();
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(url);
            showToast('Magic Mobile Setup Link copied! Send it to your phone.');
          } else {
            window.prompt('Copy this Mobile Setup Link and open it on your phone:', url);
          }
        } catch (err) {
          showToast((err && err.message) || 'Enter Cloud URL first.', true);
        }
      });
    }

    updateApmcSyncUI();
  }

  /* ------------------------------------------------------------------------
     Bootstrap
     ------------------------------------------------------------------------ */
  function init() {
    loadState();
    attachEvents();
    resetBillForm({ keepFirm: true, keepType: true });
    applyIncomingGtcoHandoff();
    refreshAllDerivedViews();
    initSyncIntegration();
  }

  init();
})();
