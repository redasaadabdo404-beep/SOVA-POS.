import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

const $ = id => document.getElementById(id);
const STORAGE = {
  token: "sova_pos_access_token",
  refresh: "sova_pos_refresh_token",
  user: "sova_pos_user",
  queue: "sova_pos_pending_orders"
};
const categories = ["الكل","مشروبات ساخنة","مشروبات باردة","عصائر فريش","حلويات","شيشة"];
let products = [];
let cart = [];
let activeCategory = "الكل";
let accessToken = localStorage.getItem(STORAGE.token) || "";
let refreshToken = localStorage.getItem(STORAGE.refresh) || "";
let pending = readQueue();
let busy = false;

function readQueue() {
  try { return JSON.parse(localStorage.getItem(STORAGE.queue) || "[]"); }
  catch { return []; }
}
function saveQueue() {
  localStorage.setItem(STORAGE.queue, JSON.stringify(pending));
  updatePending();
}
function updatePending() {
  $("pendingCount").textContent = pending.length;
  $("pendingBig").textContent = pending.length;
}
function money(n) { return `${Number(n || 0).toLocaleString("en-US")} ج.م`; }
function escapeHTML(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2800);
}
function message(id, msg, error=false) {
  $(id).textContent = msg;
  $(id).style.color = error ? "#b64e3e" : "#68704c";
}
function setConnection() {
  const online = navigator.onLine;
  $("connection").textContent = online ? "● متصل بالإنترنت" : "● بدون إنترنت";
  $("connection").classList.toggle("offline", !online);
}
function headers(auth=true) {
  const h = {"apikey": SUPABASE_ANON_KEY, "Content-Type":"application/json"};
  if (auth && accessToken) h.Authorization = `Bearer ${accessToken}`;
  else h.Authorization = `Bearer ${SUPABASE_ANON_KEY}`;
  return h;
}
async function api(path, options={}) {
  const response = await fetch(`${SUPABASE_URL}${path}`, {
    ...options,
    headers: {...headers(options.auth !== false), ...(options.headers || {})}
  });
  const bodyText = await response.text();
  let body = null;
  try { body = bodyText ? JSON.parse(bodyText) : null; } catch {}
  if (!response.ok) throw new Error(body?.message || body?.msg || body?.error_description || bodyText || `HTTP ${response.status}`);
  return body;
}
function showPOS() {
  $("loginScreen").hidden = true;
  $("posScreen").hidden = false;
  $("logoutBtn").hidden = false;
  loadProducts();
}
function showLogin() {
  $("loginScreen").hidden = false;
  $("posScreen").hidden = true;
  $("logoutBtn").hidden = true;
}
async function login(email, password) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method:"POST",
    headers:{"apikey":SUPABASE_ANON_KEY,"Content-Type":"application/json"},
    body:JSON.stringify({email,password})
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.msg || data.message || "بيانات الدخول غير صحيحة");
  const role = data.user?.app_metadata?.role;
  if (role !== "admin") throw new Error("الحساب ليس لديه صلاحية الإدارة. لازم تكون role=admin.");
  accessToken = data.access_token;
  refreshToken = data.refresh_token || "";
  localStorage.setItem(STORAGE.token, accessToken);
  localStorage.setItem(STORAGE.refresh, refreshToken);
  localStorage.setItem(STORAGE.user, JSON.stringify(data.user || {}));
}
async function refreshSession() {
  if (!refreshToken || !navigator.onLine) return false;
  try {
    const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method:"POST",
      headers:{"apikey":SUPABASE_ANON_KEY,"Content-Type":"application/json"},
      body:JSON.stringify({refresh_token:refreshToken})
    });
    const data = await response.json();
    if (!response.ok) throw new Error("تعذر تجديد الجلسة");
    accessToken = data.access_token;
    refreshToken = data.refresh_token || refreshToken;
    localStorage.setItem(STORAGE.token, accessToken);
    localStorage.setItem(STORAGE.refresh, refreshToken);
    return true;
  } catch { return false; }
}
async function loadProducts() {
  if (!navigator.onLine) {
    const cached = localStorage.getItem("sova_pos_products");
    if (cached) {
      products = JSON.parse(cached);
      renderAll();
      return;
    }
    $("productGrid").innerHTML = '<div class="empty">مفيش منيو محفوظة على الجهاز. افتح البرنامج بالإنترنت مرة واحدة لتحميل المنتجات.</div>';
    return;
  }
  try {
    const data = await api("/rest/v1/products?select=id,name,category,price,image,active&active=eq.true&order=id.asc", {method:"GET", auth:false});
    products = (data || []).filter(p => p.active !== false);
    localStorage.setItem("sova_pos_products", JSON.stringify(products));
    renderAll();
  } catch (e) {
    const cached = localStorage.getItem("sova_pos_products");
    if (cached) {
      products = JSON.parse(cached);
      renderAll();
      toast("تم فتح آخر منيو محفوظة. تعذر تحديثها الآن.");
    } else {
      $("productGrid").innerHTML = `<div class="empty">تعذر تحميل المنيو: ${escapeHTML(e.message)}</div>`;
    }
  }
}
function renderCategories() {
  $("categories").innerHTML = categories.map(c => `<button class="category ${activeCategory===c?"active":""}" data-cat="${escapeHTML(c)}">${escapeHTML(c)}</button>`).join("");
}
function renderProducts() {
  const list = products.filter(p => activeCategory === "الكل" || p.category === activeCategory);
  $("productGrid").innerHTML = list.length ? list.map(p => `
    <button class="product" data-product="${p.id}">
      <span class="product-photo" style="background-image:url('${escapeHTML(p.image || "")}')"></span>
      <span class="product-name">${escapeHTML(p.name)}</span>
      <span class="product-meta"><b>${money(p.price)}</b><i>＋</i></span>
    </button>`).join("") : '<div class="empty">لا توجد منتجات في القسم ده.</div>';
}
function renderCart() {
  $("cartItems").innerHTML = cart.length ? cart.map(p => `
    <div class="cart-row">
      <div class="cart-title"><b>${escapeHTML(p.name)}</b><small>${money(p.price)} × ${p.qty}</small></div>
      <div class="qty"><button data-q="${p.id}" data-d="-1">−</button><b>${p.qty}</b><button data-q="${p.id}" data-d="1">+</button></div>
    </div>`).join("") : '<div class="empty">الفاتورة فاضية</div>';
  const total = cart.reduce((sum,p) => sum + Number(p.price)*p.qty, 0);
  $("total").textContent = money(total);
  $("checkoutBtn").disabled = !cart.length;
}
function renderAll() { renderCategories(); renderProducts(); renderCart(); updatePending(); }
function addProduct(id) {
  const p = products.find(x => String(x.id) === String(id));
  if (!p) return;
  const found = cart.find(x => String(x.id) === String(id));
  if (found) found.qty++;
  else cart.push({...p, qty:1});
  renderCart();
}
function makeOrder(form) {
  const customer = $("customer").value.trim() || "عميل نقدي";
  const phone = $("phone").value.trim();
  const type = $("orderType").value;
  const tableAddress = $("tableAddress").value.trim();
  const notes = $("notes").value.trim();
  const items = cart.map(({id,name,price,qty}) => ({id,name,price,qty}));
  const total = cart.reduce((sum,p) => sum + Number(p.price)*p.qty, 0);
  return {
    order_number: `SOVA-POS-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,
    customer,
    phone: phone || null,
    order_type: type,
    method: type === "دليفري" ? "دليفري" : type === "تيك أواي" ? "تيك أواي" : "داخل الكافيه",
    table_number: type === "داخل الكافيه" ? (tableAddress || null) : null,
    notes: [type === "دليفري" ? `العنوان: ${tableAddress}` : "", notes].filter(Boolean).join(" | "),
    items,
    total,
    status: "جديد"
  };
}
async function sendOrder(order) {
  await api("/rest/v1/orders", {
    method:"POST",
    headers:{"Prefer":"return=minimal"},
    body:JSON.stringify(order)
  });
}
async function syncQueue() {
  if (busy || !pending.length) { updatePending(); return; }
  if (!navigator.onLine) { setConnection(); return; }
  busy = true;
  $("syncBtn").disabled = true;
  try {
    await refreshSession();
    let sent = 0;
    while (pending.length && navigator.onLine) {
      const order = pending[0];
      try {
        await sendOrder(order);
        pending.shift();
        saveQueue();
        sent++;
      } catch (e) {
        console.error("Sync failed:", e);
        if (/JWT|token|auth|expired/i.test(e.message)) {
          const refreshed = await refreshSession();
          if (refreshed) continue;
        }
        break;
      }
    }
    if (sent) toast(`تمت مزامنة ${sent} طلب بنجاح.`);
    if (pending.length) toast(`متبقي ${pending.length} طلب للمزامنة.`);
  } finally {
    busy = false;
    $("syncBtn").disabled = false;
    updatePending();
  }
}
function openCheckout() {
  $("checkoutModal").hidden = false;
  $("customer").focus();
}
function closeCheckout() { $("checkoutModal").hidden = true; }

$("loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (!navigator.onLine) {
    message("loginMessage","لازم تسجل الدخول أول مرة بوجود الإنترنت.",true);
    return;
  }
  if (!SUPABASE_ANON_KEY || SUPABASE_ANON_KEY.includes("PASTE_")) {
    message("loginMessage","حط مفتاح Supabase Publishable في ملف config.js الأول.",true);
    return;
  }
  const button = e.target.querySelector("button[type=submit]");
  button.disabled = true;
  message("loginMessage","جاري تسجيل الدخول...");
  try {
    await login($("email").value.trim(), $("password").value);
    message("loginMessage","");
    showPOS();
  } catch (err) {
    message("loginMessage",err.message,true);
  } finally { button.disabled = false; }
});
$("logoutBtn").addEventListener("click", () => {
  if (!confirm("تسجيل الخروج من الجهاز؟")) return;
  accessToken = "";
  refreshToken = "";
  localStorage.removeItem(STORAGE.token);
  localStorage.removeItem(STORAGE.refresh);
  localStorage.removeItem(STORAGE.user);
  showLogin();
});
$("categories").addEventListener("click", e => {
  const b = e.target.closest("[data-cat]");
  if (!b) return;
  activeCategory = b.dataset.cat;
  renderCategories();
  renderProducts();
});
$("productGrid").addEventListener("click", e => {
  const b = e.target.closest("[data-product]");
  if (b) addProduct(b.dataset.product);
});
$("cartItems").addEventListener("click", e => {
  const b = e.target.closest("[data-q]");
  if (!b) return;
  const p = cart.find(x => String(x.id) === b.dataset.q);
  if (!p) return;
  p.qty += Number(b.dataset.d);
  if (p.qty <= 0) cart = cart.filter(x => x !== p);
  renderCart();
});
$("clearCart").addEventListener("click", () => { cart = []; renderCart(); });
$("checkoutBtn").addEventListener("click", openCheckout);
$("closeModal").addEventListener("click", closeCheckout);
$("checkoutModal").addEventListener("click", e => { if (e.target.id === "checkoutModal") closeCheckout(); });
$("checkoutForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (!cart.length) return;
  const order = makeOrder();
  pending.push(order);
  saveQueue();
  cart = [];
  renderCart();
  closeCheckout();
  e.target.reset();
  $("customer").value = "عميل نقدي";
  toast(navigator.onLine ? "اتحفظ الطلب. جاري إرساله..." : "اتحفظ الطلب على الجهاز وسيتم إرساله عند رجوع الإنترنت.");
  if (navigator.onLine) await syncQueue();
});
$("syncBtn").addEventListener("click", syncQueue);
window.addEventListener("online", () => { setConnection(); syncQueue(); loadProducts(); });
window.addEventListener("offline", setConnection);
setConnection();
updatePending();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(console.error));
}

if (accessToken) {
  showPOS();
} else {
  showLogin();
}
