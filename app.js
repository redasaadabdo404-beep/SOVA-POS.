import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

/* =========================
   SOVA POS - MAIN APP
========================= */

const $ = id => document.getElementById(id);

function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  let text = String(value ?? '').trim();
  const arabic = '٠١٢٣٤٥٦٧٨٩';
  text = text.replace(/[٠-٩]/g, d => String(arabic.indexOf(d)))
             .replace(/٫/g, '.')
             .replace(/٬/g, ',')
             .replace(/[^0-9.,-]/g, '');
  text = text.replace(/,/g, '');
  const number = Number(text);
  return Number.isFinite(number) ? number : 0;
}

const money = n =>
  `${toNumber(n).toLocaleString('ar-EG', { maximumFractionDigits: 2 })} ج.م`;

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
let authReady = false;

/* =========================
   GENERAL HELPERS
========================= */

function msg(id, text) {
  const el = $(id);
  if (el) el.textContent = text || '';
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
  localStorage.setItem(QUEUE, JSON.stringify(pending));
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
      const { data, error } =
        await supabase.auth.signInWithPassword({
          email,
          password
        });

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

/* استعادة الجلسة عند فتح الموقع */
async function restoreSession() {
  try {
    const { data, error } = await supabase.auth.getSession();

    if (error) throw error;

    if (data?.session?.user) {
      await activateSession(data.session.user);
    } else {
      showLogin();
    }

  } catch (err) {
    console.error('SESSION RESTORE ERROR:', err);
    msg('loginMsg', 'تعذر استعادة الجلسة: ' + err.message);
    showLogin();

  } finally {
    authReady = true;
  }
}

supabase.auth.onAuthStateChange((event, session) => {
  if (!authReady) return;

  if (event === 'SIGNED_OUT') {
    user = null;
    role = 'cashier';
    appStarted = false;
    showLogin();
    return;
  }

  if (session?.user && !appStarted) {
    activateSession(session.user).catch(err => {
      console.error('AUTH STATE ERROR:', err);
      msg('loginMsg', 'تعذر فتح لوحة الكاشير: ' + err.message);
    });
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
      cart.push({ ...product, price: toNumber(product.price), qty: 1 });
    }

    renderCart();
  });
}

/* =========================
   CART AND TOTALS
========================= */

function totals() {
  const subtotal = cart.reduce(
    (sum, p) => sum + toNumber(p.price) * Math.max(0, toNumber(p.qty)),
    0
  );

  const discount = Math.min(
    subtotal,
    Math.max(0, toNumber($('discount')?.value))
  );

  return {
    sub: subtotal,
    d: discount,
    total: subtotal - discount
  };
}

function renderCart() {
  const el = $('cartItems');
  if (!el) return;

  const t = totals();

  el.innerHTML = cart.length
    ? cart.map(p => `
      <div class="cart-row">
        <div>
          <b>${esc(p.name)}</b>
          <small>${money(p.price)} × ${p.qty}</small>
        </div>

        <div class="qty">
          <button data-q="${esc(p.id)}" data-d="-1">−</button>
          <b>${p.qty}</b>
          <button data-q="${esc(p.id)}" data-d="1">+</button>
        </div>
      </div>
    `).join('')
    : '<div class="empty">اختار منتجات من المنيو</div>';

  if ($('subtotal')) $('subtotal').textContent = money(t.sub);
  if ($('discountView')) $('discountView').textContent = money(t.d);
  if ($('grandTotal')) $('grandTotal').textContent = money(t.total);
  if ($('checkoutTotal')) $('checkoutTotal').textContent = money(t.total);

  if ($('checkoutBtn')) {
    $('checkoutBtn').disabled = !cart.length;
  }
}

if ($('cartItems')) {
  $('cartItems').addEventListener('click', e => {
    const button = e.target.closest('[data-q]');
    if (!button) return;

    const product = cart.find(
      p => String(p.id) === button.dataset.q
    );

    if (!product) return;

    product.qty = Math.max(0, toNumber(product.qty) + toNumber(button.dataset.d));

    cart = cart.filter(p => p.qty > 0);
    renderCart();
  });
}

if ($('discount')) {
  $('discount').addEventListener('input', renderCart);
}

if ($('clearCart')) {
  $('clearCart').addEventListener('click', () => {
    cart = [];
    renderCart();
  });
}

if ($('refreshProducts')) {
  $('refreshProducts').addEventListener('click', loadProducts);
}

/* =========================
   CHECKOUT
========================= */

if ($('checkoutBtn')) {
  $('checkoutBtn').addEventListener('click', () => {
    if (!cart.length) return;

    safeSetHidden('checkoutModal', false);

    if ($('checkoutTotal')) {
      $('checkoutTotal').textContent = money(totals().total);
    }

    msg('checkoutMsg', '');
  });
}

if ($('closeCheckout')) {
  $('closeCheckout').addEventListener('click', () => {
    safeSetHidden('checkoutModal', true);
  });
}

function updateOrderType() {
  const type = $('orderType')?.value;

  safeSetHidden('tableWrap', type !== 'داخل الكافيه');
  safeSetHidden('addressWrap', type !== 'دليفري');
}

if ($('orderType')) {
  $('orderType').addEventListener('change', updateOrderType);
}

function makeOrder() {
  const t = totals();
  const type = $('orderType')?.value || 'تيك أواي';

  const table = $('tableNumber')?.value.trim() || '';
  const address = $('address')?.value.trim() || '';

  return {
    order_number: `SOVA-POS-${Date.now()}`,
    customer: $('customer')?.value.trim() || 'عميل نقدي',
    phone: $('phone')?.value.trim() || null,
    address: type === 'دليفري' ? address : null,
    order_type: type,
    method: $('payment')?.value || 'نقدي',
    table_number: type === 'داخل الكافيه' ? table : null,
    notes: $('notes')?.value.trim() || '',

    items: cart.map(p => ({
      id: p.id,
      name: p.name,
      price: toNumber(p.price),
      quantity: p.qty,
      qty: p.qty
    })),

    subtotal: t.sub,
    discount: t.d,
    total: t.total,
    status: 'جديد'
  };
}

if ($('checkoutForm')) {
  $('checkoutForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!cart.length) return;

    const order = makeOrder();

    if (!Number.isFinite(order.total) || order.total < 0) {
      msg('checkoutMsg', 'راجع أسعار المنتجات والخصم قبل الحفظ');
      return;
    }

    if (order.order_type === 'داخل الكافيه' && !order.table_number) {
      msg('checkoutMsg', 'اكتب رقم الترابيزة');
      return;
    }

    if (order.order_type === 'دليفري' && !order.address) {
      msg('checkoutMsg', 'اكتب عنوان التوصيل');
      return;
    }

    const button = $('completeSale');
    const oldText = button?.textContent || 'حفظ وطباعة الفاتورة';

    let printWindow = null;

    try {
      printWindow = window.open('', '_blank', 'width=420,height=700');
    } catch (_) {}

    if (button) {
      button.disabled = true;
      button.textContent = 'جاري حفظ البيع...';
    }

    msg('checkoutMsg', 'جاري حفظ الطلب، من فضلك ما تقفلش الصفحة...');

    try {
      if (!navigator.onLine) {
        pending.push(order);
        saveQueue();
        toast('اتحفظ الطلب على الجهاز وسيتم إرساله عند عودة الإنترنت');
      } else {
        const { error } = await supabase.from('orders').insert([order]);
        if (error) throw error;
        toast('تم حفظ الطلب بنجاح');
      }

      cart = [];
      renderCart();

      $('checkoutForm').reset();

      if ($('customer')) $('customer').value = 'عميل نقدي';
      if ($('discount')) $('discount').value = '0';

      updateOrderType();
      safeSetHidden('checkoutModal', true);

      printReceipt(order, printWindow);

      loadOrders().catch(err => console.error('LOAD ORDERS AFTER SALE:', err));

      msg('checkoutMsg', '');

    } catch (err) {
      console.error('CHECKOUT ERROR:', err);

      if (printWindow && !printWindow.closed) {
        printWindow.close();
      }

      msg('checkoutMsg', 'تعذر حفظ الطلب: ' + (err?.message || 'خطأ غير معروف'));
      toast('البيع لم يُحفظ؛ راجع رسالة الخطأ');

    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = oldText;
      }
    }
  });
}

/* =========================
   SOVA VIP PREMIUM PRINTING
========================= */

function sovaBrand() {
  return `
    <div class="brand">
      <div class="brand-mark">
        <svg viewBox="0 0 120 120" role="img" aria-label="SOVA CAFE">
          <defs>
            <linearGradient id="sovaGold" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#f8e7bd"/>
              <stop offset="45%" stop-color="#c49b56"/>
              <stop offset="100%" stop-color="#785324"/>
            </linearGradient>
          </defs>

          <circle cx="60" cy="60" r="53"
            fill="none" stroke="url(#sovaGold)" stroke-width="2.5"/>

          <path d="M77 34 C66 23 46 27 39 38
            C29 52 43 59 60 63
            C79 67 85 78 72 89
            C61 99 43 94 34 83"
            fill="none" stroke="url(#sovaGold)"
            stroke-width="7" stroke-linecap="round"/>

          <path d="M43 24 C34 14 47 10 42 3
            M60 22 C51 12 66 9 61 1
            M77 24 C69 14 84 10 79 3"
            fill="none" stroke="url(#sovaGold)"
            stroke-width="3" stroke-linecap="round"/>

          <path d="M27 102 Q60 113 93 102"
            fill="none" stroke="url(#sovaGold)" stroke-width="1.5"/>
        </svg>
      </div>

      <div class="brand-name">SOVA CAFE</div>
      <div class="brand-sub">✦ CAFE & LOUNGE ✦</div>
      <div class="brand-tag">YOUR MOMENT. YOUR TASTE.</div>
      <div class="brand-location">منية النصر · مصر</div>
    </div>
  `;
}

function printDoc(title, body, existingWindow = null) {
  const win = existingWindow ||
    window.open('', '_blank', 'width=420,height=700');

  if (!win) {
    toast('اسمح بالنوافذ المنبثقة لطباعة الفاتورة');
    return;
  }

  win.document.open();

  win.document.write(`
    <!doctype html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>${esc(title)}</title>

      <style>
        @page {
          size: 80mm auto;
          margin: 2mm;
        }

        * {
          box-sizing: border-box;
        }

        body {
          width: 72mm;
          margin: 0 auto;
          padding: 5px 3px 12px;
          font-family: Tahoma, Arial, sans-serif;
          font-size: 12px;
          line-height: 1.65;
          color: #211c17;
          background: #fff;
          position: relative;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }

        body:before {
          content: "SOVA";
          position: fixed;
          top: 40%;
          left: 0;
          right: 0;
          text-align: center;
          font-family: Georgia, serif;
          font-size: 52px;
          font-weight: 900;
          letter-spacing: 5px;
          color: rgba(183,149,93,.09);
          transform: rotate(-25deg);
          z-index: 0;
          pointer-events: none;
        }

        body > * {
          position: relative;
          z-index: 1;
        }

        .brand {
          text-align: center;
          padding: 5px 0 12px;
          border-bottom: 2px solid #b7955d;
          margin-bottom: 12px;
        }

        .brand-mark {
          width: 75px;
          height: 75px;
          margin: auto;
        }

        .brand-mark svg {
          width: 100%;
          height: 100%;
        }

        .brand-name {
          font-family: Georgia, serif;
          font-size: 27px;
          font-weight: 900;
          letter-spacing: 3px;
          color: #9a773e;
          line-height: 1.25;
        }

        .brand-sub {
          font-size: 10px;
          letter-spacing: 2px;
          color: #211c17;
          margin-top: 3px;
        }

        .brand-tag {
          font-size: 8px;
          letter-spacing: 1.5px;
          color: #9a773e;
          margin-top: 5px;
        }

        .brand-location {
          font-size: 9px;
          margin-top: 5px;
          color: #555;
        }

        h2 {
          text-align: center;
          font-size: 17px;
          color: #9a773e;
          margin: 7px 0;
        }

        p {
          margin: 5px 0;
          line-height: 1.7;
          overflow-wrap: anywhere;
        }

        .invoice-meta {
          background: #faf7f0;
          border: 1px solid #e5d8bf;
          border-radius: 6px;
          padding: 8px;
          margin: 9px 0;
        }

        .line {
          border-top: 1px dashed #b7955d;
          margin: 10px 0;
        }

        .items-head {
          display: grid;
          grid-template-columns: 1fr auto;
          gap: 5px;
          font-weight: bold;
          padding: 6px 2px;
          border-bottom: 1px solid #b7955d;
        }

        .item {
          padding: 7px 2px;
          border-bottom: 1px dashed #ddd2c0;
          break-inside: avoid;
        }

        .item-name {
          font-weight: bold;
          font-size: 12px;
          margin-bottom: 3px;
        }

        .item-details {
          display: flex;
          justify-content: space-between;
          gap: 5px;
          font-size: 11px;
        }

        .item-details b {
          white-space: nowrap;
        }

        .row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 7px;
          margin: 6px 0;
        }

        .row b {
          white-space: nowrap;
        }

        .summary {
          margin-top: 10px;
          padding: 9px;
          border: 1px solid #d7c29d;
          border-radius: 7px;
          background: #fcfaf5;
        }

        .grand-total {
          margin-top: 8px;
          padding: 11px 8px;
          background: #211c17;
          color: #f5dfaa;
          border-radius: 6px;
          font-size: 16px;
          font-weight: bold;
        }

        .grand-total .row {
          margin: 0;
        }

        .thanks {
          text-align: center;
          margin-top: 15px;
          padding-top: 10px;
          border-top: 1px solid #b7955d;
          font-size: 14px;
          font-weight: bold;
          color: #9a773e;
        }

        .footer {
          text-align: center;
          font-size: 9px;
          color: #777;
          margin-top: 6px;
        }

        @media print {
          body {
            width: 72mm;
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
            setTimeout(() => window.close(), 900);
          }, 300);
        };
      <\/script>
    </body>
    </html>
  `);

  win.document.close();
}

function printReceipt(order, printWindow = null) {
  let items = order.items || [];

  if (typeof items === 'string') {
    try {
      items = JSON.parse(items);
    } catch {
      items = [];
    }
  }

  if (!Array.isArray(items)) items = [];

  const subtotal = Number.isFinite(Number(order.subtotal))
    ? toNumber(order.subtotal)
    : items.reduce((sum, item) => {
        const qty = toNumber(item.quantity || item.qty || 1);
        return sum + toNumber(item.price) * qty;
      }, 0);

  const finalTotal = toNumber(order.total);

  const discount = Number.isFinite(Number(order.discount))
    ? toNumber(order.discount)
    : Math.max(0, subtotal - finalTotal);

  const body = `
    ${sovaBrand()}

    <h2>فاتورة بيع</h2>

    <div class="invoice-meta">
      <p><b>رقم الفاتورة:</b> ${esc(order.order_number || order.id || '-')}</p>
      <p><b>العميل:</b> ${esc(order.customer || 'عميل نقدي')}</p>
      <p><b>نوع الطلب:</b> ${esc(order.order_type || '-')}</p>
      <p><b>طريقة الدفع:</b> ${esc(order.method || '-')}</p>

      ${order.table_number
        ? `<p><b>رقم الترابيزة:</b> ${esc(order.table_number)}</p>`
        : ''}

      ${order.phone
        ? `<p><b>الهاتف:</b> ${esc(order.phone)}</p>`
        : ''}

      ${order.address
        ? `<p><b>العنوان:</b> ${esc(order.address)}</p>`
        : ''}

      <p><b>التاريخ:</b> ${new Date(
        order.created_at || Date.now()
      ).toLocaleString('ar-EG')}</p>
    </div>

    <div class="line"></div>

    <div class="items-head">
      <span>الصنف والتفاصيل</span>
      <span>الإجمالي</span>
    </div>

    ${items.map(item => {
      const qty = toNumber(item.quantity || item.qty || 1);
      const price = toNumber(item.price);

      return `
        <div class="item">
          <div class="item-name">${esc(item.name || 'منتج')}</div>
          <div class="item-details">
            <span>${qty} × ${money(price)}</span>
            <b>${money(price * qty)}</b>
          </div>
        </div>
      `;
    }).join('')}

    <div class="summary">
      <div class="row">
        <span>إجمالي المنتجات</span>
        <b>${money(subtotal)}</b>
      </div>

      <div class="row">
        <span>الخصم</span>
        <b>${money(discount)}</b>
      </div>
    </div>

    <div class="grand-total">
      <div class="row">
        <span>الصافي المطلوب</span>
        <b>${money(finalTotal)}</b>
      </div>
    </div>

    ${order.notes
      ? `<p><b>ملاحظات:</b> ${esc(order.notes)}</p>`
      : ''}

    <div class="thanks">
      شكراً لزيارتكم ❤️
    </div>

    <div class="footer">
      SOVA CAFE · YOUR MOMENT. YOUR TASTE.
      <br>
      نتمنى لكم يوماً سعيداً
    </div>
  `;

  printDoc('SOVA CAFE - Premium Receipt', body, printWindow);
}

function printKitchen(order) {
  let kitchenItems = order.items || [];

  if (typeof kitchenItems === 'string') {
    try {
      kitchenItems = JSON.parse(kitchenItems);
    } catch {
      kitchenItems = [];
    }
  }

  if (!Array.isArray(kitchenItems)) kitchenItems = [];

  const body = `
    ${sovaBrand()}

    <h2>تذكرة المطبخ</h2>

    <div class="line"></div>

    <p>أوردر: ${esc(order.order_number || order.id)}</p>

    <p>
      النوع: ${esc(order.order_type || '-')}
      ${order.table_number
        ? ' · ترابيزة ' + esc(order.table_number)
        : ''}
    </p>

    <p>العميل: ${esc(order.customer || 'عميل')}</p>

    <div class="line"></div>

    ${kitchenItems.map(item => `
      <div class="row">
        <b>${esc(item.name)}</b>
        <b>× ${toNumber(item.quantity || item.qty || 1)}</b>
      </div>
    `).join('')}

    <div class="line"></div>

    <p><b>ملاحظات:</b> ${esc(order.notes || '-')}</p>

    <div class="thanks">
      SOVA CAFE
    </div>
  `;

  printDoc('SOVA CAFE - Kitchen', body);
}

/* =========================
   OFFLINE QUEUE
========================= */

async function syncQueue() {
  if (busy || !pending.length || !navigator.onLine) return;

  busy = true;

  try {
    while (pending.length) {
      const { error } = await supabase
        .from('orders')
        .insert([pending[0]]);

      if (error) {
        console.error('QUEUE SYNC ERROR:', error);
        break;
      }

      pending.shift();
      saveQueue();
    }

    if (!pending.length) {
      toast('تمت مزامنة الطلبات المحفوظة');
    }

  } finally {
    busy = false;
  }
}

/* =========================
   ORDERS
========================= */

function statusOptions(current) {
  return [
    'جديد',
    'قيد التجهيز',
    'جاهز للاستلام',
    'خرج للتوصيل',
    'تم التسليم',
    'ملغي'
  ].map(status => `
    <option ${status === current ? 'selected' : ''}>
      ${status}
    </option>
  `).join('');
}

async function loadOrders() {
  if (!navigator.onLine) return;

  const { data, error } = await supabase
    .from('orders')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) {
    console.error('ORDERS ERROR:', error);

    if ($('ordersList')) {
      $('ordersList').textContent = error.message;
    }

    return;
  }

  orders = (data || []).map(order => {
    let items = order?.items ?? [];

    if (typeof items === 'string') {
      try {
        items = JSON.parse(items);
      } catch {
        items = [];
      }
    }

    if (!Array.isArray(items)) items = [];

    return { ...order, items };
  });

  renderOrders();
  renderKitchen();
}

function renderOrders() {
  const el = $('ordersList');
  if (!el) return;

  const rows = orders.map(order => `
    <tr>
      <td>${esc(order.order_number || order.id)}</td>
      <td>${esc(order.customer || 'عميل')}</td>
      <td>${esc(order.order_type || '-')}</td>
      <td>${money(order.total)}</td>
      <td>${esc(order.status || 'جديد')}</td>
      <td>
        <button class="status-btn" data-print="${esc(order.id)}">
          طباعة
        </button>
      </td>
    </tr>
  `).join('');

  el.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>
          <th>رقم الطلب</th>
          <th>العميل</th>
          <th>النوع</th>
          <th>الإجمالي</th>
          <th>الحالة</th>
          <th>الفاتورة</th>
        </tr>
      </thead>

      <tbody>
        ${rows || '<tr><td colspan="6">لا توجد طلبات</td></tr>'}
      </tbody>
    </table>
  `;
}

if ($('ordersList')) {
  $('ordersList').addEventListener('click', e => {
    const button = e.target.closest('[data-print]');
    if (!button) return;

    const order = orders.find(
      o => String(o.id) === button.dataset.print
    );

    if (order) printReceipt(order);
  });
}

function renderKitchen() {
  const el = $('kitchenList');
  if (!el) return;

  el.innerHTML = orders
    .filter(o => !['تم التسليم', 'ملغي'].includes(o.status))
    .map(order => `
      <article class="kitchen-card">

        <p class="eyebrow">${esc(order.order_type || 'طلب')}</p>

        <h3>${esc(order.order_number || 'طلب')}</h3>

        <p class="muted">
          ${esc(order.customer || 'عميل')}
          ·
          ${esc(order.table_number || order.address || '')}
        </p>

        <ul>
          ${(order.items || []).map(item => `
            <li>${esc(item.name)} × ${item.quantity || item.qty || 1}</li>
          `).join('')}
        </ul>

        <label>
          الحالة
          <select data-status="${esc(order.id)}">
            ${statusOptions(order.status || 'جديد')}
          </select>
        </label>

        <div class="kitchen-actions">
          <button class="btn light small" data-kprint="${esc(order.id)}">
            طباعة تذكرة المطبخ
          </button>

          <button class="btn primary small" data-kupdate="${esc(order.id)}">
            حفظ الحالة
          </button>
        </div>

      </article>
    `).join('') || `
      <div class="empty">مفيش طلبات مفتوحة حاليًا.</div>
    `;
}

if ($('kitchenList')) {
  $('kitchenList').addEventListener('click', async e => {
    const printButton = e.target.closest('[data-kprint]');

    if (printButton) {
      const order = orders.find(
        o => String(o.id) === printButton.dataset.kprint
      );

      if (order) printKitchen(order);
      return;
    }

    const updateButton = e.target.closest('[data-kupdate]');
    if (!updateButton) return;

    const id = updateButton.dataset.kupdate;

    const select = document.querySelector(
      `[data-status="${CSS.escape(id)}"]`
    );

    if (!select) return;

    updateButton.disabled = true;

    try {
      const { error } = await supabase
        .from('orders')
        .update({ status: select.value })
        .eq('id', id);

      if (error) throw error;

      toast('تم تحديث حالة الطلب');
      await loadOrders();

    } catch (err) {
      toast('تعذر تحديث الحالة: ' + err.message);

    } finally {
      updateButton.disabled = false;
    }
  });
}

/* =========================
   ADMIN PRODUCTS
========================= */

async function renderAdminProducts() {
  if (!canManage() || !$('adminProducts')) return;

  const { data, error } = await supabase
    .from('products')
    .select('id,name,category,price,image,active')
    .order('name');

  if (error) {
    $('adminProducts').textContent = error.message;
    return;
  }

  allProducts = data || [];

  $('adminProducts').innerHTML = allProducts.map(p => `
    <div class="admin-row">

      <span>
        <b>${esc(p.name)}</b>

        <small>
          ${esc(p.category)}
          · ${money(p.price)}
          ${p.active === false ? '· مخفي' : ''}
        </small>
      </span>

      <div class="admin-actions">
        <button data-edit="${esc(p.id)}">تعديل</button>

        ${
          p.active === false
            ? `<button data-active="${esc(p.id)}" data-value="true">إظهار</button>`
            : `<button class="danger" data-active="${esc(p.id)}" data-value="false">إخفاء</button>`
        }
      </div>

    </div>
  `).join('') || 'لا توجد منتجات';

  const cats = [
    ...new Set(allProducts.map(p => p.category).filter(Boolean))
  ];

  if ($('categoryOptions')) {
    $('categoryOptions').innerHTML = cats.map(c => `
      <option value="${esc(c)}">
    `).join('');
  }
}

if ($('adminProducts')) {
  $('adminProducts').addEventListener('click', e => {
    if (!canManage()) return;

    const editButton = e.target.closest('[data-edit]');

    if (editButton) {
      const product = allProducts.find(
        p => String(p.id) === editButton.dataset.edit
      );

      if (!product) return;

      $('productId').value = product.id;
      $('productName').value = product.name || '';
      $('productCategory').value = product.category || '';
      $('productPrice').value = product.price || '';
      $('productImage').value = product.image || '';

      msg('productMsg', '');

      if ($('productFormTitle')) {
        $('productFormTitle').textContent = 'تعديل المنتج';
      }

      if ($('saveProduct')) {
        $('saveProduct').textContent = 'حفظ التعديل';
      }

      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    const activeButton = e.target.closest('[data-active]');

    if (activeButton) {
      toggleProduct(
        activeButton.dataset.active,
        activeButton.dataset.value === 'true'
      );
    }
  });
}

async function toggleProduct(id, active) {
  if (!canManage()) return;

  try {
    const { error } = await supabase
      .from('products')
      .update({ active })
      .eq('id', id);

    if (error) throw error;

    toast(active ? 'تم إظهار المنتج' : 'تم إخفاء المنتج من المنيو');

    await loadProducts();

  } catch (err) {
    toast('تعذر تحديث المنتج: ' + err.message);
  }
}

/* =========================
   ADD AND EDIT PRODUCT
========================= */

if ($('productForm')) {
  $('productForm').addEventListener('submit', async e => {
    e.preventDefault();

    if (!canManage()) {
      msg('productMsg', 'إدارة المنتجات متاحة للمدير فقط');
      return;
    }

    const id = $('productId')?.value || '';
    let imageUrl = $('productImage')?.value.trim() || '';

    const file = $('productImageFile')?.files?.[0];

    const name = $('productName')?.value.trim() || '';
    const productCategory = $('productCategory')?.value.trim() || '';
    const price = Number($('productPrice')?.value);

    if (!name || !productCategory || !Number.isFinite(price) || price < 0) {
      msg('productMsg', 'راجع اسم المنتج والقسم والسعر');
      return;
    }

    const row = {
      name,
      category: productCategory,
      price,
      image: imageUrl
    };

    if (!id) row.active = true;

    const button = $('saveProduct');

    if (button) {
      button.disabled = true;
      button.textContent = 'جاري الحفظ...';
    }

    msg('productMsg', 'جاري حفظ المنتج...');

    try {
      if (file) {
        if (!file.type.startsWith('image/')) {
          throw new Error('الملف المختار ليس صورة');
        }

        if (file.size > 5 * 1024 * 1024) {
          throw new Error('حجم الصورة يجب ألا يتجاوز 5 ميجابايت');
        }

        const ext = (
          file.name.split('.').pop() || 'jpg'
        ).replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';

        const path =
          `products/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;

        const { error: uploadError } = await supabase
          .storage
          .from('product-images')
          .upload(path, file, {
            upsert: false,
            contentType: file.type
          });

        if (uploadError) {
          throw new Error(
            'تعذر رفع الصورة. تأكد من إنشاء bucket باسم product-images وصلاحيات الرفع: ' +
            uploadError.message
          );
        }

        imageUrl = supabase
          .storage
          .from('product-images')
          .getPublicUrl(path)
          .data.publicUrl;

        row.image = imageUrl;
      }

      let result;

      if (id) {
        result = await supabase
          .from('products')
          .update(row)
          .eq('id', id);
      } else {
        result = await supabase
          .from('products')
          .insert([row]);
      }

      if (result.error) throw result.error;

      toast(id
        ? 'تم تعديل المنتج وتحديث المنيو'
        : 'تمت إضافة المنتج للمنيو'
      );

      resetProductForm();
      await loadProducts();

    } catch (err) {
      console.error('SAVE PRODUCT ERROR:', err);

      msg(
        'productMsg',
        'فشل حفظ المنتج: ' + (err.message || 'خطأ غير معروف')
      );

    } finally {
      if (button) {
        button.disabled = false;
        button.textContent =
          $('productId')?.value ? 'حفظ التعديل' : 'حفظ المنتج';
      }
    }
  });
}

if ($('productImageFile')) {
  $('productImageFile').addEventListener('change', () => {
    const file = $('productImageFile').files?.[0];
    const box = $('productImagePreview');

    if (!box) return;

    if (!file) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }

    if (!file.type.startsWith('image/')) {
      msg('productMsg', 'اختار ملف صورة صحيح');
      $('productImageFile').value = '';
      return;
    }

    box.hidden = false;
    box.innerHTML = `
      <img
        src="${URL.createObjectURL(file)}"
        alt="معاينة صورة المنتج">
    `;
  });
}

function resetProductForm() {
  if ($('productForm')) $('productForm').reset();

  if ($('productId')) $('productId').value = '';

  if ($('productFormTitle')) {
    $('productFormTitle').textContent = 'إضافة منتج';
  }

  if ($('saveProduct')) {
    $('saveProduct').textContent = 'حفظ المنتج';
  }

  safeSetHidden('productImagePreview', true);

  if ($('productImagePreview')) {
    $('productImagePreview').innerHTML = '';
  }

  msg('productMsg', '');
}

if ($('resetProduct')) {
  $('resetProduct').addEventListener('click', resetProductForm);
}

if ($('reloadAdminProducts')) {
  $('reloadAdminProducts').addEventListener(
    'click',
    renderAdminProducts
  );
}

/* =========================
   REPORTS
========================= */

async function reports() {
  const { data, error } = await supabase
    .from('orders')
    .select('id,order_number,customer,total,status,created_at')
    .order('created_at', { ascending: false })
    .limit(500);

  if (error) {
    if ($('salesList')) $('salesList').textContent = error.message;
    return;
  }

  const list = data || [];

  const sum = list.reduce(
    (total, order) => total + Number(order.total || 0),
    0
  );

  if ($('salesTotal')) $('salesTotal').textContent = money(sum);
  if ($('ordersTotal')) $('ordersTotal').textContent = list.length;

  if ($('averageTotal')) {
    $('averageTotal').textContent = money(
      list.length ? sum / list.length : 0
    );
  }

  if ($('newOrders')) {
    $('newOrders').textContent =
      list.filter(o => o.status === 'جديد').length;
  }

  if ($('salesList')) {
    $('salesList').innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>الطلب</th>
            <th>العميل</th>
            <th>الإجمالي</th>
            <th>الحالة</th>
            <th>التاريخ</th>
          </tr>
        </thead>

        <tbody>
          ${list.slice(0, 100).map(o => `
            <tr>
              <td>${esc(o.order_number || o.id)}</td>
              <td>${esc(o.customer)}</td>
              <td>${money(o.total)}</td>
              <td>${esc(o.status)}</td>
              <td>
                ${o.created_at
                  ? new Date(o.created_at).toLocaleString('ar-EG')
                  : '-'}
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }
}

/* =========================
   DELETE ORDERS
========================= */

async function deleteOrders(mode) {
  if (!canManage()) {
    msg('deleteMsg', 'الحذف متاح للمدير فقط');
    return;
  }

  let query = supabase.from('orders').delete();
  let label = 'كل الطلبات';

  if (mode === 'range') {
    const from = $('deleteFrom')?.value;
    const to = $('deleteTo')?.value;

    if (!from || !to) {
      msg('deleteMsg', 'حدد تاريخ البداية والنهاية');
      return;
    }

    if (from > to) {
      msg('deleteMsg', 'تاريخ البداية لازم يكون قبل النهاية');
      return;
    }

    label = `الطلبات من ${from} إلى ${to}`;

    const start = new Date(`${from}T00:00:00`);
    const end = new Date(`${to}T00:00:00`);

    end.setDate(end.getDate() + 1);

    query = query
      .gte('created_at', start.toISOString())
      .lt('created_at', end.toISOString());

  } else {
    query = query.gte(
      'created_at',
      '1970-01-01T00:00:00Z'
    );
  }

  if (!confirm(
    `تحذير: سيتم حذف ${label} نهائيًا من قاعدة البيانات. ` +
    'المنتجات والمنيو لن تتأثر. هل تريد المتابعة؟'
  )) {
    return;
  }

  const button = mode === 'range'
    ? $('deleteRangeBtn')
    : $('deleteAllBtn');

  if (button) button.disabled = true;

  msg('deleteMsg', 'جاري حذف السجلات...');

  try {
    const { error } = await query;

    if (error) throw error;

    msg('deleteMsg', 'تم تنفيذ الحذف بنجاح');
    toast('تم حذف السجلات المحددة');

    await loadOrders();
    await reports();

  } catch (err) {
    msg(
      'deleteMsg',
      'فشل الحذف: ' +
      (err.message || 'تحقق من صلاحيات Supabase')
    );

  } finally {
    if (button) button.disabled = false;
  }
}

if ($('deleteRangeBtn')) {
  $('deleteRangeBtn').addEventListener(
    'click',
    () => deleteOrders('range')
  );
}

if ($('deleteAllBtn')) {
  $('deleteAllBtn').addEventListener(
    'click',
    () => deleteOrders('all')
  );
}

/* =========================
   REFRESH BUTTONS
========================= */

if ($('refreshOrders')) {
  $('refreshOrders').addEventListener('click', loadOrders);
}

if ($('refreshKitchen')) {
  $('refreshKitchen').addEventListener('click', loadOrders);
}

if ($('refreshReports')) {
  $('refreshReports').addEventListener('click', reports);
}

/* =========================
   TABS
========================= */

document.addEventListener('click', e => {
  const button = e.target.closest('[data-view]');
  if (!button) return;

  const view = button.dataset.view;
  const target = $(`view-${view}`);
  if (!target) return;

  document.querySelectorAll('[data-view]').forEach(el => {
    el.classList.toggle('active', el === button);

    if (el.tagName === 'BUTTON') {
      el.setAttribute(
        'aria-selected',
        el === button ? 'true' : 'false'
      );
    }
  });

  document.querySelectorAll('.view').forEach(el => {
    const active = el.id === `view-${view}`;
    el.classList.toggle('active', active);
    el.hidden = !active;
  });

  if (view === 'menu' && canManage()) {
    renderAdminProducts().catch(err => {
      console.error('ADMIN MENU ERROR:', err);
      toast('تعذر تحميل إدارة المنتجات: ' + (err.message || 'خطأ غير معروف'));
    });
  }

  if (view === 'reports') {
    reports().catch(err => {
      console.error('REPORTS ERROR:', err);
      toast('تعذر تحميل التقارير');
    });
  }

  if (view === 'orders' || view === 'kitchen') {
    loadOrders().catch(err => {
      console.error('ORDERS VIEW ERROR:', err);
      toast('تعذر تحميل الطلبات');
    });
  }
});

/* =========================
   CONNECTION EVENTS
========================= */

window.addEventListener('online', () => {
  setOnline();
  syncQueue();
  loadProducts();
  loadOrders();
});

window.addEventListener('offline', setOnline);

window.addEventListener('error', event => {
  console.error('SOVA UNHANDLED ERROR:', event.error || event.message);

  if (appStarted) {
    toast('حصل خطأ في أحد الأزرار. راجع رسالة الخطأ أو أعد تحميل الصفحة.');
  }
});

window.addEventListener('unhandledrejection', event => {
  console.error('SOVA UNHANDLED PROMISE:', event.reason);

  if (appStarted) {
    toast('تعذر تنفيذ العملية. تحقق من الاتصال والصلاحيات.');
  }
});

/* =========================
   START APP
========================= */

setOnline();
updateOrderType();
renderCart();

restoreSession().catch(err => {
  console.error('SOVA START ERROR:', err);
  msg('loginMsg', 'تعذر تشغيل النظام: ' + err.message);
  showLogin();
});

/* تحديث الطلبات لحظيًا */
const channel = supabase
  .channel('sova-pos-orders')
  .on(
    'postgres_changes',
    {
      event: '*',
      schema: 'public',
      table: 'orders'
    },
    () => {
      if (appStarted) loadOrders();
    }
  )
  .subscribe(); 
