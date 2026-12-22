
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

/* =========================================
   SOVA POS — FULL APP
   Compatible with the supplied index.html
========================================= */

const $ = id => document.getElementById(id);

const money = n =>
  `${Number(n || 0).toLocaleString('ar-EG')} ج.م`;

const esc = value =>
  String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));

const supabase = createClient(
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true
    }
  }
);

const QUEUE_KEY = 'sova_pos_queue_v3';

let user = null;
let role = 'cashier';
let products = [];
let allProducts = [];
let cart = [];
let orders = [];
let selectedCategory = 'الكل';
let pending = [];
let busy = false;
let toastTimer = null;

/* =========================================
   GENERAL
========================================= */

try {
  pending = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
  if (!Array.isArray(pending)) pending = [];
} catch {
  pending = [];
}

function message(id, value) {
  const el = $(id);
  if (el) el.textContent = value || '';
}

function notify(value) {
  const el = $('toast');
  if (!el) return;

  el.textContent = value;
  el.classList.add('show');

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, 3200);
}

function setHidden(id, hidden) {
  const el = $(id);
  if (el) el.hidden = hidden;
}

function savePending() {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(pending));
  } catch (error) {
    console.error(error);
    notify('تعذر حفظ الطلب محليًا');
  }
}

function canManage() {
  return role === 'admin' || role === 'manager';
}

function setOnline() {
  const online = navigator.onLine;

  if ($('netState')) {
    $('netState').textContent = online
      ? '● متصل بالإنترنت'
      : '● بدون إنترنت';

    $('netState').classList.toggle('offline', !online);
  }

  if ($('connectionText')) {
    $('connectionText').textContent =
      online ? 'متصل' : 'بدون إنترنت';
  }
}

function withTimeout(promise, ms, errorText) {
  let timer;

  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(errorText || 'انتهت مهلة الاتصال')),
        ms
      );
    })
  ]).finally(() => clearTimeout(timer));
}

function buttonLoading(button, loading, text) {
  if (!button) return;

  if (loading) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.textContent = text || 'جاري التنفيذ...';
  } else {
    button.disabled = false;
    button.textContent =
      button.dataset.originalText || text || 'حفظ';
  }
}

/* =========================================
   AUTHENTICATION
========================================= */

function resolveRole(currentUser) {
  const value =
    currentUser?.app_metadata?.role ||
    currentUser?.user_metadata?.role ||
    'cashier';

  return ['admin', 'manager', 'kitchen', 'cashier'].includes(value)
    ? value
    : 'cashier';
}

function showLogin() {
  setHidden('loginScreen', false);
  setHidden('app', true);
  setHidden('logoutBtn', true);
}

function showApp() {
  setHidden('loginScreen', true);
  setHidden('app', false);
  setHidden('logoutBtn', false);

  if ($('userLabel')) {
    $('userLabel').textContent = user?.email || '';
  }

  document.querySelectorAll('.manager-only').forEach(el => {
    el.hidden = !canManage();
  });

  setOnline();

  showView('cash');

  loadProducts();
  loadOrders();
  syncQueue();
}

async function activateSession(currentUser) {
  if (!currentUser) {
    user = null;
    role = 'cashier';
    showLogin();
    return;
  }

  user = currentUser;
  role = resolveRole(currentUser);

  showApp();
}

if ($('loginForm')) {
  $('loginForm').addEventListener('submit', async event => {
    event.preventDefault();

    const email = $('email')?.value.trim() || '';
    const password = $('password')?.value || '';
    const button = $('loginForm').querySelector('[type="submit"]');

    if (!email || !password) {
      message('loginMsg', 'اكتب البريد الإلكتروني وكلمة المرور');
      return;
    }

    buttonLoading(button, true, 'جاري تسجيل الدخول...');
    message('loginMsg', 'جاري تسجيل الدخول...');

    try {
      const { data, error } = await withTimeout(
        supabase.auth.signInWithPassword({ email, password }),
        20000,
        'الاتصال استغرق وقتًا طويلًا. افحص الإنترنت وإعدادات Supabase.'
      );

      if (error) throw error;
      if (!data?.user) throw new Error('تعذر تحميل بيانات الحساب');

      await activateSession(data.user);

      if ($('password')) $('password').value = '';
      message('loginMsg', '');
      notify('تم تسجيل الدخول بنجاح');

    } catch (error) {
      console.error('LOGIN ERROR:', error);
      message('loginMsg', 'فشل تسجيل الدخول: ' + error.message);

    } finally {
      buttonLoading(button, false, 'دخول النظام');
    }
  });
}

if ($('logoutBtn')) {
  $('logoutBtn').addEventListener('click', async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;

      user = null;
      role = 'cashier';
      cart = [];
      renderCart();
      showLogin();
      notify('تم تسجيل الخروج');

    } catch (error) {
      notify('تعذر تسجيل الخروج: ' + error.message);
    }
  });
}

supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_OUT') {
    user = null;
    role = 'cashier';
    cart = [];
    renderCart();
    showLogin();
  }
});

async function restoreSession() {
  try {
    const { data, error } = await withTimeout(
      supabase.auth.getSession(),
      12000,
      'تعذر الاتصال بـ Supabase'
    );

    if (error) throw error;

    if (data?.session?.user) {
      await activateSession(data.session.user);
    } else {
      showLogin();
    }

  } catch (error) {
    console.error('SESSION ERROR:', error);
    showLogin();
    message('loginMsg', 'تعذر استعادة الجلسة: ' + error.message);
  }
}

/* =========================================
   NAVIGATION
========================================= */

function showView(name) {
  document.querySelectorAll('.view').forEach(view => {
    view.classList.toggle(
      'active',
      view.id === `view-${name}`
    );
    view.hidden = view.id !== `view-${name}`;
  });

  document.querySelectorAll('[data-view]').forEach(button => {
    button.classList.toggle(
      'active',
      button.dataset.view === name
    );
  });

  if (name === 'orders') loadOrders();
  if (name === 'kitchen') loadOrders();

  if (name === 'menu' && canManage()) {
    renderAdminProducts();
  }

  if (name === 'reports' && canManage()) {
    renderReports();
  }
}

document.querySelectorAll('[data-view]').forEach(button => {
  button.addEventListener('click', () => {
    const name = button.dataset.view;

    if (
      ['menu', 'reports', 'staff'].includes(name) &&
      !canManage()
    ) {
      notify('هذه الصفحة متاحة للمدير فقط');
      return;
    }

    showView(name);
  });
});

/* =========================================
   PRODUCTS
========================================= */

async function loadProducts() {
  if (!navigator.onLine) {
    if (!products.length && $('productGrid')) {
      $('productGrid').innerHTML =
        '<div class="empty">لا يوجد اتصال بالإنترنت</div>';
    }
    return;
  }

  const grid = $('productGrid');

  try {
    if (grid && !products.length) {
      grid.innerHTML = '<div class="empty">جاري تحميل المنتجات...</div>';
    }

    const { data, error } = await supabase
      .from('products')
      .select('id,name,category,price,image,active')
      .order('name');

    if (error) throw error;

    allProducts = data || [];
    products = allProducts.filter(p => p.active !== false);

    renderCategories();
    renderProducts();
    renderCart();

    if (canManage()) {
      renderAdminProducts();
      renderCategoryOptions();
    }

  } catch (error) {
    console.error('PRODUCT LOAD ERROR:', error);

    if (grid) {
      grid.innerHTML =
        `<div class="empty">تعذر تحميل المنتجات: ${esc(error.message)}</div>`;
    }
  }
}

function renderCategories() {
  const el = $('categories');
  if (!el) return;

  const categories = [
    'الكل',
    ...new Set(products.map(p => p.category).filter(Boolean))
  ];

  if (!categories.includes(selectedCategory)) {
    selectedCategory = 'الكل';
  }

  el.innerHTML = categories.map(name => `
    <button
      type="button"
      class="category ${name === selectedCategory ? 'active' : ''}"
      data-category="${esc(name)}">
      ${esc(name)}
    </button>
  `).join('');
}

if ($('categories')) {
  $('categories').addEventListener('click', event => {
    const button = event.target.closest('[data-category]');
    if (!button) return;

    selectedCategory = button.dataset.category;
    renderCategories();
    renderProducts();
  });
}

function renderProducts() {
  const el = $('productGrid');
  if (!el) return;

  const list = products.filter(p =>
    selectedCategory === 'الكل' ||
    p.category === selectedCategory
  );

  el.innerHTML = list.map(p => `
    <button type="button" class="product" data-add="${esc(p.id)}">
      <span
        class="photo"
        ${p.image
          ? `style="background-image:url('${esc(p.image)}')"`
          : ''}>
      </span>
      <span class="pname">${esc(p.name)}</span>
      <span class="pmeta">
        <b>${money(p.price)}</b>
        <i class="plus">＋</i>
      </span>
    </button>
  `).join('') || '<div class="empty">لا توجد منتجات في هذا القسم</div>';
}

if ($('productGrid')) {
  $('productGrid').addEventListener('click', event => {
    const button = event.target.closest('[data-add]');
    if (!button) return;

    const product = products.find(
      p => String(p.id) === button.dataset.add
    );

    if (!product) return;

    const existing = cart.find(
      p => String(p.id) === String(product.id)
    );

    if (existing) {
      existing.qty += 1;
    } else {
      cart.push({ ...product, qty: 1 });
    }

    renderCart();
  });
}

if ($('refreshProducts')) {
  $('refreshProducts').addEventListener('click', loadProducts);
}

/* =========================================
   CART
========================================= */

function cartSubtotal() {
  return cart.reduce(
    (sum, p) => sum + Number(p.price || 0) * Number(p.qty || 0),
    0
  );
}

function cartDiscount() {
  const value = Math.max(0, Number($('discount')?.value || 0));
  return Math.min(value, cartSubtotal());
}

function cartTotal() {
  return Math.max(0, cartSubtotal() - cartDiscount());
}

function renderCart() {
  const el = $('cartItems');

  if (el) {
    if (!cart.length) {
      el.innerHTML = '<div class="empty">اختار منتجات من المنيو</div>';
    } else {
      el.innerHTML = cart.map(p => `
        <div class="cart-item">
          <div class="cart-info">
            <b>${esc(p.name)}</b>
            <small>${money(p.price)}</small>
          </div>

          <div class="qty-control">
            <button type="button" data-plus="${esc(p.id)}">+</button>
            <b>${p.qty}</b>
            <button type="button" data-minus="${esc(p.id)}">−</button>
            <button type="button" data-remove="${esc(p.id)}">×</button>
          </div>

          <b>${money(Number(p.price) * p.qty)}</b>
        </div>
      `).join('');
    }
  }

  const subtotal = cartSubtotal();
  const discount = cartDiscount();
  const total = cartTotal();
  const count = cart.reduce((sum, p) => sum + p.qty, 0);

  if ($('subtotal')) $('subtotal').textContent = money(subtotal);
  if ($('discountView')) $('discountView').textContent = money(discount);
  if ($('grandTotal')) $('grandTotal').textContent = money(total);
  if ($('cartCount')) $('cartCount').textContent = count;

  if ($('checkoutBtn')) {
    $('checkoutBtn').disabled = cart.length === 0;
  }

  if ($('checkoutTotal')) {
    $('checkoutTotal').textContent = money(total);
  }
}

if ($('cartItems')) {
  $('cartItems').addEventListener('click', event => {
    const plus = event.target.closest('[data-plus]');
    const minus = event.target.closest('[data-minus]');
    const remove = event.target.closest('[data-remove]');

    if (plus) {
      const item = cart.find(p => String(p.id) === plus.dataset.plus);
      if (item) item.qty++;
    }

    if (minus) {
      const item = cart.find(p => String(p.id) === minus.dataset.minus);

      if (item) {
        item.qty--;

        if (item.qty <= 0) {
          cart = cart.filter(p => p !== item);
        }
      }
    }

    if (remove) {
      cart = cart.filter(p => String(p.id) !== remove.dataset.remove);
    }

    renderCart();
  });
}

if ($('discount')) {
  $('discount').addEventListener('input', renderCart);
}

if ($('clearCart')) {
  $('clearCart').addEventListener('click', () => {
    if (!cart.length) return;

    if (!confirm('هل تريد تفريغ الفاتورة الحالية؟')) return;

    cart = [];
    renderCart();
  });
}

/* =========================================
   CHECKOUT MODAL
========================================= */

function openCheckout() {
  if (!cart.length) {
    notify('الفاتورة فارغة. اختار منتجات أولاً.');
    return;
  }

  if ($('checkoutTotal')) {
    $('checkoutTotal').textContent = money(cartTotal());
  }

  message('checkoutMsg', '');
  setHidden('checkoutModal', false);
}

function closeCheckout() {
  setHidden('checkoutModal', true);
}

if ($('checkoutBtn')) {
  $('checkoutBtn').addEventListener('click', event => {
    event.preventDefault();
    openCheckout();
  });
}

if ($('closeCheckout')) {
  $('closeCheckout').addEventListener('click', closeCheckout);
}

if ($('checkoutModal')) {
  $('checkoutModal').addEventListener('click', event => {
    if (event.target === $('checkoutModal')) {
      closeCheckout();
    }
  });
}

if ($('orderType')) {
  $('orderType').addEventListener('change', () => {
    const type = $('orderType').value;

    setHidden('tableWrap', type !== 'داخل الكافيه');
    setHidden('addressWrap', type !== 'دليفري');
  });
}

/* =========================================
   PRINTING
========================================= */

function printDocument(title, content) {
  const win = window.open('', '_blank', 'width=420,height=720');

  if (!win) {
    notify('اسمح بالنوافذ المنبثقة للطباعة');
    return;
  }

  win.document.open();

  win.document.write(`
    <!doctype html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>${esc(title)}</title>
      <style>
        @page { size: 80mm auto; margin: 4mm; }
        * { box-sizing: border-box; }
        body {
          margin: 0;
          padding: 4px;
          color: #171717;
          font-family: Tahoma, Arial, sans-serif;
          font-size: 13px;
          position: relative;
        }
        body::before {
          content: "SOVA";
          position: fixed;
          top: 40%;
          left: 0;
          right: 0;
          text-align: center;
          font-size: 65px;
          font-weight: 900;
          color: rgba(183,149,93,.10);
          transform: rotate(-25deg);
          z-index: -1;
        }
        h2 { text-align: center; margin: 5px 0 10px; }
        .center { text-align: center; }
        .line { border-top: 1px dashed #777; margin: 9px 0; }
        .row {
          display: flex;
          justify-content: space-between;
          gap: 8px;
          margin: 7px 0;
        }
        p { margin: 6px 0; }
        @media print {
          body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
      </style>
    </head>
    <body>
      ${content}
      <script>
        window.onload = () => {
          setTimeout(() => window.print(), 350);
        };
      <\/script>
    </body>
    </html>
  `);

  win.document.close();
}

function printReceipt(order) {
  const items = Array.isArray(order.items) ? order.items : [];

  const content = `
    <div class="center" style="font-size:30px;font-weight:900;color:#b7955d;letter-spacing:4px">SOVA</div>
    <h2>SOVA CAFE</h2>
    <p class="center">YOUR MOMENT. YOUR TASTE.</p>
    <p class="center">فاتورة بيع</p>
    <div class="line"></div>
    <p>رقم الطلب: ${esc(order.order_number || order.id || '')}</p>
    <p>التاريخ: ${new Date().toLocaleString('ar-EG')}</p>
    <p>العميل: ${esc(order.customer || 'عميل نقدي')}</p>
    <p>الهاتف: ${esc(order.phone || '')}</p>
    <p>نوع الطلب: ${esc(order.order_type || '')}</p>
    ${order.table_number ? `<p>الترابيزة: ${esc(order.table_number)}</p>` : ''}
    <div class="line"></div>
    ${items.map(item => {
      const qty = Number(item.quantity || item.qty || 1);
      return `
        <div class="row">
          <span>${esc(item.name)} × ${qty}</span>
          <b>${money(Number(item.price) * qty)}</b>
        </div>
      `;
    }).join('')}
    <div class="line"></div>
    <div class="row"><b>الإجمالي</b><b>${money(order.total)}</b></div>
    <p class="center">شكراً لزيارتكم ❤️</p>
  `;

  printDocument('SOVA Receipt', content);
}

function printKitchen(order) {
  const items = Array.isArray(order.items) ? order.items : [];

  const content = `
    <div class="center" style="font-size:28px;font-weight:900;color:#b7955d">SOVA</div>
    <h2>SOVA CAFE · المطبخ</h2>
    <div class="line"></div>
    <p>الأوردر: ${esc(order.order_number || order.id || '')}</p>
    <p>النوع: ${esc(order.order_type || '')}</p>
    ${order.table_number ? `<p>الترابيزة: ${esc(order.table_number)}</p>` : ''}
    <p>العميل: ${esc(order.customer || '')}</p>
    <div class="line"></div>
    ${items.map(item => `
      <div class="row">
        <b>${esc(item.name)}</b>
        <b>× ${Number(item.quantity || item.qty || 1)}</b>
      </div>
    `).join('')}
    ${order.notes ? `<div class="line"></div><p>ملاحظات: ${esc(order.notes)}</p>` : ''}
  `;

  printDocument('SOVA Kitchen', content);
}

/* =========================================
   SAVE SALE
========================================= */

async function completeSale(event) {
  event.preventDefault();

  if (!cart.length) {
    notify('الفاتورة فارغة');
    return;
  }

  const customer = $('customer')?.value.trim() || 'عميل نقدي';
  const phone = $('phone')?.value.trim() || '';
  const orderType = $('orderType')?.value || 'داخل الكافيه';
  const tableNumber = $('tableNumber')?.value.trim() || '';
  const address = $('address')?.value.trim() || '';
  const method = $('payment')?.value || 'نقدي';
  const notes = $('notes')?.value.trim() || '';

  if (orderType === 'داخل الكافيه' && !tableNumber) {
    notify('اكتب رقم الترابيزة');
    $('tableNumber')?.focus();
    return;
  }

  if (orderType === 'دليفري' && !address) {
    notify('اكتب عنوان التوصيل');
    $('address')?.focus();
    return;
  }

  const items = cart.map(p => ({
    id: p.id,
    name: p.name,
    price: Number(p.price),
    quantity: Number(p.qty)
  }));

  const order = {
    order_number: `SOVA-${Date.now()}`,
    customer,
    phone,
    address,
    order_type: orderType,
    method,
    table_number: tableNumber,
    notes,
    items,
    total: cartTotal(),
    status: 'جديد'
  };

  const button = $('completeSale');
  buttonLoading(button, true, 'جاري حفظ الفاتورة...');
  message('checkoutMsg', 'جاري حفظ الطلب...');

  try {
    if (navigator.onLine) {
      const { data, error } = await supabase
        .from('orders')
        .insert([order])
        .select()
        .single();

      if (error) throw error;

      cart = [];
      renderCart();

      if ($('checkoutForm')) $('checkoutForm').reset();

      setHidden('tableWrap', false);
      setHidden('addressWrap', true);
      closeCheckout();

      notify('تم حفظ الفاتورة بنجاح');

      printReceipt(data || order);
      printKitchen(data || order);

      await loadOrders();

    } else {
      pending.push(order);
      savePending();

      cart = [];
      renderCart();

      if ($('checkoutForm')) $('checkoutForm').reset();

      closeCheckout();
      notify('تم حفظ الفاتورة على الجهاز لحين عودة الإنترنت');
    }

  } catch (error) {
    console.error('SALE ERROR:', error);
    message('checkoutMsg', 'تعذر حفظ الفاتورة: ' + error.message);
    notify('تعذر حفظ الفاتورة: ' + error.message);

  } finally {
    buttonLoading(button, false, 'حفظ وطباعة الفاتورة');
  }
}

if ($('checkoutForm')) {
  $('checkoutForm').addEventListener('submit', completeSale);
}

/* =========================================
   ORDERS
========================================= */

async function loadOrders() {
  if (!navigator.onLine) return;

  try {
    const { data, error } = await supabase
      .from('orders')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500);

    if (error) throw error;

    orders = data || [];

    renderOrders();
    renderKitchen();

    if (canManage()) renderReports();

  } catch (error) {
    console.error('ORDERS ERROR:', error);

    if ($('ordersList')) {
      $('ordersList').innerHTML =
        `<div class="empty">تعذر تحميل الطلبات: ${esc(error.message)}</div>`;
    }
  }
}

function renderOrders() {
  const el = $('ordersList');
  if (!el) return;

  el.innerHTML = orders.map(order => `
    <div class="order-card">
      <div class="order-head">
        <b>${esc(order.order_number || order.id)}</b>
        <span>${esc(order.status || 'جديد')}</span>
      </div>

      <p>${esc(order.customer || 'عميل')}</p>
      <p>${esc(order.order_type || '')}
        ${order.table_number ? ' · ترابيزة ' + esc(order.table_number) : ''}
      </p>

      <b>${money(order.total)}</b>

      <div class="order-actions">
        <button type="button" data-print-order="${esc(order.id)}">طباعة</button>
        <button type="button" data-order-status="${esc(order.id)}" data-next-status="قيد التجهيز">قيد التجهيز</button>
        <button type="button" data-order-status="${esc(order.id)}" data-next-status="جاهز للاستلام">جاهز</button>
        <button type="button" data-order-status="${esc(order.id)}" data-next-status="تم التسليم">تم التسليم</button>
      </div>
    </div>
  `).join('') || '<div class="empty">لا توجد طلبات حتى الآن</div>';
}

if ($('ordersList')) {
  $('ordersList').addEventListener('click', async event => {
    const printButton = event.target.closest('[data-print-order]');

    if (printButton) {
      const order = orders.find(
        o => String(o.id) === printButton.dataset.printOrder
      );

      if (order) printReceipt(order);
      return;
    }

    const statusButton = event.target.closest('[data-order-status]');
    if (!statusButton) return;

    await updateOrderStatus(
      statusButton.dataset.orderStatus,
      statusButton.dataset.nextStatus
    );
  });
}

/* =========================================
   KITCHEN
========================================= */

function renderKitchen() {
  const el = $('kitchenList');
  if (!el) return;

  const active = orders.filter(order =>
    !['تم التسليم', 'مكتمل', 'تم', 'ملغي'].includes(order.status)
  );

  el.innerHTML = active.map(order => `
    <div class="kitchen-card">
      <h3>${esc(order.order_number || order.id)}</h3>

      <p>${esc(order.order_type || '')}
        ${order.table_number ? ' · ترابيزة ' + esc(order.table_number) : ''}
      </p>

      ${(order.items || []).map(item => `
        <div class="row">
          <span>${esc(item.name)}</span>
          <b>× ${Number(item.quantity || item.qty || 1)}</b>
        </div>
      `).join('')}

      <p>الحالة: ${esc(order.status || 'جديد')}</p>

      <button type="button"
        data-kitchen-status="${esc(order.id)}"
        data-next-status="جاهز للاستلام">
        تم التجهيز
      </button>

      <button type="button" data-kitchen-print="${esc(order.id)}">
        طباعة تذكرة المطبخ
      </button>
    </div>
  `).join('') || '<div class="empty">لا توجد طلبات للمطبخ</div>';
}

if ($('kitchenList')) {
  $('kitchenList').addEventListener('click', async event => {
    const printButton = event.target.closest('[data-kitchen-print]');

    if (printButton) {
      const order = orders.find(
        o => String(o.id) === printButton.dataset.kitchenPrint
      );

      if (order) printKitchen(order);
      return;
    }

    const statusButton = event.target.closest('[data-kitchen-status]');
    if (!statusButton) return;

    await updateOrderStatus(
      statusButton.dataset.kitchenStatus,
      statusButton.dataset.nextStatus
    );
  });
}

async function updateOrderStatus(id, status) {
  try {
    const { error } = await supabase
      .from('orders')
      .update({ status })
      .eq('id', id);

    if (error) throw error;

    notify('تم تحديث حالة الطلب');
    await loadOrders();

  } catch (error) {
    notify('تعذر تحديث الحالة: ' + error.message);
  }
}

if ($('refreshOrders')) {
  $('refreshOrders').addEventListener('click', loadOrders);
}

if ($('refreshKitchen')) {
  $('refreshKitchen').addEventListener('click', loadOrders);
}

/* =========================================
   OFFLINE QUEUE
========================================= */

async function syncQueue() {
  if (!navigator.onLine || !pending.length || busy) return;

  busy = true;
  const remaining = [];

  try {
    for (const order of pending) {
      const { error } = await supabase
        .from('orders')
        .insert([order]);

      if (error) {
        console.error('QUEUE ITEM ERROR:', error);
        remaining.push(order);
      }
    }

    pending = remaining;
    savePending();

    if (!pending.length) {
      notify('تمت مزامنة الفواتير المحفوظة');
    }

    await loadOrders();

  } catch (error) {
    console.error('QUEUE SYNC ERROR:', error);

  } finally {
    busy = false;
  }
}

/* =========================================
   ADMIN — PRODUCTS
========================================= */

function renderCategoryOptions() {
  const el = $('categoryOptions');
  if (!el) return;

  const categories = [
    ...new Set(allProducts.map(p => p.category).filter(Boolean))
  ];

  el.innerHTML = categories.map(name =>
    `<option value="${esc(name)}"></option>`
  ).join('');
}

async function renderAdminProducts() {
  if (!canManage()) return;

  const el = $('adminProducts');
  if (!el) return;

  try {
    const { data, error } = await supabase
      .from('products')
      .select('id,name,category,price,image,active')
      .order('name');

    if (error) throw error;

    allProducts = data || [];
    renderCategoryOptions();

    el.innerHTML = allProducts.map(p => `
      <div class="admin-product">
        <div>
          <b>${esc(p.name)}</b>
          <small>
            ${esc(p.category)} · ${money(p.price)}
            · ${p.active === false ? 'مخفي' : 'ظاهر'}
          </small>
        </div>

        <div class="admin-actions">
          <button type="button" data-edit-product="${esc(p.id)}">تعديل</button>

          <button type="button"
            data-toggle-product="${esc(p.id)}"
            data-active="${p.active === false ? 'true' : 'false'}">
            ${p.active === false ? 'إظهار' : 'إخفاء'}
          </button>
        </div>
      </div>
    `).join('') || '<div class="empty">لا توجد منتجات</div>';

  } catch (error) {
    console.error('ADMIN PRODUCTS ERROR:', error);
    el.innerHTML =
      `<div class="empty">تعذر تحميل المنتجات: ${esc(error.message)}</div>`;
  }
}

if ($('adminProducts')) {
  $('adminProducts').addEventListener('click', async event => {
    const edit = event.target.closest('[data-edit-product]');

    if (edit) {
      const product = allProducts.find(
        p => String(p.id) === edit.dataset.editProduct
      );

      if (!product) return;

      $('productId').value = product.id;
      $('productName').value = product.name || '';
      $('productCategory').value = product.category || '';
      $('productPrice').value = product.price ?? '';
      $('productImage').value = product.image || '';

      if ($('productFormTitle')) {
        $('productFormTitle').textContent = 'تعديل المنتج';
      }

      if ($('saveProduct')) {
        $('saveProduct').textContent = 'حفظ التعديلات';
      }

      $('productForm')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }

    const toggle = event.target.closest('[data-toggle-product]');

    if (toggle) {
      await toggleProduct(
        toggle.dataset.toggleProduct,
        toggle.dataset.active === 'true'
      );
    }
  });
}

async function toggleProduct(id, active) {
  if (!canManage()) {
    notify('ليس لديك صلاحية إدارة المنتجات');
    return;
  }

  try {
    const { error } = await supabase
      .from('products')
      .update({ active })
      .eq('id', id);

    if (error) throw error;

    notify(active ? 'تم إظهار المنتج' : 'تم إخفاء المنتج');
    await loadProducts();

  } catch (error) {
    notify('تعذر تحديث المنتج: ' + error.message);
  }
}

/* =========================================
   PRODUCT IMAGE UPLOAD
========================================= */

async function uploadProductImage(file) {
  if (!file) return '';

  if (!canManage()) {
    throw new Error('ليس لديك صلاحية رفع الصور');
  }

  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('استخدم صورة JPG أو PNG أو WEBP');
  }

  const extension = file.name.split('.').pop()?.toLowerCase() || 'jpg';
  const fileName =
    `${Date.now()}-${Math.random().toString(36).slice(2)}.${extension}`;

  const { data, error } = await supabase.storage
    .from('product-images')
    .upload(fileName, file, {
      cacheControl: '3600',
      upsert: true,
      contentType: file.type
    });

  if (error) throw error;

  const { data: publicData } = supabase.storage
    .from('product-images')
    .getPublicUrl(data.path);

  return publicData.publicUrl;
}

if ($('productImageFile')) {
  $('productImageFile').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;

    message('productMsg', 'جاري رفع الصورة...');

    try {
      const url = await uploadProductImage(file);

      if ($('productImage')) $('productImage').value = url;

      const preview = $('productImagePreview');

      if (preview) {
        preview.hidden = false;
        preview.innerHTML =
          `<img src="${esc(url)}" alt="معاينة المنتج" style="max-width:100%;max-height:180px">`;
      }

      message('productMsg', 'تم رفع الصورة بنجاح');

    } catch (error) {
      message('productMsg', 'تعذر رفع الصورة: ' + error.message);
    }
  });
}

/* =========================================
   SAVE PRODUCT
========================================= */

function resetProductForm() {
  $('productForm')?.reset();

  if ($('productId')) $('productId').value = '';
  if ($('productFormTitle')) {
    $('productFormTitle').textContent = 'إضافة منتج';
  }

  if ($('saveProduct')) {
    $('saveProduct').textContent = 'حفظ المنتج';
  }

  if ($('productImagePreview')) {
    $('productImagePreview').hidden = true;
    $('productImagePreview').innerHTML = '';
  }

  message('productMsg', '');
}

async function saveProduct(event) {
  event.preventDefault();

  if (!canManage()) {
    notify('ليس لديك صلاحية إضافة أو تعديل المنتجات');
    return;
  }

  const id = $('productId')?.value || '';
  const name = $('productName')?.value.trim() || '';
  const category = $('productCategory')?.value.trim() || '';
  const price = Number($('productPrice')?.value || 0);
  const image = $('productImage')?.value.trim() || '';

  if (!name || !category || !Number.isFinite(price) || price <= 0) {
    message('productMsg', 'راجع اسم المنتج والقسم والسعر');
    return;
  }

  const button = $('saveProduct');
  buttonLoading(button, true, 'جاري الحفظ...');
  message('productMsg', 'جاري حفظ المنتج...');

  try {
    const product = {
      name,
      category,
      price,
      image,
      active: true
    };

    let result;

    if (id) {
      result = await supabase
        .from('products')
        .update(product)
        .eq('id', id)
        .select();
    } else {
      result = await supabase
        .from('products')
        .insert([product])
        .select();
    }

    if (result.error) throw result.error;

    notify(id ? 'تم تعديل المنتج بنجاح' : 'تمت إضافة المنتج بنجاح');

    resetProductForm();

    await loadProducts();
    await renderAdminProducts();

  } catch (error) {
    console.error('SAVE PRODUCT ERROR:', error);
    message('productMsg', 'تعذر الحفظ: ' + error.message);
    notify('تعذر حفظ المنتج: ' + error.message);

  } finally {
    buttonLoading(button, false, 'حفظ المنتج');
  }
}

if ($('productForm')) {
  $('productForm').addEventListener('submit', saveProduct);
}

if ($('resetProduct')) {
  $('resetProduct').addEventListener('click', resetProductForm);
}

if ($('reloadAdminProducts')) {
  $('reloadAdminProducts').addEventListener('click', renderAdminProducts);
}

/* =========================================
   REPORTS
========================================= */

function renderReports() {
  if (!canManage()) return;

  const completed = orders.filter(order =>
    ['تم التسليم', 'مكتمل', 'تم'].includes(order.status)
  );

  const sales = completed.reduce(
    (sum, order) => sum + Number(order.total || 0),
    0
  );

  const count = completed.length;
  const average = count ? sales / count : 0;
  const newCount = orders.filter(order =>
    ['جديد', 'قيد التجهيز'].includes(order.status)
  ).length;

  if ($('salesTotal')) $('salesTotal').textContent = money(sales);
  if ($('ordersTotal')) $('ordersTotal').textContent = count;
  if ($('averageTotal')) $('averageTotal').textContent = money(average);
  if ($('newOrders')) $('newOrders').textContent = newCount;

  const list = $('salesList');

  if (list) {
    list.innerHTML = completed.slice(0, 30).map(order => `
      <div class="order-card">
        <b>${esc(order.order_number || order.id)}</b>
        <p>${esc(order.customer || 'عميل')}</p>
        <span>${esc(order.status || '')}</span>
        <b>${money(order.total)}</b>
      </div>
    `).join('') || '<div class="empty">لا توجد مبيعات مكتملة</div>';
  }
}

if ($('refreshReports')) {
  $('refreshReports').addEventListener('click', async () => {
    await loadOrders();
    renderReports();
  });
}

/* =========================================
   DELETE ORDERS
========================================= */

async function deleteOrdersRange(from, to, deleteAll = false) {
  if (!canManage()) {
    notify('حذف السجلات متاح للمدير فقط');
    return;
  }

  const question = deleteAll
    ? 'هل أنت متأكد من حذف جميع الطلبات؟ لا يمكن التراجع.'
    : 'هل أنت متأكد من حذف الطلبات في الفترة المحددة؟';

  if (!confirm(question)) return;

  try {
    let query = supabase.from('orders').delete();

    if (deleteAll) {
      query = query.not('id', 'is', null);
    } else {
      if (!from || !to) {
        notify('حدد تاريخ البداية والنهاية');
        return;
      }

      if (from > to) {
        notify('تاريخ البداية يجب أن يكون قبل تاريخ النهاية');
        return;
      }

      const endDate = new Date(`${to}T23:59:59.999`).toISOString();
      const startDate = new Date(`${from}T00:00:00.000`).toISOString();

      query = query
        .gte('created_at', startDate)
        .lte('created_at', endDate);
    }

    const { error } = await query;

    if (error) throw error;

    message('deleteMsg', 'تم حذف السجلات المطلوبة');
    notify('تم الحذف بنجاح');

    await loadOrders();

  } catch (error) {
    console.error('DELETE ORDERS ERROR:', error);
    message('deleteMsg', 'تعذر الحذف: ' + error.message);
    notify('تعذر الحذف: ' + error.message);
  }
}

if ($('deleteAllBtn')) {
  $('deleteAllBtn').addEventListener('click', () => {
    deleteOrdersRange(null, null, true);
  });
}

if ($('deleteRangeBtn')) {
  $('deleteRangeBtn').addEventListener('click', () => {
    deleteOrdersRange(
      $('deleteFrom')?.value,
      $('deleteTo')?.value,
      false
    );
  });
}

/* =========================================
   NETWORK
========================================= */

window.addEventListener('online', () => {
  setOnline();
  notify('عاد الاتصال بالإنترنت');

  loadProducts();
  loadOrders();
  syncQueue();
});

window.addEventListener('offline', () => {
  setOnline();
  notify('انقطع الاتصال بالإنترنت');
});

/* =========================================
   INITIAL STARTUP
========================================= */

async function startApp() {
  setOnline();
  showLogin();
  renderCart();
  await restoreSession();
}

startApp().catch(error => {
  console.error('SOVA STARTUP ERROR:', error);
  showLogin();
  message('loginMsg', 'حدث خطأ أثناء تشغيل النظام: ' + error.message);
});
