'use strict';

(function () {
  const ICONS = {
    '/pos':
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="14" rx="2"/><line x1="7" y1="20" x2="17" y2="20"/><line x1="7" y1="9" x2="11" y2="9"/><line x1="7" y1="13" x2="17" y2="13"/></svg>',
    '/shifts':
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>',
    '/stock':
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
    '/customers':
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    '/kds':
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/></svg>',
    '/owner':
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>',
    '/pilot':
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
    '/accounting':
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="8" y1="6" x2="16" y2="6"/><line x1="8" y1="10" x2="16" y2="10"/><line x1="8" y1="14" x2="12" y2="14"/></svg>',
  };

  const state = {
    bootstrap: null,
    selectedLoginUserId: null,
    user: null,
    activeRoute: '/pos',
    selectedCategory: 'all',
    barcodeQuery: '',
    orderType: 'takeaway',
    selectedTableId: '',
    selectedCustomer: null,
    cart: [],
    serverOrder: null,
    stockSearch: '',
    stockLowOnly: false,
    customerQuery: '',
    customerResults: null,
    kdsTickets: null,
    ownerSummary: null,
    accountingData: null,
  };

  function esc(raw) {
    return String(raw ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtEgp(piasters) {
    const safe = Math.trunc(Number(piasters || 0));
    const sign = safe < 0 ? '-' : '';
    const abs = Math.abs(safe);
    const pounds = Math.trunc(abs / 100);
    const rem = abs % 100;
    return sign + pounds.toLocaleString('en-US') + '.' + String(rem).padStart(2, '0') + ' ج.م';
  }

  function toast(message, kind) {
    const area = document.getElementById('toast-area');
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = message;
    area.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3600);
  }

  async function apiGet(url) {
    const res = await fetch(url);
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || 'Request failed');
    }
    return data;
  }

  async function apiPost(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || 'Request failed');
    }
    return data;
  }

  async function runAction(action, payload, opts) {
    const extra = opts || {};
    const res = await apiPost('/api/action', {
      action,
      payload,
      actor_id: extra.actorId || (state.user ? state.user.id : 'user_owner_default'),
      device_id: extra.deviceId || 'device_srv_br1',
      idempotency_key: extra.idempotencyKey || 'ui_' + action + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      override_by_user_id: extra.overrideByUserId,
      manager_pin: extra.managerPin,
      reason: extra.reason,
    });
    return res.result;
  }

  function openModal(title, htmlContent, bindFn) {
    document.getElementById('modal-title').textContent = title;
    const body = document.getElementById('modal-body');
    body.innerHTML = htmlContent;
    document.getElementById('modal-backdrop').hidden = false;
    if (typeof bindFn === 'function') {
      bindFn(body);
    }
  }

  function closeModal() {
    document.getElementById('modal-backdrop').hidden = true;
    document.getElementById('modal-body').innerHTML = '';
  }

  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeModal();
  });

  async function refreshBootstrap() {
    const res = await apiGet('/api/bootstrap?branch_id=branch_br1');
    state.bootstrap = res.data;
    renderTopbar();
    renderLoginPicks();
    renderSidebar();
  }

  function renderTopbar() {
    const bs = state.bootstrap;
    if (!bs) return;
    document.getElementById('org-title').textContent = 'NexCore · ' + (bs.organization.name || 'NexSolutions');
    const activeBranch = (bs.branches || []).find((b) => b.id === bs.active_branch_id);
    document.getElementById('branch-subtitle').textContent = activeBranch ? activeBranch.name : 'فرع المعادي';

    document.querySelectorAll('.seg-btn[data-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.preset === bs.active_preset);
    });

    const shiftPill = document.getElementById('shift-pill');
    if (bs.open_shift) {
      shiftPill.className = 'status-pill ok';
      shiftPill.textContent = 'وردية مفتوحة';
    } else {
      shiftPill.className = 'status-pill warn';
      shiftPill.textContent = 'الوردية مغلقة';
    }

    if (state.user) {
      document.getElementById('current-user-name').textContent = state.user.name;
      document.getElementById('current-user-role').textContent = state.user.role_name;
    }
  }

  function renderLoginPicks() {
    const container = document.getElementById('login-role-picks');
    if (!state.bootstrap) return;
    const users = state.bootstrap.users || [];
    container.innerHTML = users
      .map(
        (u) =>
          '<button type="button" class="role-pick-btn' +
          (state.selectedLoginUserId === u.id ? ' selected' : '') +
          '" data-user-id="' +
          esc(u.id) +
          '"><strong>' +
          esc(u.name) +
          '</strong><span>' +
          esc(u.role_name) +
          '</span></button>',
      )
      .join('');

    container.querySelectorAll('.role-pick-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedLoginUserId = state.selectedLoginUserId === btn.dataset.userId ? null : btn.dataset.userId;
        renderLoginPicks();
        document.getElementById('pin-input').focus();
      });
    });
  }

  function renderSidebar() {
    const nav = document.getElementById('sidebar-nav');
    if (!state.bootstrap) return;
    const slots = (state.bootstrap.ui_slots || []).filter((s) => s.kind === 'sidebar_route');
    if (!slots.some((s) => s.route === state.activeRoute)) {
      state.activeRoute = slots[0] ? slots[0].route : '/pos';
    }

    nav.innerHTML = slots
      .map((slot) => {
        const icon = ICONS[slot.route] || ICONS['/pos'];
        const active = slot.route === state.activeRoute ? ' active' : '';
        return (
          '<button type="button" class="nav-item' +
          active +
          '" data-route="' +
          esc(slot.route) +
          '">' +
          icon +
          '<span>' +
          esc(slot.label_ar) +
          '</span></button>'
        );
      })
      .join('');

    nav.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeRoute = btn.dataset.route;
        renderSidebar();
        void renderCurrentScreen();
      });
    });
  }

  function getBranchStock(item, warehouseId) {
    const cell = (item.by_warehouse || []).find((c) => c.warehouse_id === warehouseId);
    return cell ? cell.on_hand_base_units : 0;
  }

  function findManagersAndOwners() {
    if (!state.bootstrap) return [];
    return (state.bootstrap.users || []).filter(
      (u) => u.role_code === 'manager' || u.role_code === 'owner',
    );
  }

  function currentCartTotals() {
    if (state.serverOrder) {
      return {
        subtotal: state.serverOrder.subtotal_piasters,
        discount: state.serverOrder.discount_piasters,
        service: state.serverOrder.service_charge_piasters,
        vat: state.serverOrder.tax_piasters,
        total: state.serverOrder.total_piasters,
        fromServer: true,
      };
    }
    let subtotal = 0;
    for (const line of state.cart) {
      subtotal += line.unit_price_piasters * line.quantity;
    }
    return {
      subtotal,
      discount: 0,
      service: 0,
      vat: 0,
      total: subtotal,
      fromServer: false,
    };
  }

  async function ensureServerOrder() {
    const bs = state.bootstrap;
    if (!bs || !bs.open_shift) {
      throw new Error('يجب فتح وردية أولاً قبل إتمام العمليات');
    }
    if (state.cart.length === 0) {
      throw new Error('السلة فارغة');
    }
    if (state.serverOrder) {
      return state.serverOrder;
    }

    const createPayload = {
      branch_id: bs.active_branch_id,
      shift_id: bs.open_shift.id,
      order_type: state.orderType,
    };
    if (state.selectedTableId && state.orderType === 'dine_in') {
      createPayload.table_id = state.selectedTableId;
    }
    if (state.selectedCustomer) {
      createPayload.customer_id = state.selectedCustomer.customer_id;
    }

    const created = (await runAction('pos.order.create', createPayload)).data;
    const added = (
      await runAction('pos.order.addItems', {
        order_id: created.order_id,
        items: state.cart.map((c) => ({ item_id: c.item_id, quantity: c.quantity })),
      })
    ).data;

    state.serverOrder = {
      order_id: created.order_id,
      order_number: created.order_number,
      order_item_ids: added.added_order_item_ids,
      subtotal_piasters: added.total_piasters,
      discount_piasters: 0,
      service_charge_piasters: 0,
      tax_piasters: 0,
      total_piasters: added.total_piasters,
    };

    // Map each cart line to its real order_item_id for Price Override
    state.cart.forEach((line, idx) => {
      line.order_item_id = added.added_order_item_ids[idx] || null;
    });

    return state.serverOrder;
  }

  function addItemToCart(item) {
    if (state.serverOrder) {
      toast('يوجد طلب قيد التعديل بالسيرفر — أتمم السداد أو امسح الطلب أولاً', 'error');
      return;
    }
    const existing = state.cart.find((c) => c.item_id === item.item_id);
    if (existing) {
      existing.quantity += 1;
    } else {
      state.cart.push({
        item_id: item.item_id,
        sku: item.sku,
        name: item.name,
        unit_price_piasters: item.sale_price_piasters,
        avg_cost_milli_piasters: item.avg_cost_milli_piasters,
        quantity: 1,
        order_item_id: null,
      });
    }
    renderPosScreen(document.getElementById('screen-host'));
  }

  function handleBarcodeScan(rawCode) {
    const code = (rawCode || '').trim();
    if (!code) return;
    const items = state.bootstrap.stock_matrix.items || [];
    const exact = items.find(
      (i) => (i.barcode && i.barcode === code) || i.sku.toLowerCase() === code.toLowerCase(),
    );
    if (exact) {
      addItemToCart(exact);
      state.barcodeQuery = '';
      toast('تمت إضافة: ' + exact.name, 'ok');
    } else {
      state.barcodeQuery = code;
      renderPosScreen(document.getElementById('screen-host'));
    }
  }

  // ==================== SCREEN: POS (NexCash) ====================
  function renderPosScreen(host) {
    const bs = state.bootstrap;
    const isFnb = bs.active_preset === 'fnb' || bs.active_preset === 'hybrid';
    const categories = bs.categories || [];
    const visibleCategories = isFnb
      ? categories
      : categories.filter((c) => c.id !== 'cat_cafe');

    const allItems = bs.stock_matrix.items || [];
    const filteredItems = allItems.filter((it) => {
      if (!isFnb && it.category_id === 'cat_cafe') return false;
      if (state.selectedCategory !== 'all' && it.category_id !== state.selectedCategory) {
        return false;
      }
      if (state.barcodeQuery) {
        const q = state.barcodeQuery.toLowerCase();
        return (
          it.name.toLowerCase().includes(q) ||
          it.sku.toLowerCase().includes(q) ||
          (it.barcode || '').toLowerCase().includes(q)
        );
      }
      return true;
    });

    const totals = currentCartTotals();

    const itemsGridHtml = filteredItems
      .map((it) => {
        const maadiStock = getBranchStock(it, 'wh_br1_main');
        const stockClass =
          maadiStock <= 0 ? 'out' : maadiStock <= it.reorder_level_base_units ? 'low' : '';
        return (
          '<button type="button" class="item-card" data-item-id="' +
          esc(it.item_id) +
          '">' +
          '<div class="item-card-top">' +
          '<span class="item-sku">' +
          esc(it.sku) +
          '</span>' +
          '<span class="item-name">' +
          esc(it.name) +
          '</span>' +
          '</div>' +
          '<div class="item-card-bottom">' +
          '<span class="item-price tabular">' +
          esc(fmtEgp(it.sale_price_piasters)) +
          '</span>' +
          '<span class="stock-chip tabular ' +
          stockClass +
          '">الرصيد: ' +
          esc(maadiStock) +
          '</span>' +
          '</div>' +
          '</button>'
        );
      })
      .join('');

    const cartLinesHtml =
      state.cart.length === 0
        ? '<p class="muted-sm" style="text-align:center;padding:24px 0;">مرّر الباركود أو اضغط على صنف لإضافته للسلة</p>'
        : state.cart
            .map(
              (line, idx) =>
                '<div class="cart-line">' +
                '<div class="cart-line-info">' +
                '<span class="cart-line-name">' +
                esc(line.name) +
                '</span>' +
                '<button type="button" class="price-link-btn tabular" data-override-idx="' +
                idx +
                '" title="تعديل السعر (يتطلب PIN مدير)">' +
                esc(fmtEgp(line.unit_price_piasters)) +
                ' للقطعة · قفل السعر</button>' +
                '</div>' +
                '<div class="qty-stepper">' +
                '<button type="button" data-qty-delta="-1" data-idx="' +
                idx +
                '"' +
                (state.serverOrder ? ' disabled' : '') +
                '>−</button>' +
                '<strong class="tabular">' +
                esc(line.quantity) +
                '</strong>' +
                '<button type="button" data-qty-delta="1" data-idx="' +
                idx +
                '"' +
                (state.serverOrder ? ' disabled' : '') +
                '>+</button>' +
                '</div>' +
                '<strong class="tabular">' +
                esc(fmtEgp(line.unit_price_piasters * line.quantity)) +
                '</strong>' +
                '</div>',
            )
            .join('');

    const channelSelectorHtml = isFnb
      ? '<div class="cart-section-box">' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
        '<select id="pos-order-type" style="flex:1;">' +
        '<option value="takeaway"' +
        (state.orderType === 'takeaway' ? ' selected' : '') +
        '>تيك أواي</option>' +
        '<option value="dine_in"' +
        (state.orderType === 'dine_in' ? ' selected' : '') +
        '>صالة (طاولات)</option>' +
        '<option value="delivery"' +
        (state.orderType === 'delivery' ? ' selected' : '') +
        '>دليفري</option>' +
        '</select>' +
        (state.orderType === 'dine_in'
          ? '<select id="pos-table-select" style="flex:1;"><option value="">اختر طاولة...</option>' +
            (bs.tables || [])
              .map(
                (t) =>
                  '<option value="' +
                  esc(t.id) +
                  '"' +
                  (state.selectedTableId === t.id ? ' selected' : '') +
                  '>' +
                  esc(t.table_code + ' (' + t.section_name + ')') +
                  '</option>',
              )
              .join('') +
            '</select>'
          : '') +
        '</div>' +
        '</div>'
      : '';

    const customerBarHtml = state.selectedCustomer
      ? '<div class="cart-section-box" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
        '<div><strong>' +
        esc(state.selectedCustomer.name) +
        '</strong> <span class="muted-xs tabular">' +
        esc(state.selectedCustomer.phone_display) +
        '</span>' +
        (state.selectedCustomer.is_vip ? ' <span class="status-pill ok">VIP</span>' : '') +
        '</div>' +
        '<button type="button" class="btn btn-sm btn-ghost" id="btn-clear-customer">إزالة</button>' +
        '</div>'
      : '<div class="cart-section-box" style="display:flex;gap:6px;">' +
        '<input type="text" id="pos-cust-query" placeholder="عميل NexCRM (آخر 4 أرقام: 5678)" />' +
        '<button type="button" class="btn btn-sm" id="btn-attach-customer">ربط</button>' +
        '</div>';

    if (!bs.open_shift) {
      host.innerHTML =
        '<section class="panel" style="max-width:480px;margin:48px auto;text-align:center;">' +
        '<h2 style="margin:0 0 8px;">لا توجد وردية مفتوحة حالياً</h2>' +
        '<p class="muted-sm" style="margin-bottom:16px;">افتح وردية الكاشير بالعهدة الافتتاحية لبدء البيع على فرع المعادي</p>' +
        '<div style="text-align:right;margin-bottom:12px;">' +
        '<label class="field-label" for="open-float-egp">العهدة الافتتاحية بالدرج (جنيه مصري)</label>' +
        '<input type="number" id="open-float-egp" value="200" min="0" step="10" />' +
        '</div>' +
        '<button type="button" class="btn btn-primary btn-lg btn-block" id="btn-open-shift-now">فتح وردية الآن</button>' +
        '</section>';

      document.getElementById('btn-open-shift-now').addEventListener('click', () => {
        void (async () => {
          const pounds = Number(document.getElementById('open-float-egp').value || '200');
          const piasters = Math.max(0, Math.round(pounds * 100));
          await runAction('pos.shift.open', {
            branch_id: bs.active_branch_id,
            device_id: 'device_srv_br1',
            cashier_user_id: state.user.id,
            tax_policy_id: 'tax_policy_br1_v1',
            opening_float_piasters: piasters,
          });
          toast('تم فتح الوردية بنجاح', 'ok');
          await refreshBootstrap();
          await renderCurrentScreen();
        })().catch((err) => toast(err.message, 'error'));
      });
      return;
    }

    host.innerHTML =
      '<div class="pos-layout">' +
      '<div>' +
      '<div class="pos-toolbar">' +
      '<div class="barcode-wrap">' +
      '<input type="text" id="pos-barcode-input" value="' +
      esc(state.barcodeQuery) +
      '" placeholder="اسحب الباركود (مثلاً 6220001000011) أو ابحث بالاسم / SKU..." />' +
      '<button type="button" class="btn btn-ink" id="btn-barcode-go">بحث / إضافة</button>' +
      '</div>' +
      '</div>' +
      '<div class="cat-tabs">' +
      '<button type="button" class="cat-tab' +
      (state.selectedCategory === 'all' ? ' active' : '') +
      '" data-cat="all">الكل</button>' +
      visibleCategories
        .map(
          (c) =>
            '<button type="button" class="cat-tab' +
            (state.selectedCategory === c.id ? ' active' : '') +
            '" data-cat="' +
            esc(c.id) +
            '">' +
            esc(c.name) +
            '</button>',
        )
        .join('') +
      '</div>' +
      '<div class="catalog-grid">' +
      itemsGridHtml +
      '</div>' +
      '</div>' +
      '<aside class="cart-panel">' +
      channelSelectorHtml +
      customerBarHtml +
      '<div class="cart-lines">' +
      cartLinesHtml +
      '</div>' +
      '<div class="cart-totals tabular">' +
      '<div class="total-row"><span>المجموع الفرعي</span><span>' +
      esc(fmtEgp(totals.subtotal)) +
      '</span></div>' +
      (totals.discount > 0
        ? '<div class="total-row"><span>الخصم</span><span>−' + esc(fmtEgp(totals.discount)) + '</span></div>'
        : '') +
      '<div class="total-row"><span>الضريبة 14% VAT</span><span>مشمولة بالأسعار</span></div>' +
      '<div class="total-row grand"><span>الإجمالي المطلوب</span><span>' +
      esc(fmtEgp(totals.total)) +
      '</span></div>' +
      '</div>' +
      '<div class="cart-actions-row">' +
      '<button type="button" class="btn" id="btn-pos-discount"' +
      (state.cart.length === 0 ? ' disabled' : '') +
      '>خصم على الطلب</button>' +
      '<button type="button" class="btn btn-danger" id="btn-pos-clear"' +
      (state.cart.length === 0 || state.serverOrder ? ' disabled' : '') +
      '>تفريغ السلة</button>' +
      '</div>' +
      (isFnb
        ? '<button type="button" class="btn btn-ink btn-block" id="btn-pos-fire"' +
          (state.cart.length === 0 ? ' disabled' : '') +
          '>إرسال للمطبخ / البار (Fire KDS)</button>'
        : '') +
      '<button type="button" class="btn btn-primary btn-lg btn-block" id="btn-pos-pay"' +
      (state.cart.length === 0 ? ' disabled' : '') +
      '>تحصيل وسداد ' +
      (state.cart.length > 0 ? esc(fmtEgp(totals.total)) : '') +
      '</button>' +
      '</aside>' +
      '</div>';

    // Wire events
    const bcInput = document.getElementById('pos-barcode-input');
    bcInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleBarcodeScan(bcInput.value);
      }
    });
    document.getElementById('btn-barcode-go').addEventListener('click', () => {
      handleBarcodeScan(bcInput.value);
    });

    host.querySelectorAll('.cat-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedCategory = btn.dataset.cat;
        renderPosScreen(host);
      });
    });

    host.querySelectorAll('.item-card').forEach((card) => {
      card.addEventListener('click', () => {
        const found = allItems.find((i) => i.item_id === card.dataset.itemId);
        if (found) addItemToCart(found);
      });
    });

    host.querySelectorAll('[data-qty-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        const delta = Number(btn.dataset.qtyDelta);
        const line = state.cart[idx];
        if (!line) return;
        line.quantity += delta;
        if (line.quantity <= 0) {
          state.cart.splice(idx, 1);
        }
        renderPosScreen(host);
      });
    });

    host.querySelectorAll('[data-override-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.overrideIdx);
        openPriceOverrideModal(idx);
      });
    });

    const typeSel = document.getElementById('pos-order-type');
    if (typeSel) {
      typeSel.addEventListener('change', () => {
        state.orderType = typeSel.value;
        renderPosScreen(host);
      });
    }
    const tblSel = document.getElementById('pos-table-select');
    if (tblSel) {
      tblSel.addEventListener('change', () => {
        state.selectedTableId = tblSel.value;
      });
    }

    const btnAttach = document.getElementById('btn-attach-customer');
    if (btnAttach) {
      btnAttach.addEventListener('click', () => {
        void attachCustomerByQuery(document.getElementById('pos-cust-query').value);
      });
    }
    const btnClearCust = document.getElementById('btn-clear-customer');
    if (btnClearCust) {
      btnClearCust.addEventListener('click', () => {
        state.selectedCustomer = null;
        renderPosScreen(host);
      });
    }

    document.getElementById('btn-pos-clear').addEventListener('click', () => {
      state.cart = [];
      state.serverOrder = null;
      renderPosScreen(host);
    });

    document.getElementById('btn-pos-discount').addEventListener('click', () => {
      openDiscountModal();
    });

    const btnFire = document.getElementById('btn-pos-fire');
    if (btnFire) {
      btnFire.addEventListener('click', () => {
        void (async () => {
          const srv = await ensureServerOrder();
          await runAction('pos.order.fireItems', {
            order_id: srv.order_id,
            order_item_ids: srv.order_item_ids,
          });
          toast('تم إرسال الطلب لشاشة التحضير KDS', 'ok');
          renderPosScreen(host);
        })().catch((err) => toast(err.message, 'error'));
      });
    }

    document.getElementById('btn-pos-pay').addEventListener('click', () => {
      void openPaymentModal().catch((err) => toast(err.message, 'error'));
    });
  }

  async function attachCustomerByQuery(rawQuery) {
    const q = (rawQuery || '').trim();
    if (!q) return;
    try {
      const res = await runAction('crm.customer.lookup', { query: q });
      const matches = res.data.matches || [];
      if (matches.length === 0) {
        toast('لم يتم العثور على عميل بهذا الرقم', 'error');
        return;
      }
      state.selectedCustomer = matches[0];
      toast('تم ربط العميل: ' + state.selectedCustomer.name, 'ok');
      renderPosScreen(document.getElementById('screen-host'));
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function openPriceOverrideModal(idx) {
    const line = state.cart[idx];
    if (!line) return;
    const costPiasters = Math.round((line.avg_cost_milli_piasters || 0) / 1000);
    const managers = findManagersAndOwners();
    const mgrOptions = managers
      .map((m) => '<option value="' + esc(m.id) + '">' + esc(m.name) + '</option>')
      .join('');

    openModal(
      'قفل الأسعار — تعديل سعر: ' + line.name,
      '<p class="muted-sm">السعر الحالي: <strong class="tabular">' +
        esc(fmtEgp(line.unit_price_piasters)) +
        '</strong> | التكلفة: <strong class="tabular">' +
        esc(fmtEgp(costPiasters)) +
        '</strong></p>' +
        '<div><label class="field-label">السعر الجديد للقطعة (بالقرش)</label><input type="number" id="mo-new-price" value="' +
        esc(line.unit_price_piasters) +
        '" /></div>' +
        '<div><label class="field-label">السبب</label><input type="text" id="mo-price-reason" value="تعديل سعر معتمد" /></div>' +
        '<div><label class="field-label">المدير المعتمد</label><select id="mo-mgr-id">' +
        mgrOptions +
        '</select></div>' +
        '<div><label class="field-label">PIN المدير (جرّب 9988 أو اتركه فارغاً لاختبار المنع)</label><input type="password" id="mo-mgr-pin" placeholder="••••" /></div>' +
        '<p id="mo-price-err" class="inline-error" hidden></p>' +
        '<button type="button" class="btn btn-primary btn-block" id="mo-price-submit">اعتماد تعديل السعر</button>',
      (body) => {
        body.querySelector('#mo-price-submit').addEventListener('click', () => {
          void (async () => {
            const errEl = body.querySelector('#mo-price-err');
            errEl.hidden = true;
            try {
              const newPrice = Number(body.querySelector('#mo-new-price').value);
              const reason = body.querySelector('#mo-price-reason').value;
              const approverId = body.querySelector('#mo-mgr-id').value;
              const approverPin = body.querySelector('#mo-mgr-pin').value.trim();

              const srv = await ensureServerOrder();
              const orderItemId = line.order_item_id || srv.order_item_ids[idx];

              const overrideRes = (
                await runAction('pos.order.overrideItemPrice', {
                  order_id: srv.order_id,
                  order_item_id: orderItemId,
                  new_unit_price_piasters: newPrice,
                  reason,
                  approved_by: approverPin ? approverId : undefined,
                  approver_pin: approverPin || undefined,
                })
              ).data;

              line.unit_price_piasters = overrideRes.new_unit_price_piasters;
              state.serverOrder.total_piasters = overrideRes.total_piasters;
              state.serverOrder.subtotal_piasters = state.cart.reduce(
                (s, l) => s + l.unit_price_piasters * l.quantity,
                0,
              );
              closeModal();
              toast('تم تعديل السعر بموافقة المدير', 'ok');
              renderPosScreen(document.getElementById('screen-host'));
            } catch (err) {
              errEl.textContent = err.message;
              errEl.hidden = false;
            }
          })();
        });
      },
    );
  }

  function openDiscountModal() {
    const managers = findManagersAndOwners();
    const mgrOptions = managers
      .map((m) => '<option value="' + esc(m.id) + '">' + esc(m.name) + '</option>')
      .join('');

    openModal(
      'تطبيق خصم على الفاتورة',
      '<div><label class="field-label">قيمة الخصم (بالقرش — مثلاً 1000 = 10 جنيه)</label><input type="number" id="mo-disc-val" value="1000" min="0" /></div>' +
        '<div><label class="field-label">سبب الخصم</label><input type="text" id="mo-disc-reason" value="خصم عميل" /></div>' +
        '<div><label class="field-label">المدير المعتمد (عند تجاوز 5% أو البيع تحت التكلفة)</label><select id="mo-disc-mgr">' +
        mgrOptions +
        '</select></div>' +
        '<div><label class="field-label">PIN المدير (اختياري ضمن حد الـ 5% — مطلوب إذا زاد)</label><input type="password" id="mo-disc-pin" placeholder="9988" /></div>' +
        '<p id="mo-disc-err" class="inline-error" hidden></p>' +
        '<button type="button" class="btn btn-primary btn-block" id="mo-disc-apply">تطبيق الخصم</button>',
      (body) => {
        body.querySelector('#mo-disc-apply').addEventListener('click', () => {
          void (async () => {
            const errEl = body.querySelector('#mo-disc-err');
            errEl.hidden = true;
            try {
              const val = Number(body.querySelector('#mo-disc-val').value);
              const reason = body.querySelector('#mo-disc-reason').value;
              const mgrId = body.querySelector('#mo-disc-mgr').value;
              const mgrPin = body.querySelector('#mo-disc-pin').value.trim();

              const srv = await ensureServerOrder();
              const discRes = (
                await runAction('pos.order.applyDiscount', {
                  order_id: srv.order_id,
                  discount_type: 'amount',
                  value: val,
                  reason,
                  approved_by: mgrPin ? mgrId : undefined,
                  approver_pin: mgrPin || undefined,
                })
              ).data;

              state.serverOrder.discount_piasters = discRes.discount_piasters;
              state.serverOrder.total_piasters = discRes.total_piasters;
              closeModal();
              toast('تم تطبيق الخصم بنجاح', 'ok');
              renderPosScreen(document.getElementById('screen-host'));
            } catch (err) {
              errEl.textContent = err.message;
              errEl.hidden = false;
            }
          })();
        });
      },
    );
  }

  async function openPaymentModal() {
    const srv = await ensureServerOrder();
    const total = srv.total_piasters;
    let selectedMethod = 'cash';
    let tenderedPiasters = total;

    openModal(
      'تحصيل وسداد الطلب #' + srv.order_number,
      '<div class="total-row grand" style="margin-bottom:6px;"><span>المطلوب سداده</span><strong class="tabular">' +
        esc(fmtEgp(total)) +
        '</strong></div>' +
        '<div><label class="field-label">وسيلة الدفع</label>' +
        '<div class="denom-chips" id="pay-method-tabs">' +
        '<button type="button" class="btn btn-ink btn-sm" data-method="cash">نقدي (Cash)</button>' +
        '<button type="button" class="btn btn-sm" data-method="card">بطاقة بنكية</button>' +
        '<button type="button" class="btn btn-sm" data-method="wallet">محفظة إلكترونية</button>' +
        '<button type="button" class="btn btn-sm" data-method="instapay">إنستاباي</button>' +
        '</div></div>' +
        '<div id="cash-tender-section">' +
        '<label class="field-label">فئات العملة المصرية المستلمة من العميل</label>' +
        '<div class="denom-chips" style="margin-bottom:8px;">' +
        '<button type="button" class="btn btn-sm" data-exact="1">المبلغ بالضبط</button>' +
        '<button type="button" class="btn btn-sm" data-add-egp="50">+50</button>' +
        '<button type="button" class="btn btn-sm" data-add-egp="100">+100</button>' +
        '<button type="button" class="btn btn-sm" data-add-egp="200">+200</button>' +
        '<button type="button" class="btn btn-sm" data-add-egp="500">+500</button>' +
        '<button type="button" class="btn btn-sm" data-add-egp="1000">+1000</button>' +
        '</div>' +
        '<label class="field-label">المستلم نقدياً (بالقرش)</label>' +
        '<input type="number" id="pay-tendered-input" value="' +
        esc(tenderedPiasters) +
        '" min="' +
        esc(total) +
        '" />' +
        '<div class="total-row" style="margin-top:8px;"><span>الباقي للعميل</span><strong class="tabular" id="pay-change-label">' +
        esc(fmtEgp(0)) +
        '</strong></div>' +
        '</div>' +
        '<p id="pay-err" class="inline-error" hidden></p>' +
        '<button type="button" class="btn btn-primary btn-lg btn-block" id="btn-confirm-pay">تأكيد السداد وطباعة الريسيت</button>',
      (body) => {
        const cashSection = body.querySelector('#cash-tender-section');
        const tenderInput = body.querySelector('#pay-tendered-input');
        const changeLabel = body.querySelector('#pay-change-label');

        const syncChange = () => {
          const tVal = Math.max(0, Number(tenderInput.value || total));
          changeLabel.textContent = fmtEgp(Math.max(0, tVal - total));
        };

        body.querySelectorAll('#pay-method-tabs button').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedMethod = btn.dataset.method;
            body.querySelectorAll('#pay-method-tabs button').forEach((b) => {
              b.className = 'btn btn-sm' + (b === btn ? ' btn-ink' : '');
            });
            cashSection.hidden = selectedMethod !== 'cash';
          });
        });

        body.querySelector('[data-exact="1"]').addEventListener('click', () => {
          tenderedPiasters = total;
          tenderInput.value = String(total);
          syncChange();
        });

        body.querySelectorAll('[data-add-egp]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const egp = Number(btn.dataset.addEgp);
            tenderedPiasters = Math.max(total, Number(tenderInput.value || 0)) + egp * 100;
            tenderInput.value = String(tenderedPiasters);
            syncChange();
          });
        });

        tenderInput.addEventListener('input', syncChange);

        body.querySelector('#btn-confirm-pay').addEventListener('click', () => {
          void (async () => {
            const errEl = body.querySelector('#pay-err');
            errEl.hidden = true;
            try {
              const tVal = selectedMethod === 'cash' ? Number(tenderInput.value || total) : total;
              const changeVal = selectedMethod === 'cash' ? Math.max(0, tVal - total) : 0;
              const paymentPayload = {
                payment_method: selectedMethod,
                amount_piasters: total,
              };
              if (selectedMethod === 'cash') {
                paymentPayload.cash_tendered_piasters = tVal;
                paymentPayload.change_piasters = changeVal;
              }

              const payOut = (
                await runAction('pos.order.payAndComplete', {
                  order_id: srv.order_id,
                  payments: [paymentPayload],
                })
              ).data;

              const soldSummary = {
                orderNumber: srv.order_number,
                items: state.cart.slice(),
                totalPiasters: payOut.total_piasters,
                method: selectedMethod,
                changePiasters: changeVal,
                customer: state.selectedCustomer,
              };

              state.cart = [];
              state.serverOrder = null;
              state.selectedCustomer = null;
              await refreshBootstrap();
              renderPosScreen(document.getElementById('screen-host'));

              showReceiptModal(soldSummary);
              toast('تم تحصيل الفاتورة وخصم المخزون تلقائياً', 'ok');
            } catch (err) {
              errEl.textContent = err.message;
              errEl.hidden = false;
            }
          })();
        });
      },
    );
  }

  function showReceiptModal(summary) {
    const linesHtml = summary.items
      .map(
        (l) =>
          '<div class="total-row"><span>' +
          esc(l.name) +
          ' × ' +
          esc(l.quantity) +
          '</span><span class="tabular">' +
          esc(fmtEgp(l.unit_price_piasters * l.quantity)) +
          '</span></div>',
      )
      .join('');

    openModal(
      'إيصال بيع معتمد #' + summary.orderNumber,
      '<div class="receipt-box">' +
        '<div style="text-align:center;margin-bottom:10px;"><strong>NexSolutions — فرع المعادي</strong><br /><span class="muted-xs">إيصال ضريبي مبسّط #' +
        esc(summary.orderNumber) +
        '</span></div>' +
        linesHtml +
        '<hr style="border:none;border-top:1px dashed #cbd5e1;margin:8px 0;" />' +
        '<div class="total-row grand"><span>الإجمالي</span><span class="tabular">' +
        esc(fmtEgp(summary.totalPiasters)) +
        '</span></div>' +
        '<div class="total-row"><span>الوسيلة</span><span>' +
        esc(summary.method) +
        '</span></div>' +
        (summary.changePiasters > 0
          ? '<div class="total-row"><span>الباقي</span><span class="tabular">' +
            esc(fmtEgp(summary.changePiasters)) +
            '</span></div>'
          : '') +
        (summary.customer
          ? '<div class="total-row"><span>العميل</span><span>' +
            esc(summary.customer.name) +
            '</span></div>'
          : '') +
        '</div>' +
        '<button type="button" class="btn btn-primary btn-block" id="btn-close-receipt">فاتورة جديدة</button>',
      (body) => {
        body.querySelector('#btn-close-receipt').addEventListener('click', closeModal);
      },
    );
  }

  // ==================== SCREEN: SHIFTS (Blind Close) ====================
  function renderShiftsScreen(host) {
    const bs = state.bootstrap;
    if (!bs.open_shift) {
      host.innerHTML =
        '<div class="screen-head"><h2>الوردية والتقفيل الأعمى</h2></div>' +
        '<section class="panel"><p class="muted-sm">لا توجد وردية مفتوحة حالياً. افتح وردية من شاشة الكاشير.</p></section>';
      return;
    }

    const denoms = [20000, 10000, 5000, 2000, 1000, 500];
    const counts = {};
    denoms.forEach((d) => {
      counts[d] = 0;
    });

    const calcTotal = () => {
      let sum = 0;
      denoms.forEach((d) => {
        sum += d * (counts[d] || 0);
      });
      return sum;
    };

    host.innerHTML =
      '<div class="screen-head"><h2>التقفيل الأعمى للوردية</h2>' +
      '<span class="status-pill warn">الرصيد المتوقع مخفي عمداً عن الكاشير</span></div>' +
      '<div class="panel" style="max-width:620px;">' +
      '<p class="muted-sm" style="margin-bottom:14px;">عدّ النقدية الموجودة فعلياً في الدرج وأدخل عدد كل فئة — سيقارن النظام العدّ بالرصيد المحاسبي فور التقفيل.</p>' +
      '<div class="grid-2" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-bottom:14px;">' +
      denoms
        .map(
          (d) =>
            '<div><label class="field-label">فئة ' +
            esc(d / 100) +
            ' ج.م (العدد)</label><input type="number" class="denom-cnt" data-denom="' +
            esc(d) +
            '" value="0" min="0" /></div>',
        )
        .join('') +
      '</div>' +
      '<div class="total-row grand" style="margin-bottom:14px;"><span>إجمالي النقدية المعدودة</span><strong class="tabular" id="blind-counted-display">' +
      esc(fmtEgp(0)) +
      '</strong></div>' +
      '<button type="button" class="btn btn-ink btn-lg btn-block" id="btn-submit-blind-close">اعتماد التقفيل الأعمى وإغلاق الوردية</button>' +
      '<div id="blind-close-result" style="margin-top:14px;"></div>' +
      '</div>';

    const updateSum = () => {
      document.getElementById('blind-counted-display').textContent = fmtEgp(calcTotal());
    };

    host.querySelectorAll('.denom-cnt').forEach((inp) => {
      inp.addEventListener('input', () => {
        counts[Number(inp.dataset.denom)] = Math.max(0, Math.trunc(Number(inp.value || 0)));
        updateSum();
      });
    });

    document.getElementById('btn-submit-blind-close').addEventListener('click', () => {
      void (async () => {
        const totalCounted = calcTotal();
        const denomJson = JSON.stringify(
          denoms
            .filter((d) => counts[d] > 0)
            .map((d) => ({ denomination_piasters: d, count: counts[d] })),
        );
        const closed = (
          await runAction('pos.shift.closeBlind', {
            shift_id: bs.open_shift.id,
            counted_cash_piasters: totalCounted,
            counted_denominations_json: denomJson,
          })
        ).data;

        toast('نتيجة التقفيل: ' + closed.status, 'ok');
        await refreshBootstrap();
        openModal(
          'تقرير إغلاق الوردية',
          '<div class="receipt-box tabular">' +
            '<div class="total-row"><span>الحالة</span><strong>' +
            esc(closed.status) +
            '</strong></div>' +
            '<div class="total-row"><span>المعدود نقدياً</span><strong>' +
            esc(fmtEgp(closed.counted_cash_piasters || totalCounted)) +
            '</strong></div>' +
            '<div class="total-row"><span>المتوقع نقدياً</span><strong>' +
            esc(fmtEgp(closed.expected_cash_piasters)) +
            '</strong></div>' +
            '<div class="total-row grand"><span>الفرق (زيادة/عجز)</span><strong>' +
            esc(fmtEgp(closed.variance_cash_piasters)) +
            '</strong></div>' +
            '</div><button type="button" class="btn btn-primary btn-block" id="btn-ok-close">تم</button>',
          (b) => b.querySelector('#btn-ok-close').addEventListener('click', closeModal),
        );
        await renderCurrentScreen();
      })().catch((err) => toast(err.message, 'error'));
    });
  }

  // ==================== SCREEN: STOCK MATRIX & TRANSFERS (NexStock) ====================
  function renderStockScreen(host) {
    const bs = state.bootstrap;
    const matrix = bs.stock_matrix;
    const warehouses = matrix.warehouses || [];
    const items = (matrix.items || []).filter((it) => {
      if (state.stockLowOnly && !it.is_low_stock) return false;
      if (state.stockSearch) {
        const q = state.stockSearch.toLowerCase();
        return (
          it.name.toLowerCase().includes(q) ||
          it.sku.toLowerCase().includes(q) ||
          (it.barcode || '').toLowerCase().includes(q)
        );
      }
      return true;
    });

    const thWarehouses = warehouses
      .map((w) => '<th>' + esc(w.warehouse_name) + '</th>')
      .join('');

    const rowsHtml = items
      .map((it) => {
        const whCells = warehouses
          .map((w) => {
            const cell = (it.by_warehouse || []).find((c) => c.warehouse_id === w.warehouse_id);
            const qty = cell ? cell.on_hand_base_units : 0;
            const low = cell && cell.is_low_stock;
            return (
              '<td class="tabular">' +
              (low
                ? '<span class="status-pill warn">' + esc(qty) + ' ناقص</span>'
                : '<strong>' + esc(qty) + '</strong>') +
              '</td>'
            );
          })
          .join('');

        return (
          '<tr>' +
          '<td><strong>' +
          esc(it.name) +
          '</strong></td>' +
          '<td><span class="item-sku">' +
          esc(it.sku) +
          (it.barcode ? ' · ' + esc(it.barcode) : '') +
          '</span></td>' +
          '<td class="tabular">' +
          esc(fmtEgp(it.sale_price_piasters)) +
          '</td>' +
          whCells +
          '<td class="tabular">' +
          (it.total_in_transit_base_units > 0
            ? '<span class="status-pill neutral">' + esc(it.total_in_transit_base_units) + ' في الطريق</span>'
            : '0') +
          '</td>' +
          '<td class="tabular"><strong>' +
          esc(it.total_on_hand_base_units) +
          '</strong></td>' +
          '</tr>'
        );
      })
      .join('');

    const transfersHtml =
      (bs.transfers || []).length === 0
        ? '<p class="muted-sm">لا توجد تحويلات مسجلة بين الفروع بعد.</p>'
        : '<div class="card-list">' +
          (bs.transfers || [])
            .map((t) => {
              const fromWh = (bs.warehouses || []).find((w) => w.id === t.from_warehouse_id);
              const toWh = (bs.warehouses || []).find((w) => w.id === t.to_warehouse_id);
              const summaryLines = (t.items || [])
                .map((l) => {
                  const itemObj = (bs.stock_matrix.items || []).find((i) => i.item_id === l.item_id);
                  return (
                    (itemObj ? itemObj.name : l.item_id) +
                    ': مرسَل ' +
                    l.dispatched_quantity_base_units +
                    (t.status !== 'in_transit' ? ' / مستلم ' + l.received_quantity_base_units : '')
                  );
                })
                .join(' · ');

              const badgeCls =
                t.status === 'received'
                  ? 'ok'
                  : t.status === 'received_with_variance'
                    ? 'danger'
                    : 'warn';
              const badgeTxt =
                t.status === 'received'
                  ? 'تم الاستلام'
                  : t.status === 'received_with_variance'
                    ? 'استلام بعجز نقل'
                    : 'في الطريق';

              return (
                '<article class="panel">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">' +
                '<strong>' +
                esc((fromWh ? fromWh.name : t.from_warehouse_id) + ' ← ' + (toWh ? toWh.name : t.to_warehouse_id)) +
                '</strong>' +
                '<span class="status-pill ' +
                badgeCls +
                '">' +
                badgeTxt +
                '</span></div>' +
                '<p class="muted-sm" style="margin-bottom:10px;">' +
                esc(summaryLines) +
                '</p>' +
                (t.status === 'in_transit'
                  ? '<button type="button" class="btn btn-primary btn-sm" data-confirm-trf="' +
                    esc(t.transfer_id) +
                    '">تأكيد الاستلام الفعلي</button>'
                  : '') +
                '</article>'
              );
            })
            .join('') +
          '</div>';

    host.innerHTML =
      '<div class="screen-head">' +
      '<div><h2>NexStock — أرصدة الفروع والتحويلات</h2>' +
      '<p class="muted-sm">اعرف فوراً عندك كام قطعة وفي أنهي فرع</p></div>' +
      '<button type="button" class="btn btn-primary" id="btn-new-transfer">+ تحويل بضاعة بين الفروع</button>' +
      '</div>' +
      '<div class="pos-toolbar">' +
      '<input type="text" id="stock-search-input" style="max-width:360px;" value="' +
      esc(state.stockSearch) +
      '" placeholder="ابحث بالاسم أو الكود SKU أو الباركود..." />' +
      '<button type="button" class="btn' +
      (state.stockLowOnly ? ' btn-ink' : '') +
      '" id="btn-toggle-low-stock">نواقص المخزون فقط (' +
      esc(matrix.low_stock_item_count) +
      ')</button>' +
      '</div>' +
      '<div class="table-wrap" style="margin-bottom:20px;">' +
      '<table class="data-table">' +
      '<thead><tr><th>الصنف</th><th>الكود والباركود</th><th>السعر</th>' +
      thWarehouses +
      '<th>في الطريق</th><th>الإجمالي</th></tr></thead>' +
      '<tbody>' +
      rowsHtml +
      '</tbody></table></div>' +
      '<h3 style="margin:0 0 10px;">حركة تحويلات البضاعة (خطوتين: إرسال ← استلام)</h3>' +
      transfersHtml;

    const searchInp = document.getElementById('stock-search-input');
    searchInp.addEventListener('input', () => {
      state.stockSearch = searchInp.value;
      renderStockScreen(host);
    });
    document.getElementById('btn-toggle-low-stock').addEventListener('click', () => {
      state.stockLowOnly = !state.stockLowOnly;
      renderStockScreen(host);
    });
    document.getElementById('btn-new-transfer').addEventListener('click', openDispatchTransferModal);

    host.querySelectorAll('[data-confirm-trf]').forEach((btn) => {
      btn.addEventListener('click', () => openReceiveTransferModal(btn.dataset.confirmTrf));
    });
  }

  function openDispatchTransferModal() {
    const bs = state.bootstrap;
    const whOpts = (bs.warehouses || [])
      .map((w) => '<option value="' + esc(w.id) + '">' + esc(w.name) + '</option>')
      .join('');
    const itemOpts = (bs.stock_matrix.items || [])
      .map((i) => '<option value="' + esc(i.item_id) + '">' + esc(i.name + ' (' + i.sku + ')') + '</option>')
      .join('');

    openModal(
      'إرسال تحويل مخزني (الخطوة 1: في الطريق)',
      '<div><label class="field-label">من مخزن</label><select id="trf-from">' +
        whOpts +
        '</select></div>' +
        '<div><label class="field-label">إلى مخزن</label><select id="trf-to">' +
        whOpts +
        '</select></div>' +
        '<div><label class="field-label">الصنف</label><select id="trf-item">' +
        itemOpts +
        '</select></div>' +
        '<div><label class="field-label">الكمية (بالقطعة)</label><input type="number" id="trf-qty" value="5" min="1" /></div>' +
        '<div><label class="field-label">ملاحظات</label><input type="text" id="trf-notes" value="تحويل تغذية فرع" /></div>' +
        '<p id="trf-err" class="inline-error" hidden></p>' +
        '<button type="button" class="btn btn-primary btn-block" id="trf-submit">إرسال التحويل</button>',
      (body) => {
        const toSel = body.querySelector('#trf-to');
        if (toSel.options.length > 1) toSel.selectedIndex = toSel.options.length - 1;
        body.querySelector('#trf-submit').addEventListener('click', () => {
          void (async () => {
            const errEl = body.querySelector('#trf-err');
            errEl.hidden = true;
            try {
              await runAction(
                'inventory.transfer.dispatch',
                {
                  from_warehouse_id: body.querySelector('#trf-from').value,
                  to_warehouse_id: body.querySelector('#trf-to').value,
                  items: [
                    {
                      item_id: body.querySelector('#trf-item').value,
                      quantity_base_units: Number(body.querySelector('#trf-qty').value),
                    },
                  ],
                  notes: body.querySelector('#trf-notes').value,
                },
                { actorId: 'user_manager_1' },
              );
              closeModal();
              toast('تم خصم البضاعة من المخزن المرسل وهي الآن في الطريق', 'ok');
              await refreshBootstrap();
              renderStockScreen(document.getElementById('screen-host'));
            } catch (err) {
              errEl.textContent = err.message;
              errEl.hidden = false;
            }
          })();
        });
      },
    );
  }

  function openReceiveTransferModal(transferId) {
    const trf = (state.bootstrap.transfers || []).find((t) => t.transfer_id === transferId);
    if (!trf) return;
    const linesInputs = trf.items
      .map((l) => {
        const itemObj = (state.bootstrap.stock_matrix.items || []).find((i) => i.item_id === l.item_id);
        return (
          '<div><label class="field-label">' +
          esc((itemObj ? itemObj.name : l.item_id) + ' (المُرسل: ' + l.dispatched_quantity_base_units + ')') +
          '</label><input type="number" class="recv-qty-inp" data-item-id="' +
          esc(l.item_id) +
          '" value="' +
          esc(l.dispatched_quantity_base_units) +
          '" min="0" max="' +
          esc(l.dispatched_quantity_base_units) +
          '" /></div>'
        );
      })
      .join('');

    openModal(
      'تأكيد استلام الشحنة بالفرع (الخطوة 2)',
      linesInputs +
        '<div><label class="field-label">ملاحظات الاستلام</label><input type="text" id="recv-notes" value="استلام مطابق" /></div>' +
        '<p id="recv-err" class="inline-error" hidden></p>' +
        '<button type="button" class="btn btn-primary btn-block" id="recv-submit">تأكيد إضافة الكميات للمخزن</button>',
      (body) => {
        body.querySelector('#recv-submit').addEventListener('click', () => {
          void (async () => {
            const errEl = body.querySelector('#recv-err');
            errEl.hidden = true;
            try {
              const receivedItems = Array.from(body.querySelectorAll('.recv-qty-inp')).map((inp) => ({
                item_id: inp.dataset.itemId,
                received_quantity_base_units: Number(inp.value),
              }));
              await runAction(
                'inventory.transfer.confirmReceive',
                {
                  transfer_id: trf.transfer_id,
                  received_items: receivedItems,
                  notes: body.querySelector('#recv-notes').value,
                },
                { actorId: 'user_manager_1' },
              );
              closeModal();
              toast('تم تأكيد استلام الشحنة وتحديث رصيد الفرع', 'ok');
              await refreshBootstrap();
              renderStockScreen(document.getElementById('screen-host'));
            } catch (err) {
              errEl.textContent = err.message;
              errEl.hidden = false;
            }
          })();
        });
      },
    );
  }

  // ==================== SCREEN: CUSTOMERS (NexCRM) ====================
  async function renderCustomersScreen(host) {
    if (state.customerResults === null) {
      const res = await runAction('crm.customer.lookup', { query: state.customerQuery || '0' });
      state.customerResults = res.data.matches || [];
    }

    const cardsHtml =
      state.customerResults.length === 0
        ? '<section class="panel"><p class="muted-sm">لا يوجد عملاء مطابقون للبحث.</p></section>'
        : '<div class="card-list">' +
          state.customerResults
            .map(
              (c) =>
                '<article class="panel">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
                '<div><strong>' +
                esc(c.name) +
                '</strong><br /><span class="muted-xs tabular">' +
                esc(c.phone_display) +
                '</span></div>' +
                (c.is_vip
                  ? '<span class="status-pill ok">عميل VIP</span>'
                  : '<span class="status-pill neutral">عادي</span>') +
                '</div>' +
                '<div class="total-row"><span>عدد الفواتير</span><strong class="tabular">' +
                esc(c.orders_count) +
                '</strong></div>' +
                '<div class="total-row"><span>إجمالي المشتريات</span><strong class="tabular">' +
                esc(fmtEgp(c.total_spent_piasters)) +
                '</strong></div>' +
                '<div class="total-row" style="margin-bottom:10px;"><span>نقاط الولاء</span><strong class="tabular">' +
                esc(c.loyalty_points) +
                ' نقطة</strong></div>' +
                '<a class="btn btn-sm btn-block" href="' +
                esc(c.whatsapp_url) +
                '" target="_blank" rel="noopener noreferrer">إرسال رسالة ترحيب / فاتورة WhatsApp</a>' +
                '</article>',
            )
            .join('') +
          '</div>';

    host.innerHTML =
      '<div class="screen-head">' +
      '<div><h2>NexCRM — العملاء وسجل المشتريات</h2>' +
      '<p class="muted-sm">ابحث بآخر 4 أرقام من تليفون العميل (جرّب 5678)</p></div>' +
      '<button type="button" class="btn btn-primary" id="btn-add-customer">+ إضافة عميل جديد</button>' +
      '</div>' +
      '<div class="pos-toolbar">' +
      '<input type="text" id="crm-search-input" style="max-width:340px;" value="' +
      esc(state.customerQuery) +
      '" placeholder="اكتب اسم العميل أو آخر 4 أرقام..." />' +
      '<button type="button" class="btn btn-ink" id="btn-crm-search">بحث</button>' +
      '</div>' +
      cardsHtml;

    const searchInput = document.getElementById('crm-search-input');
    const doSearch = async () => {
      state.customerQuery = searchInput.value;
      const res = await runAction('crm.customer.lookup', { query: state.customerQuery || '0' });
      state.customerResults = res.data.matches || [];
      await renderCustomersScreen(host);
    };

    document.getElementById('btn-crm-search').addEventListener('click', () => {
      void doSearch();
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void doSearch();
    });
    document.getElementById('btn-add-customer').addEventListener('click', openAddCustomerModal);
  }

  function openAddCustomerModal() {
    openModal(
      'إضافة عميل جديد (NexCRM)',
      '<div><label class="field-label">اسم العميل</label><input type="text" id="cust-name" placeholder="مثلاً: مصطفى عادل" /></div>' +
        '<div><label class="field-label">رقم الموبايل</label><input type="text" id="cust-phone" placeholder="010xxxxxxxx" /></div>' +
        '<div><label class="field-label">العنوان (اختياري)</label><input type="text" id="cust-addr" placeholder="القاهرة" /></div>' +
        '<p id="cust-err" class="inline-error" hidden></p>' +
        '<button type="button" class="btn btn-primary btn-block" id="cust-save">حفظ العميل</button>',
      (body) => {
        body.querySelector('#cust-save').addEventListener('click', () => {
          void (async () => {
            const errEl = body.querySelector('#cust-err');
            errEl.hidden = true;
            try {
              await runAction('crm.customer.upsert', {
                name: body.querySelector('#cust-name').value,
                phone: body.querySelector('#cust-phone').value,
                address: body.querySelector('#cust-addr').value,
              });
              closeModal();
              state.customerResults = null;
              toast('تم حفظ بيانات العميل بنجاح', 'ok');
              await renderCustomersScreen(document.getElementById('screen-host'));
            } catch (err) {
              errEl.textContent = err.message;
              errEl.hidden = false;
            }
          })();
        });
      },
    );
  }

  // ==================== SCREEN: KDS (NexKitchen) ====================
  async function renderKdsScreen(host) {
    const res = await runAction(
      'kds.ticket.list',
      { branch_id: state.bootstrap.active_branch_id },
      { actorId: 'user_manager_1' },
    );
    const tickets = res.data.tickets || [];

    host.innerHTML =
      '<div class="screen-head">' +
      '<div><h2>NexKitchen — شاشة تحضير المطبخ والبار (KDS)</h2>' +
      '<p class="muted-sm">تظهر أوتوماتيك عند تفعيل وضع الكافيه والمطعم</p></div>' +
      '<button type="button" class="btn" id="btn-kds-refresh">تحديث التذاكر</button>' +
      '</div>' +
      (tickets.length === 0
        ? '<section class="panel"><p class="muted-sm">لا توجد تذاكر تحضير مرسلة للمطبخ حالياً. افتح طلب من الكاشير واضغط «إرسال للمطبخ (Fire KDS)».</p></section>'
        : '<div class="card-list">' +
          tickets
            .map(
              (t) =>
                '<article class="panel">' +
                '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
                '<strong>طلب #' +
                esc(t.order_number) +
                (t.table_code ? ' · طاولة ' + esc(t.table_code) : '') +
                '</strong>' +
                '<span class="status-pill neutral">' +
                esc(t.station === 'bar' ? 'البار' : 'المطبخ') +
                ' · ' +
                esc(t.status) +
                '</span></div>' +
                t.items
                  .map(
                    (it) =>
                      '<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-top:1px solid var(--border);">' +
                      '<span class="muted-sm">صنف #' +
                      esc(it.order_item_id.slice(-6)) +
                      ' (' +
                      esc(it.status) +
                      ')</span>' +
                      '<div style="display:flex;gap:4px;">' +
                      '<button type="button" class="btn btn-sm" data-kds-item="' +
                      esc(it.ticket_item_id) +
                      '" data-next-status="ready">جاهز</button>' +
                      '<button type="button" class="btn btn-sm btn-primary" data-kds-item="' +
                      esc(it.ticket_item_id) +
                      '" data-next-status="served">تم التقديم</button>' +
                      '</div></div>',
                  )
                  .join('') +
                '</article>',
            )
            .join('') +
          '</div>');

    document.getElementById('btn-kds-refresh').addEventListener('click', () => {
      void renderKdsScreen(host);
    });
    host.querySelectorAll('[data-kds-item]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void (async () => {
          await runAction(
            'kds.ticket.updateItemStatus',
            { ticket_item_id: btn.dataset.kdsItem, status: btn.dataset.nextStatus },
            { actorId: 'user_manager_1' },
          );
          toast('تم تحديث حالة التحضير', 'ok');
          await renderKdsScreen(host);
        })().catch((err) => toast(err.message, 'error'));
      });
    });
  }

  // ==================== SCREEN: OWNER DASHBOARD (NexPulse) ====================
  async function renderOwnerScreen(host) {
    const data = await apiGet('/api/owner/summary?branch_id=' + encodeURIComponent(state.bootstrap.active_branch_id));
    state.ownerSummary = data;
    const sum = data.summary;
    const parityOk = data.parity && data.parity.ok && data.stock_parity && data.stock_parity.ok;

    host.innerHTML =
      '<div class="screen-head">' +
      '<div><h2>NexPulse — لوحة المالك (المزامنة السحابية والأرصدة)</h2>' +
      '<p class="muted-sm">كل الأرقام محدثة ومطابقة بين الفرع والسحابة</p></div>' +
      '<span class="status-pill ' +
      (parityOk ? 'ok' : 'danger') +
      '">' +
      (parityOk ? 'تطابق كامل بالقرش وبالقطعة (0 فرق)' : 'يوجد فرق تطابق') +
      '</span></div>' +
      '<div class="kpi-grid tabular">' +
      '<div class="kpi-card"><div class="kpi-label">صافي التحصيل</div><div class="kpi-val">' +
      esc(fmtEgp(sum.net_collected_piasters)) +
      '</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">الطلبات المكتملة</div><div class="kpi-val">' +
      esc(sum.completed_orders_count) +
      '</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">النقدية المتوقعة بالدرج</div><div class="kpi-val">' +
      esc(fmtEgp(sum.expected_cash_total_piasters)) +
      '</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">ضريبة المخرجات (GL VAT)</div><div class="kpi-val">' +
      esc(fmtEgp(sum.gl_vat_output_net_piasters)) +
      '</div></div>' +
      '</div>' +
      '<div class="panel" style="margin-bottom:16px;">' +
      '<h3 style="margin:0 0 10px;">ملخص أرصدة الفروع السحابية (بالمخزن)</h3>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr><th>الصنف</th><th>SKU</th>' +
      (data.stock_matrix.warehouses || []).map((w) => '<th>' + esc(w.warehouse_name) + '</th>').join('') +
      '<th>الإجمالي</th></tr></thead><tbody>' +
      (data.stock_matrix.items || [])
        .map(
          (i) =>
            '<tr><td>' +
            esc(i.name) +
            '</td><td class="item-sku">' +
            esc(i.sku) +
            '</td>' +
            i.by_warehouse.map((c) => '<td class="tabular">' + esc(c.on_hand_base_units) + '</td>').join('') +
            '<td class="tabular"><strong>' +
            esc(i.total_on_hand_base_units) +
            '</strong></td></tr>',
        )
        .join('') +
      '</tbody></table></div></div>';
  }

  // ==================== SCREEN: ACCOUNTING (NexBooks Quick View) ====================
  async function renderAccountingScreen(host) {
    const res = await runAction(
      'accounting.reports.balances',
      { branch_id: state.bootstrap.active_branch_id },
      { actorId: 'user_owner_default' },
    );
    const bal = res.data;

    host.innerHTML =
      '<div class="screen-head">' +
      '<div><h2>NexBooks — ميزان المراجعة (35 حساب)</h2>' +
      '<p class="muted-sm">قيود مزدوجة آلية من كل عملية بيع ومخزن</p></div>' +
      '<span class="status-pill ' +
      (bal.is_balanced ? 'ok' : 'danger') +
      '">' +
      (bal.is_balanced ? 'ميزان المراجعة متزن' : 'غير متزن') +
      '</span></div>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr><th>كود</th><th>الحساب</th><th>النوع</th><th>مدين</th><th>دائن</th><th>الرصيد الصافي</th></tr></thead><tbody>' +
      (bal.accounts || [])
        .filter((a) => a.debit_piasters > 0 || a.credit_piasters > 0)
        .map(
          (a) =>
            '<tr><td class="item-sku">' +
            esc(a.code) +
            '</td><td><strong>' +
            esc(a.name) +
            '</strong></td><td>' +
            esc(a.account_type) +
            '</td><td class="tabular">' +
            esc(fmtEgp(a.debit_piasters)) +
            '</td><td class="tabular">' +
            esc(fmtEgp(a.credit_piasters)) +
            '</td><td class="tabular"><strong>' +
            esc(fmtEgp(a.net_balance_piasters)) +
            '</strong></td></tr>',
        )
        .join('') +
      '</tbody></table></div>';
  }

  // ==================== SCREEN: NEXPILOT AI PROPOSALS ====================
  async function renderPilotScreen(host) {
    const res = await apiGet('/api/proposals?branch_id=' + encodeURIComponent(state.bootstrap.active_branch_id));
    const proposals = res.proposals || [];
    const managers = findManagersAndOwners();
    const approverOpts = managers
      .map((m) => '<option value="' + esc(m.id) + '">' + esc(m.name) + '</option>')
      .join('');

    host.innerHTML =
      '<div class="screen-head">' +
      '<div><h2>NexPilot — مساعد المالك الآمن (Dry-Run Proposals)</h2>' +
      '<p class="muted-sm">الـ AI يقترح مسودات فقط — التنفيذ مستحيل بدون موافقة + PIN المدير أو المالك</p></div>' +
      '<button type="button" class="btn btn-primary" id="btn-new-proposal">+ توليد مسودة اقتراح تغذية</button>' +
      '</div>' +
      '<div class="card-list">' +
      proposals
        .map((p) => {
          const stCls =
            p.status === 'executed' ? 'ok' : p.status === 'rejected' ? 'danger' : 'warn';
          const stLabel =
            p.status === 'executed'
              ? 'تم التنفيذ باعتماد بشري'
              : p.status === 'rejected'
                ? 'مرفوض'
                : 'بانتظار PIN المالك/المدير';
          return (
            '<article class="panel">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">' +
            '<span class="item-sku">' +
            esc(p.action_name) +
            '</span><span class="status-pill ' +
            stCls +
            '">' +
            stLabel +
            '</span></div>' +
            '<p style="margin:0 0 10px;font-weight:600;">' +
            esc(p.summary_ar) +
            '</p>' +
            (p.status === 'pending_approval'
              ? '<div style="display:flex;gap:8px;">' +
                '<button type="button" class="btn btn-primary btn-sm" data-approve-prop="' +
                esc(p.proposal_id) +
                '">اعتماد وتنفيذ بـ PIN</button>' +
                '<button type="button" class="btn btn-danger btn-sm" data-reject-prop="' +
                esc(p.proposal_id) +
                '">رفض</button></div>'
              : '<span class="muted-xs">audit_id: ' + esc(p.executed_audit_id || p.decision_reason || '-') + '</span>') +
            '</article>'
          );
        })
        .join('') +
      '</div>';

    document.getElementById('btn-new-proposal').addEventListener('click', () => {
      void (async () => {
        await apiPost('/api/proposals/create', {
          branch_id: state.bootstrap.active_branch_id,
          action_name: 'inventory.transfer.dispatch',
          payload: {
            from_warehouse_id: 'wh_central',
            to_warehouse_id: 'wh_nasr',
            items: [{ item_id: 'item_shu_wht_43', quantity_base_units: 3 }],
            notes: 'اقتراح ذكي لتعويض سنيكرز 43 في مدينة نصر',
          },
          summary_ar: 'فرع مدينة نصر به 3 قطع فقط من سنيكرز أبيض 43 — اقتراح إرسال 3 قطع من المخزن الرئيسي.',
        });
        toast('تم إنشاء مسودة Dry-Run بانتظار موافقة المالك', 'ok');
        await renderPilotScreen(host);
      })().catch((err) => toast(err.message, 'error'));
    });

    host.querySelectorAll('[data-approve-prop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const propId = btn.dataset.approveProp;
        openModal(
          'اعتماد مسودة NexPilot بـ PIN المالك/المدير',
          '<div><label class="field-label">المعتمد</label><select id="prop-approver-id">' +
            approverOpts +
            '</select></div>' +
            '<div><label class="field-label">PIN الاعتماد (مدير: 9988 | مالك: 0000)</label><input type="password" id="prop-approver-pin" placeholder="••••" /></div>' +
            '<p id="prop-err" class="inline-error" hidden></p>' +
            '<button type="button" class="btn btn-primary btn-block" id="prop-confirm-btn">تأكيد وتنفيذ العملية الآن</button>',
          (body) => {
            body.querySelector('#prop-confirm-btn').addEventListener('click', () => {
              void (async () => {
                const errEl = body.querySelector('#prop-err');
                errEl.hidden = true;
                try {
                  await apiPost('/api/proposals/approve', {
                    proposal_id: propId,
                    approver_user_id: body.querySelector('#prop-approver-id').value,
                    approver_pin: body.querySelector('#prop-approver-pin').value,
                    device_id: 'device_srv_br1',
                  });
                  closeModal();
                  toast('تم اعتماد وتنفيذ المسودة وتسجيلها في سجل التدقيق', 'ok');
                  await refreshBootstrap();
                  await renderPilotScreen(host);
                } catch (err) {
                  errEl.textContent = err.message;
                  errEl.hidden = false;
                }
              })();
            });
          },
        );
      });
    });

    host.querySelectorAll('[data-reject-prop]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void (async () => {
          await apiPost('/api/proposals/reject', {
            proposal_id: btn.dataset.rejectProp,
            reviewer_user_id: state.user.id,
            reason: 'مرفوض من واجهة المالك',
          });
          toast('تم رفض المسودة بدون تنفيذ أي تغيير', 'ok');
          await renderPilotScreen(host);
        })().catch((err) => toast(err.message, 'error'));
      });
    });
  }

  // ==================== ERROR BOUNDARY ROUTER ====================
  async function renderCurrentScreen() {
    const host = document.getElementById('screen-host');
    try {
      if (state.activeRoute === '/pos') {
        renderPosScreen(host);
      } else if (state.activeRoute === '/shifts') {
        renderShiftsScreen(host);
      } else if (state.activeRoute === '/stock') {
        renderStockScreen(host);
      } else if (state.activeRoute === '/customers') {
        await renderCustomersScreen(host);
      } else if (state.activeRoute === '/kds') {
        await renderKdsScreen(host);
      } else if (state.activeRoute === '/owner') {
        await renderOwnerScreen(host);
      } else if (state.activeRoute === '/accounting') {
        await renderAccountingScreen(host);
      } else if (state.activeRoute === '/pilot') {
        await renderPilotScreen(host);
      } else {
        renderPosScreen(host);
      }
    } catch (err) {
      // UI Error Boundary: contains error to current screen so POS never crashes globally
      host.innerHTML =
        '<section class="panel" style="max-width:520px;margin:24px auto;">' +
        '<h3>حدث خطأ معزول في هذا الـ Plugin</h3>' +
        '<p class="inline-error">' +
        esc(err.message) +
        '</p>' +
        '<button type="button" class="btn btn-ink" id="btn-fallback-pos" style="margin-top:12px;">العودة لشاشة الكاشير</button>' +
        '</section>';
      const backBtn = document.getElementById('btn-fallback-pos');
      if (backBtn) {
        backBtn.addEventListener('click', () => {
          state.activeRoute = '/pos';
          renderSidebar();
          void renderCurrentScreen();
        });
      }
    }
  }

  // ==================== LOGIN & TOPBAR CONTROLS ====================
  async function doLogin() {
    const errEl = document.getElementById('login-error');
    errEl.hidden = true;
    const pin = document.getElementById('pin-input').value.trim();
    if (!pin) {
      errEl.textContent = 'أدخل رقم الـ PIN أولاً';
      errEl.hidden = false;
      return;
    }

    try {
      const res = await apiPost('/api/auth/login', {
        user_id: state.selectedLoginUserId,
        pin_code: pin,
        device_id: 'device_srv_br1',
      });
      state.user = res.user;
      document.getElementById('pin-input').value = '';
      document.getElementById('login-view').hidden = true;
      document.getElementById('topbar').hidden = false;
      document.getElementById('workspace').hidden = false;
      renderTopbar();
      renderSidebar();
      await renderCurrentScreen();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  }

  document.querySelectorAll('.pad-key[data-digit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const inp = document.getElementById('pin-input');
      inp.value = inp.value + btn.dataset.digit;
    });
  });

  document.querySelector('[data-pad-action="clear"]').addEventListener('click', () => {
    document.getElementById('pin-input').value = '';
    document.getElementById('login-error').hidden = true;
  });

  document.getElementById('btn-login-submit').addEventListener('click', () => {
    void doLogin();
  });

  document.getElementById('pin-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void doLogin();
  });

  document.getElementById('btn-logout').addEventListener('click', () => {
    state.user = null;
    state.selectedLoginUserId = null;
    document.getElementById('topbar').hidden = true;
    document.getElementById('workspace').hidden = true;
    document.getElementById('login-view').hidden = false;
    renderLoginPicks();
  });

  document.querySelectorAll('.seg-btn[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void (async () => {
        const res = await apiPost('/api/plugins/preset', {
          branch_id: state.bootstrap.active_branch_id,
          preset: btn.dataset.preset,
          actor_id: state.user ? state.user.id : 'user_owner_default',
        });
        state.bootstrap.active_preset = res.active_preset;
        state.bootstrap.plugins = res.plugins;
        state.bootstrap.ui_slots = res.ui_slots;
        state.selectedCategory = 'all';
        renderTopbar();
        renderSidebar();
        await renderCurrentScreen();
        toast('تم التبديل إلى وضع: ' + btn.textContent, 'ok');
      })().catch((err) => toast(err.message, 'error'));
    });
  });

  // Boot application
  void refreshBootstrap().catch((err) => {
    const errEl = document.getElementById('login-error');
    errEl.textContent = 'تعذر الاتصال بسيرفر الفرع: ' + err.message;
    errEl.hidden = false;
  });
})();
