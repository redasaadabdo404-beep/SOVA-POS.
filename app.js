import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

/* =========================
   SOVA POS - MAIN APP
========================= */

const $ = id => document.getElementById(id);

const money = n =>
  `${Number(n || 0).toLocaleString('ar-EG')} ج.م`;

const esc = s =>
  String(s ?? '').replace(/[&<>"']/g, c => ({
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

const QUEUE = 'sova_pos_queue_v3';

let user = null;
let role = 'cashier';
let products = [];
let allProducts = [];
let cart = [];
let orders = [];
let category = 'الكل';
let pending = [];

try {
  pending = JSON.parse(localStorage.getItem(QUEUE) || '[]');
  if (!Array.isArray(pending)) pending = [];
} catch {
  pending = [];
}

let busy = false;
let appStarted = false;

/* =========================
   GENERAL HELPERS
========================= */

function msg(id, text) {
  const el = $(id);
  if (el) el.textContent = text || '';
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label || 'انتهت مهلة الاتصال بالخادم')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function toast(text) {
  const el = $('toast');
  if (!el) return;

  el.textContent = text;
  el.classList.add('show');

  setTimeout(() => {
    el.classList.remove('show');
  }, 2800);
}

function saveQueue() {
  try {
    localStorage.setItem(QUEUE, JSON.stringify(pending));
  } catch (err) {
    console.error('LOCAL QUEUE SAVE ERROR:', err);
    toast('تعذر حفظ الطلب محليًا على هذا الجهاز');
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

function safeSetHidden(id, hidden) {
  if ($(id)) $(id).hidden = hidden;
}

/* =========================
   LOGIN AND SESSION
========================= */

async function resolveRole(u) {
  const r =
    u?.app_metadata?.role ||
    u?.user_metadata?.role ||
    'cashier';

  return ['admin', 'manager', 'kitchen', 'cashier'].includes(r)
    ? r
    : 'cashier';
}

async function activateSession(u) {
  if (!u) {
    user = null;
    appStarted = false;
    showLogin();
    return;
  }

  user = u;
  role = await resolveRole(u);

  showApp();
}

function showApp() {
  safeSetHidden('loginScreen', true);
  safeSetHidden('app', false);
  safeSetHidden('logoutBtn', false);

  if ($('userLabel')) {
    $('userLabel').textContent = user?.email || '';
  }

  document.querySelectorAll('.manager-only').forEach(el => {
    el.hidden = !canManage();
  });

  appStarted = true;

  setOnline();

  loadProducts().catch(err => {
    console.error('Products loading error:', err);
  });

  loadOrders().catch(err => {
    console.error('Orders loading error:', err);
  });

  syncQueue().catch(err => {
    console.error('Queue sync error:', err);
  });
}

function showLogin() {
  safeSetHidden('loginScreen', false);
  safeSetHidden('app', true);
  safeSetHidden('logoutBtn', true);
}

const loginForm = $('loginForm');

if (loginForm) {
  loginForm.addEventListener('submit', async e => {
    e.preventDefault();

    const button =
      loginForm.querySelector('button[type="submit"]') ||
      loginForm.querySelector('button');

    const email = $('email')?.value.trim() || '';
    const password = $('password')?.value || '';

    if (!email || !password) {
      msg('loginMsg', 'اكتب البريد الإلكتروني وكلمة المرور');
      return;
    }

    if (button) {
      button.disabled = true;
      button.dataset.oldText = button.textContent;
      button.textContent = 'جاري تسجيل الدخول...';
    }

    msg('loginMsg', 'جاري تسجيل الدخول...');

    try {
      const { data, error } = await withTimeout(
        supabase.auth.signInWithPassword({ email, password }),
        20000,
        'تسجيل الدخول لم يستجب خلال 20 ثانية. افحص الإنترنت وإعدادات Supabase في config.js'
      );

      if (error) throw error;

      if (!data?.user) {
        throw new Error('لم يتم العثور على بيانات الحساب');
      }

      await activateSession(data.user);

      msg('loginMsg', '');

      if ($('password')) $('password').value = '';

      toast('تم تسجيل الدخول بنجاح');

    } catch (err) {
      console.error('SOVA LOGIN ERROR:', err);

      msg(
        'loginMsg',
        'فشل تسجيل الدخول: ' +
        (err?.message || 'حدث خطأ غير معروف')
      );

    } finally {
      if (button) {
        button.disabled = false;
        button.textContent =
          button.dataset.oldText || 'دخول النظام';
      }
    }
  });
}

if ($('logoutBtn')) {
  $('logoutBtn').addEventListener('click', async () => {
    const button = $('logoutBtn');
    if (button) button.disabled = true;

    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;

      user = null;
      role = 'cashier';
      appStarted = false;

      showLogin();
      toast('تم تسجيل الخروج');

    } catch (err) {
      toast('تعذر تسجيل الخروج: ' + err.message);

    } finally {
      if (button) button.disabled = false;
    }
  });
}

async function restoreSession() {
  try {
    msg('loginMsg', 'جاري التحقق من الجلسة...');

    const { data, error } = await withTimeout(
      supabase.auth.getSession(),
      12000,
      'الاتصال بـ Supabase استغرق وقتًا طويلًا. راجع الإنترنت وإعدادات config.js'
    );

    if (error) throw error;

    if (data?.session?.user) {
      await activateSession(data.session.user);
      msg('loginMsg', '');
    } else {
      showLogin();
      msg('loginMsg', '');
    }

  } catch (err) {
    console.error('SESSION RESTORE ERROR:', err);
    showLogin();
    msg('loginMsg', 'تعذر استعادة الجلسة: ' + (err?.message || 'خطأ غير معروف'));
  }
}

supabase.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') {
    user = null;
    role = 'cashier';
    appStarted = false;
    cart = [];
    renderCart();
    showLogin();
  }
});

/* =========================
   PRODUCTS AND MENU
========================= */

async function loadProducts() {
  const grid = $('productGrid');

  if (!navigator.onLine) {
    if (grid && !products.length) {
      grid.innerHTML =
        '<div class="empty">لا يوجد اتصال بالإنترنت لتحميل المنيو.</div>';
    }
    return;
  }

  const { data, error } = await supabase
    .from('products')
    .select('id,name,category,price,image,active')
    .order('name');

  if (error) {
    console.error('PRODUCTS ERROR:', error);

    if (grid) {
      grid.innerHTML =
        `<div class="empty">تعذر تحميل المنيو: ${esc(error.message)}</div>`;
    }

    return;
  }

  allProducts = data || [];
  products = allProducts.filter(p => p.active !== false);

  renderCategories();
  renderProducts();

  if (canManage()) {
    await renderAdminProducts();
  }
}

function renderCategories() {
  const el = $('categories');
  if (!el) return;

  const cats = [
    'الكل',
    ...new Set(products.map(p => p.category).filter(Boolean))
  ];

  el.innerHTML = cats.map(c => `
    <button
      class="category ${c === category ? 'active' : ''}"
      data-cat="${esc(c)}">
      ${esc(c)}
    </button>
  `).join('');
}

if ($('categories')) {
  $('categories').addEventListener('click', e => {
    const button = e.target.closest('[data-cat]');
    if (!button) return;

    category = button.dataset.cat;
    renderCategories();
    renderProducts();
  });
}

function renderProducts() {
  const el = $('productGrid');
  if (!el) return;

  const list = products.filter(p =>
    category === 'الكل' || p.category === category
  );

  el.innerHTML = list.map(p => `
    <button class="product" data-add="${esc(p.id)}">
      <span
        class="photo"
        style="background-image:url('${esc(p.image || '')}')">
      </span>

      <span class="pname">${esc(p.name)}</span>

      <span class="pmeta">
        <b>${money(p.price)}</b>
        <i class="plus">＋</i>
      </span>
    </button>
  `).join('') || `
    <div class="empty">لا توجد منتجات في القسم ده.</div>
  `;
}

if ($('productGrid')) {
  $('productGrid').addEventListener('click', e => {
    const button = e.target.closest('[data-add]');
    if (!button) return;

    const product = products.find(
      p => String(p.id) === button.dataset.add
    );

    if (!product) return;

    const found = cart.find(
      p => String(p.id) === String(product.id)
    );

    if (found) {
      found.qty++;
    } else {
      cart.push({ ...product, qty: 1 });
    }

    renderCart();
  });
}

/* =========================
   CART
========================= */

function renderCart() {
  const el = $('cartItems');
  if (!el) return;

  if (!cart.length) {
    el.innerHTML = '<div class="empty">السلة فارغة</div>';
  } else {
    el.innerHTML = cart.map(p => `
      <div class="cart-item">
        <div class="cart-info">
          <b>${esc(p.name)}</b>
          <small>${money(p.price)}</small>
        </div>

        <div class="qty-control">
          <button data-qty-plus="${esc(p.id)}">+</button>
          <b>${p.qty}</b>
          <button data-qty-minus="${esc(p.id)}">−</button>
          <button data-remove="${esc(p.id)}">×</button>
        </div>

        <b>${money(Number(p.price) * p.qty)}</b>
      </div>
    `).join('');
  }

  const total = cart.reduce(
    (sum, p) => sum + Number(p.price) * p.qty,
    0
  );

  const discount = Math.max(
    0,
    Number($('discount')?.value || 0)
  );

  const finalTotal = Math.max(0, total - discount);

  if ($('cartSubtotal')) $('cartSubtotal').textContent = money(total);
  if ($('cartTotal')) $('cartTotal').textContent = money(finalTotal);
  if ($('cartCount')) {
    $('cartCount').textContent = cart.reduce((s, p) => s + p.qty, 0);
  }
}

if ($('cartItems')) {
  $('cartItems').addEventListener('click', e => {
    const plus = e.target.closest('[data-qty-plus]');
    const minus = e.target.closest('[data-qty-minus]');
    const remove = e.target.closest('[data-remove]');

    if (plus) {
      const p = cart.find(x => String(x.id) === plus.dataset.qtyPlus);
      if (p) p.qty++;
    }

    if (minus) {
      const p = cart.find(x => String(x.id) === minus.dataset.qtyMinus);
      if (p) {
        p.qty--;
        if (p.qty <= 0) cart = cart.filter(x => x !== p);
      }
    }

    if (remove) {
      cart = cart.filter(x => String(x.id) !== remove.dataset.remove);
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
    if (!confirm('تمسح كل المنتجات من السلة؟')) return;

    cart = [];
    renderCart();
  });
}

/* =========================
   CHECKOUT
========================= */

function getOrderItems() {
  return cart.map(p => ({
    id: p.id,
    name: p.name,
    price: Number(p.price),
    quantity: p.qty
  }));
}

async function checkout() {
  if (!cart.length) {
    toast('السلة فارغة');
    return;
  }

  const customer = $('customerName')?.value.trim() || 'عميل نقدي';
  const phone = $('customerPhone')?.value.trim() || '';
  const address = $('customerAddress')?.value.trim() || '';
  const orderType = $('orderType')?.value || 'داخل الكافيه';
  const method = $('paymentMethod')?.value || 'نقدي';
  const tableNumber = $('tableNumber')?.value || '';
  const notes = $('orderNotes')?.value.trim() || '';

  const subtotal = cart.reduce(
    (sum, p) => sum + Number(p.price) * p.qty,
    0
  );

  const discount = Math.max(0, Number($('discount')?.value || 0));
  const total = Math.max(0, subtotal - discount);

  const order = {
    order_number: `SOVA-${Date.now()}`,
    customer,
    phone,
    address,
    order_type: orderType,
    method,
    table_number: tableNumber,
    notes,
    items: getOrderItems(),
    total,
    status: 'جديد'
  };

  const button = $('checkoutBtn');
  if (button) {
    button.disabled = true;
    button.textContent = 'جاري حفظ الطلب...';
  }

  try {
    if (navigator.onLine) {
      const { data, error } = await supabase
        .from('orders')
        .insert([order])
        .select()
        .single();

      if (error) throw error;

      toast('تم حفظ الطلب بنجاح');

      if (data) {
        printReceipt(data);
        printKitchen(data);
      }

      cart = [];
      renderCart();

      if ($('checkoutForm')) $('checkoutForm').reset();

      await loadOrders();

    } else {
      pending.push(order);
      saveQueue();

      cart = [];
      renderCart();

      toast('تم حفظ الطلب على الجهاز وسيتم إرساله عند عودة الإنترنت');
    }

  } catch (err) {
    console.error('CHECKOUT ERROR:', err);

    toast('تعذر حفظ الطلب: ' + (err?.message || 'خطأ غير معروف'));

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = 'تأكيد الطلب';
    }
  }
}

if ($('checkoutBtn')) {
  $('checkoutBtn').addEventListener('click', e => {
    e.preventDefault();
    checkout();
  });
}

/* =========================
   PRINTING
========================= */

function printDoc(title, body) {
  const win = window.open('', '_blank', 'width=420,height=700');

  if (!win) {
    toast('اسمح بالنوافذ المنبثقة عشان تقدر تطبع');
    return;
  }

  win.document.write(`
    <!doctype html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>${esc(title)}</title>

      <style>
        @page {
          size: 80mm auto;
          margin: 4mm;
        }

        * {
          box-sizing: border-box;
        }

        body {
          margin: 0;
          padding: 4px;
          font-family: Tahoma, Arial, sans-serif;
          color: #171717;
          font-size: 13px;
          position: relative;
        }

        body::before {
          content: "SOVA";
          position: fixed;
          top: 42%;
          left: 0;
          right: 0;
          text-align: center;
          font-size: 65px;
          font-weight: 900;
          color: rgba(183,149,93,.10);
          transform: rotate(-25deg);
          z-index: -1;
        }

        h2 {
          text-align: center;
          margin: 5px 0 10px;
        }

        .center {
          text-align: center;
        }

        .line {
          border-top: 1px dashed #777;
          margin: 9px 0;
        }

        .row {
          display: flex;
          justify-content: space-between;
          gap: 8px;
          margin: 7px 0;
        }

        p {
          margin: 6px 0;
        }

        @media print {
          body {
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
        }
      </style>
    </head>

    <body>
      ${body}

      <script>
        window.onload = () => {
          setTimeout(() => {
            window.print();
          }, 300);
        };
      <\/script>
    </body>
    </html>
  `);

  win.document.close();
}

function printReceipt(order) {
  const items = order.items || [];

  const body = `
    <div class="center"
      style="font-size:30px;font-weight:900;color:#b7955d;letter-spacing:4px">
      SOVA
    </div>

    <h2>SOVA CAFE</h2>

    <p class="center">YOUR MOMENT. YOUR TASTE.</p>
    <p class="center">فاتورة بيع</p>

    <div class="line"></div>

    <p>رقم الطلب: ${esc(order.order_number)}</p>
    <p>التاريخ: ${new Date().toLocaleString('ar-EG')}</p>
    <p>العميل: ${esc(order.customer || 'عميل نقدي')}</p>
    <p>نوع الطلب: ${esc(order.order_type || '')}</p>

    <div class="line"></div>

    ${items.map(item => {
      const qty = item.quantity || item.qty || 1;

      return `
        <div class="row">
          <span>${esc(item.name)} × ${qty}</span>
          <b>${money(Number(item.price) * qty)}</b>
        </div>
      `;
    }).join('')}

    <div class="line"></div>

    <div class="row">
      <b>الإجمالي</b>
      <b>${money(order.total)}</b>
    </div>

    <p class="center">شكراً لزيارتكم ❤️</p>
  `;

  printDoc('SOVA Receipt', body);
}

function printKitchen(order) {
  const body = `
    <div class="center"
      style="font-size:26px;font-weight:900;color:#b7955d;letter-spacing:3px">
      S
    </div>

    <h2>SOVA CAFE · المطبخ</h2>

    <div class="line"></div>

    <p>أوردر: ${esc(order.order_number)}</p>

    <p>
      النوع: ${esc(order.order_type)}
      ${order.table_number
        ? '· ترابيزة ' + esc(order.table_number)
        : ''}
    </p>

    <p>العميل: ${esc(order.customer)}</p>

    <div class="line"></div>

    ${(order.items || []).map(item => `
      <div class="row">
        <b>${esc(item.name)}</b>
        <b>× ${item.quantity || item.qty || 1}</b>
      </div>
    `).join('')}

    ${order.notes
      ? `<div class="line"></div><p>ملاحظات: ${esc(order.notes)}</p>`
      : ''}
  `;

  printDoc('SOVA Kitchen', body);
}

/* =========================
   ORDERS
========================= */

async function loadOrders() {
  if (!navigator.onLine) return;

  const { data, error } = await supabase
    .from('orders')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(300);

  if (error) {
    console.error('ORDERS ERROR:', error);
    return;
  }

  orders = data || [];

  renderOrders();
  renderKitchen();
}

function renderOrders() {
  const el = $('ordersList');
  if (!el) return;

  el.innerHTML = orders.map(o => `
    <div class="order-card">
      <div class="order-head">
        <b>${esc(o.order_number || o.id)}</b>
        <span>${esc(o.status || 'جديد')}</span>
      </div>

      <p>${esc(o.customer || 'عميل')}</p>

      <p>
        ${esc(o.order_type || '')}
        ${o.table_number
          ? ' · ترابيزة ' + esc(o.table_number)
          : ''}
      </p>

      <b>${money(o.total)}</b>

      <div class="order-actions">
        <button data-print="${esc(o.id)}">طباعة</button>
        <button data-status="${esc(o.id)}" data-next="قيد التجهيز">
          قيد التجهيز
        </button>
        <button data-status="${esc(o.id)}" data-next="جاهز للاستلام">
          جاهز
        </button>
        <button data-status="${esc(o.id)}" data-next="تم التسليم">
          تم التسليم
        </button>
      </div>
    </div>
  `).join('') || '<div class="empty">لا توجد طلبات حتى الآن</div>';
}

if ($('ordersList')) {
  $('ordersList').addEventListener('click', async e => {
    const printButton = e.target.closest('[data-print]');

    if (printButton) {
      const order = orders.find(
        o => String(o.id) === printButton.dataset.print
      );

      if (order) printReceipt(order);
      return;
    }

    const statusButton = e.target.closest('[data-status]');
    if (!statusButton) return;

    await updateOrderStatus(
      statusButton.dataset.status,
      statusButton.dataset.next
    );
  });
}

function renderKitchen() {
  const el = $('kitchenList');
  if (!el) return;

  const active = orders.filter(o =>
    !['تم التسليم', 'ملغي'].includes(o.status)
  );

  el.innerHTML = active.map(o => `
    <div class="kitchen-card">
      <h3>${esc(o.order_number || o.id)}</h3>

      <p>
        ${esc(o.order_type || '')}
        ${o.table_number
          ? ' · ترابيزة ' + esc(o.table_number)
          : ''}
      </p>

      ${(o.items || []).map(item => `
        <div class="row">
          <span>${esc(item.name)}</span>
          <b>× ${item.quantity || item.qty || 1}</b>
        </div>
      `).join('')}

      <p>الحالة: ${esc(o.status || 'جديد')}</p>

      <button
        data-kitchen-status="${esc(o.id)}"
        data-next="جاهز للاستلام">
        تم التجهيز
      </button>

      <button
        data-kitchen-print="${esc(o.id)}">
        طباعة تذكرة المطبخ
      </button>
    </div>
  `).join('') || '<div class="empty">لا توجد طلبات للمطبخ</div>';
}

if ($('kitchenList')) {
  $('kitchenList').addEventListener('click', async e => {
    const printButton = e.target.closest('[data-kitchen-print]');

    if (printButton) {
      const order = orders.find(
        o => String(o.id) === printButton.dataset.kitchenPrint
      );

      if (order) printKitchen(order);
      return;
    }

    const statusButton = e.target.closest('[data-kitchen-status]');
    if (!statusButton) return;

    await updateOrderStatus(
      statusButton.dataset.kitchenStatus,
      statusButton.dataset.next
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

    toast('تم تحديث حالة الطلب');
    await loadOrders();

  } catch (err) {
    toast('تعذر تحديث الطلب: ' + err.message);
  }
}

/* =========================
   OFFLINE QUEUE
========================= */

async function syncQueue() {
  if (!navigator.onLine || !pending.length || busy) return;

  busy = true;

  try {
    const remaining = [];

    for (const order of pending) {
      const { error } = await supabase
        .from('orders')
        .insert([order]);

      if (error) {
        remaining.push(order);
      }
    }

    pending = remaining;
    saveQueue();

    if (!pending.length) {
      toast('تمت مزامنة الطلبات المحفوظة');
    }

    await loadOrders();

  } catch (err) {
    console.error('QUEUE SYNC ERROR:', err);

  } finally {
    busy = false;
  }
}

/* =========================
   ADMIN PRODUCT MANAGEMENT
========================= */

async function renderAdminProducts() {
  if (!canManage()) return;

  const el = $('adminProducts');
  if (!el) return;

  const { data, error } = await supabase
    .from('products')
    .select('id,name,category,price,image,active')
    .order('name');

  if (error) {
    el.innerHTML =
      `<div class="empty">تعذر تحميل المنتجات: ${esc(error.message)}</div>`;
    return;
  }

  allProducts = data || [];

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
        <button data-edit-product="${esc(p.id)}">تعديل</button>
        <button
          data-toggle-product="${esc(p.id)}"
          data-active="${p.active === false ? 'true' : 'false'}">
          ${p.active === false ? 'إظهار' : 'إخفاء'}
        </button>
      </div>
    </div>
  `).join('') || '<div class="empty">لا توجد منتجات</div>';
}

if ($('adminProducts')) {
  $('adminProducts').addEventListener('click', async e => {
    const editButton = e.target.closest('[data-edit-product]');

    if (editButton) {
      const p = allProducts.find(
        x => String(x.id) === editButton.dataset.editProduct
      );

      if (!p) return;

      if ($('productId')) $('productId').value = p.id;
      if ($('productName')) $('productName').value = p.name || '';
      if ($('productCategory')) $('productCategory').value = p.category || '';
      if ($('productPrice')) $('productPrice').value = p.price || '';
      if ($('productImage')) $('productImage').value = p.image || '';

      if ($('productForm')) {
        $('productForm').scrollIntoView({ behavior: 'smooth' });
      }

      return;
    }

    const toggleButton = e.target.closest('[data-toggle-product]');

    if (toggleButton) {
      const id = toggleButton.dataset.toggleProduct;
      const active = toggleButton.dataset.active === 'true';

      await toggleProduct(id, active);
    }
  });
}

async function toggleProduct(id, active) {
  if (!canManage()) {
    toast('ليس لديك صلاحية إدارة المنتجات');
    return;
  }

  try {
    const { error } = await supabase
      .from('products')
      .update({ active })
      .eq('id', id);

    if (error) throw error;

    toast(active ? 'تم إظهار المنتج' : 'تم إخفاء المنتج');

    await loadProducts();

  } catch (err) {
    toast('تعذر تحديث المنتج: ' + err.message);
  }
}

async function saveProduct(e) {
  e.preventDefault();

  if (!canManage()) {
    toast('ليس لديك صلاحية إضافة أو تعديل المنتجات');
    return;
  }

  const id = $('productId')?.value || '';
  const name = $('productName')?.value.trim() || '';
  const category = $('productCategory')?.value.trim() || '';
  const price = Number($('productPrice')?.value || 0);
  const image = $('productImage')?.value.trim() || '';

  if (!name || !category || !Number.isFinite(price) || price < 0) {
    toast('راجع اسم المنتج والقسم والسعر');
    return;
  }

  const button = $('saveProductBtn');

  if (button) {
    button.disabled = true;
    button.textContent = 'جاري الحفظ...';
  }

  try {
    const product = {
      name,
      category,
      price,
      image,
      active: true
    };

    let query;

    if (id) {
      query = supabase
        .from('products')
        .update(product)
        .eq('id', id);
    } else {
      query = supabase
        .from('products')
        .insert([product]);
    }

    const { error } = await query;

    if (error) throw error;

    toast(id ? 'تم تعديل المنتج' : 'تمت إضافة المنتج');

    if ($('productForm')) $('productForm').reset();
    if ($('productId')) $('productId').value = '';

    await loadProducts();

  } catch (err) {
    console.error('SAVE PRODUCT ERROR:', err);
    toast('تعذر حفظ المنتج: ' + err.message);

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = 'حفظ المنتج';
    }
  }
}

if ($('productForm')) {
  $('productForm').addEventListener('submit', saveProduct);
}

/* =========================
   PRODUCT IMAGE UPLOAD
========================= */

async function uploadProductImage(file) {
  if (!file) return '';

  if (!canManage()) {
    throw new Error('ليس لديك صلاحية رفع الصور');
  }

  const allowed = ['image/jpeg', 'image/png', 'image/webp'];

  if (!allowed.includes(file.type)) {
    throw new Error('صيغة الصورة غير مدعومة. استخدم JPG أو PNG أو WEBP');
  }

  const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
  const fileName = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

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
  $('productImageFile').addEventListener('change', async e => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      msg('productImageMsg', 'جاري رفع الصورة...');

      const url = await uploadProductImage(file);

      if ($('productImage')) $('productImage').value = url;

      msg('productImageMsg', 'تم رفع الصورة بنجاح');

    } catch (err) {
      msg('productImageMsg', 'تعذر رفع الصورة: ' + err.message);
    }
  });
}

/* =========================
   ADMIN PANEL
========================= */

function openAdmin() {
  if (!canManage()) {
    toast('هذه الصفحة للمدير فقط');
    return;
  }

  safeSetHidden('adminPanel', false);
  safeSetHidden('adminLogin', true);

  renderAdminProducts();
}

function closeAdmin() {
  safeSetHidden('adminPanel', true);
}

if ($('adminOpen')) {
  $('adminOpen').addEventListener('click', openAdmin);
}

if ($('adminClose')) {
  $('adminClose').addEventListener('click', closeAdmin);
}

if ($('adminLoginBtn')) {
  $('adminLoginBtn').addEventListener('click', async () => {
    const email = $('adminEmail')?.value.trim() || '';
    const password = $('adminPassword')?.value || '';

    if (!email || !password) {
      msg('adminLoginMsg', 'اكتب البريد وكلمة المرور');
      return;
    }

    const button = $('adminLoginBtn');
    button.disabled = true;
    button.textContent = 'جاري التحقق...';

    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password
      });

      if (error) throw error;

      const newRole = await resolveRole(data.user);

      if (!['admin', 'manager'].includes(newRole)) {
        await supabase.auth.signOut();
        throw new Error('الحساب ليس لديه صلاحية مدير');
      }

      await activateSession(data.user);
      openAdmin();

    } catch (err) {
      msg('adminLoginMsg', err.message);

    } finally {
      button.disabled = false;
      button.textContent = 'دخول المدير';
    }
  });
}

if ($('adminLogout')) {
  $('adminLogout').addEventListener('click', async () => {
    await supabase.auth.signOut();
  });
}

/* =========================
   NAVIGATION / TABS
========================= */

function showTab(name) {
  document.querySelectorAll('[data-page]').forEach(el => {
    el.hidden = el.dataset.page !== name;
  });

  document.querySelectorAll('[data-tab]').forEach(el => {
    el.classList.toggle('active', el.dataset.tab === name);
  });

  if (name === 'orders') loadOrders();
  if (name === 'kitchen') loadOrders();
  if (name === 'products' && canManage()) renderAdminProducts();
  if (name === 'reports') renderReports();
}

document.querySelectorAll('[data-tab]').forEach(button => {
  button.addEventListener('click', () => {
    showTab(button.dataset.tab);
  });
});

/* =========================
   REPORTS
========================= */

function renderReports() {
  const el = $('reportsContent');
  if (!el) return;

  const delivered = orders.filter(o =>
    ['تم التسليم', 'مكتمل', 'تم'].includes(o.status)
  );

  const totalSales = delivered.reduce(
    (sum, o) => sum + Number(o.total || 0),
    0
  );

  const count = delivered.length;
  const average = count ? totalSales / count : 0;

  el.innerHTML = `
    <div class="report-grid">
      <div class="report-card">
        <small>إجمالي المبيعات</small>
        <strong>${money(totalSales)}</strong>
      </div>

      <div class="report-card">
        <small>عدد الطلبات المكتملة</small>
        <strong>${count}</strong>
      </div>

      <div class="report-card">
        <small>متوسط الفاتورة</small>
        <strong>${money(average)}</strong>
      </div>
    </div>
  `;
}

/* =========================
   DELETE OLD ORDERS
========================= */

async function deleteOrdersBefore(date) {
  if (!canManage()) {
    toast('الحذف متاح للمدير فقط');
    return;
  }

  if (!confirm('متأكد إنك عايز تحذف السجلات المحددة؟ لا يمكن التراجع عن الحذف.')) {
    return;
  }

  try {
    let query = supabase.from('orders').delete();

    if (date) {
      query = query.lt('created_at', date);
    } else {
      query = query.not('id', 'is', null);
    }

    const { error } = await query;

    if (error) throw error;

    toast('تم حذف السجلات');
    await loadOrders();

  } catch (err) {
    toast('تعذر حذف السجلات: ' + err.message);
  }
}

if ($('deleteAllOrders')) {
  $('deleteAllOrders').addEventListener('click', () => {
    deleteOrdersBefore(null);
  });
}

if ($('deleteOldOrders')) {
  $('deleteOldOrders').addEventListener('click', () => {
    const days = Math.max(1, Number($('deleteDays')?.value || 30));
    const date = new Date();

    date.setDate(date.getDate() - days);

    deleteOrdersBefore(date.toISOString());
  });
}

/* =========================
   CONNECTION EVENTS
========================= */

window.addEventListener('online', () => {
  setOnline();
  syncQueue();
  loadProducts();
  loadOrders();
});

window.addEventListener('offline', () => {
  setOnline();
  toast('انقطع الاتصال بالإنترنت');
});

/* =========================
   CART DRAWER
========================= */

if ($('openCart')) {
  $('openCart').addEventListener('click', () => {
    safeSetHidden('cartDrawer', false);
  });
}

if ($('closeCart')) {
  $('closeCart').addEventListener('click', () => {
    safeSetHidden('cartDrawer', true);
  });
}

if ($('cartDrawer')) {
  $('cartDrawer').addEventListener('click', e => {
    if (e.target === $('cartDrawer')) {
      safeSetHidden('cartDrawer', true);
    }
  });
}

/* =========================
   CHECKOUT OVERLAY
========================= */

if ($('checkoutOpen')) {
  $('checkoutOpen').addEventListener('click', () => {
    if (!cart.length) {
      toast('السلة فارغة');
      return;
    }

    safeSetHidden('checkoutOverlay', false);
  });
}

if ($('checkoutClose')) {
  $('checkoutClose').addEventListener('click', () => {
    safeSetHidden('checkoutOverlay', true);
  });
}

if ($('checkoutCancel')) {
  $('checkoutCancel').addEventListener('click', () => {
    safeSetHidden('checkoutOverlay', true);
  });
}

/* =========================
   TABLE / ORDER TYPE
========================= */

if ($('orderType')) {
  $('orderType').addEventListener('change', () => {
    const isTable = $('orderType').value === 'داخل الكافيه';

    safeSetHidden('tableField', !isTable);
  });
}

/* =========================
   INITIAL STARTUP
========================= */

async function startApp() {
  setOnline();
  showLogin();
  await restoreSession();
}

startApp().catch(err => {
  console.error('SOVA STARTUP ERROR:', err);
  showLogin();
  msg('loginMsg', 'حدث خطأ أثناء تشغيل النظام: ' + (err?.message || 'خطأ غير معروف'));
});
