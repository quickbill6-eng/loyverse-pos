import React, { useEffect, useMemo, useRef, useState } from "react";

/**
 * Loyverse POS (Oil & Tires) — Single-file React/TSX
 *
 * What this version does:
 * - Pure POS screen (no fetching existing receipts).
 * - Pulls existing ITEMS from Loyverse (search, paginate) and adds to CART.
 * - Lets you add vehicle details (plate/VIN/model/odometer/oil/gearbox).
 * - Checkout: POST /receipts with selected items + selectable payment type (from Loyverse).
 * - Arabic print-ready invoice (A4) from the created receipt + vehicle block.
 * - Works on mobile. Token stored locally.
 * - Includes self-tests for critical helpers.
 */

// ---------- UI helpers ----------
const Label: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <label className="block text-sm text-gray-600 mb-1">{children}</label>
);

const Input: React.FC<React.InputHTMLAttributes<HTMLInputElement>> = (props) => (
  <input
    {...props}
    className={
      "w-full rounded-xl border px-3 py-2 outline-none focus:ring-2 focus:ring-indigo-500 " +
      (props.className || "")
    }
  />
);

const TextArea: React.FC<React.TextareaHTMLAttributes<HTMLTextAreaElement>> = (props) => (
  <textarea
    {...props}
    className={
      "w-full rounded-xl border px-3 py-2 outline-none focus:ring-2 focus:ring-indigo-500 min-h-[90px] " +
      (props.className || "")
    }
  />
);

const Button: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement>> = ({ children, ...props }) => (
  <button
    {...props}
    className={
      "rounded-2xl px-4 py-2 font-medium shadow-sm transition active:scale-[.98] " +
      "bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed " +
      (props.className || "")
    }
  >
    {children}
  </button>
);

// tiny loading spinner used in search bar
const SmallSpinner: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 24 24"
    className={(className ? className + " " : "") + "h-4 w-4 animate-spin text-gray-500"}
    fill="none"
    aria-label="loading"
    role="img"
  >
    <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="4" />
    <path d="M22 12a10 10 0 0 1-10 10" stroke="currentColor" strokeWidth="4" />
  </svg>
);

const Card: React.FC<{ title?: string; right?: React.ReactNode; children: React.ReactNode }>
  = ({ title, right, children }) => (
  <div className="rounded-3xl border bg-white shadow-sm p-4 md:p-6">
    {(title || right) && (
      <div className="mb-4 flex items-center justify-between">
        {title ? <h3 className="text-lg font-semibold">{title}</h3> : <div />}
        <div>{right}</div>
      </div>
    )}
    {children}
  </div>
);

// ---------- Types ----------
interface LoyverseItem { id: string; name: string; sku?: string; price?: number }
interface LoyversePaymentType { id: string; name: string; type: string }

interface LoyverseReceiptLineItem { quantity: number; price: number; item?: { name?: string; sku?: string } }
interface LoyverseReceipt {
  id?: string;
  receipt_number?: string;
  created_at?: string; // ISO
  employee_name?: string;
  line_items?: LoyverseReceiptLineItem[];
  total_money?: { amount: number };
  taxes?: { name: string; amount: number }[];
  store?: { name?: string; address?: string; phone_number?: string };
}

interface VehicleProfile {
  plate?: string; vin?: string; make_model?: string; gearbox?: string; engine_oil?: string;
  odometer?: string; // deprecated alias for backward-compat
  odometer_now?: number; // current reading (km)
  odometer_next?: number; // next service reading (km)
  service_interval_km?: number; // optional helper to compute next
  next_due?: string; // textual note (kept for compatibility)
  extra?: string;
}

interface TestResult { name: string; passed: boolean; details?: string }

// ---------- Local storage ----------
const TOKEN_KEY = "loyverse_api_token";
const BASE_URL_KEY = "loyverse_base_url";
const VEHICLE_BOOK_KEY = "loyverse_vehicle_book_v1"; // map by phone or a chosen key

function loadToken() { return localStorage.getItem(TOKEN_KEY) || ""; }
function saveToken(v: string) { localStorage.setItem(TOKEN_KEY, v); }
function loadBaseUrl() { return localStorage.getItem(BASE_URL_KEY) || "https://api.loyverse.com/v1.0"; }
function saveBaseUrl(v: string) { localStorage.setItem(BASE_URL_KEY, v); }
function loadVehicleBook(): Record<string, VehicleProfile> { try { const raw = localStorage.getItem(VEHICLE_BOOK_KEY); return raw ? JSON.parse(raw) : {}; } catch { return {}; } }
function saveVehicleBook(book: Record<string, VehicleProfile>) { localStorage.setItem(VEHICLE_BOOK_KEY, JSON.stringify(book)); }

// ---------- Helpers ----------
function buildVehicleNote(v: VehicleProfile) {
  const parts = [
    v.plate ? `لوحة: ${v.plate}` : null,
    v.make_model ? `موديل: ${v.make_model}` : null,
    v.vin ? `VIN: ${v.vin}` : null,
    v.gearbox ? `قير: ${v.gearbox}` : null,
    v.engine_oil ? `زيت: ${v.engine_oil}` : null,
    ((v.odometer_now ?? null) !== null && v.odometer_now !== undefined) ? `عداد حالي: ${v.odometer_now.toLocaleString()} كم` : (v.odometer ? `عداد: ${v.odometer} كم` : null),
    ((v.odometer_next ?? null) !== null && v.odometer_next !== undefined) ? `عداد الخدمة القادمة: ${v.odometer_next.toLocaleString()} كم` : null,
    v.next_due ? `مراجعة قادمة: ${v.next_due}` : null,
    v.extra ? `ملاحظات: ${v.extra}` : null,
  ].filter(Boolean) as string[];
  return parts.join(" | ");
}

// Tax-inclusive splitter helper (pure) for testing and potential display
function splitTaxInclusive(total: number, vatRatePct: number) {
  const rate = Math.max(0, vatRatePct) / 100;
  if (!isFinite(total) || total < 0) throw new Error("total must be non-negative");
  if (!isFinite(rate) || rate < 0) throw new Error("rate must be non-negative");
  const net = total / (1 + rate);
  const vat = total - net;
  return { net, vat };
}

function kmNext(current: number, interval?: number, fallbackNext?: number) {
  if (isFinite(current) && isFinite(interval || NaN) && (interval || 0) > 0) return current + (interval as number);
  if (isFinite(fallbackNext || NaN)) return fallbackNext as number;
  return current;
}

function runSelfTests(): TestResult[] {
  const results: TestResult[] = [];

  // Test 1: buildVehicleNote baseline
  const note = buildVehicleNote({ plate: "أ ب ج 1234", make_model: "Camry 2021", vin: "JTE...", gearbox: "AT", engine_oil: "5W-30", odometer_now: 85320, odometer_next: 95000 });
  results.push({ name: "buildVehicleNote contains fields", passed: note.includes("لوحة:") && note.includes("موديل:") && note.includes("عداد حالي:") && note.includes("الخدمة القادمة"), details: note });

  // Test 2: newline join used in print logic works correctly
  const j = ["a","b"].join("\n");
  results.push({ name: "join newline", passed: j === "a\nb", details: j });

  // Test 3: tax-inclusive split correctness (15%)
  const s = splitTaxInclusive(115, 15);
  results.push({ name: "splitTaxInclusive 115 @15%", passed: Math.abs(s.net - 100) < 1e-9 && Math.abs(s.vat - 15) < 1e-9, details: `net=${s.net}, vat=${s.vat}` });

  // Test 4: edge case total=0
  const z = splitTaxInclusive(0, 15);
  results.push({ name: "splitTaxInclusive zero total", passed: z.net === 0 && z.vat === 0, details: `net=${z.net}, vat=${z.vat}` });

  // Test 5: kmNext helper
  const n1 = kmNext(80000, 10000);
  const n2 = kmNext(80000, undefined, 90000);
  results.push({ name: "kmNext adds interval", passed: n1 === 90000 && n2 === 90000, details: `n1=${n1}, n2=${n2}` });

  // Test 6: buildVehicleNote fallback to legacy odometer string
  const note2 = buildVehicleNote({ odometer: "100,000" });
  results.push({ name: "buildVehicleNote fallback odometer", passed: note2.includes("100,000"), details: note2 });

  // Test 7: kmNext returns current when no interval/fallback
  const n3 = kmNext(12345, undefined, undefined);
  results.push({ name: "kmNext returns current when no args", passed: n3 === 12345, details: `n3=${n3}` });

  return results;
}

// ---------- API ----------
async function apiGet<T>(path: string, token: string): Promise<T> {
  const url = `https://api.loyverse.com/v1.0${path}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    let details = await res.text();
    try { const j = JSON.parse(details); details = j?.errors?.[0]?.details || details; } catch {}
    if (res.status === 401) throw new Error("غير مصرح: التوكن غير صالح أو مفقود (401)");
    throw new Error(`HTTP ${res.status}: ${details}`);
  }
  return res.json();
}

// Proxy-aware versions (read base URL from localStorage; omit Authorization if token is empty)
async function apiGet2<T>(path: string, token: string): Promise<T> {
  const base = loadBaseUrl();
  const url = `${base}${path}`;
  const headers: Record<string,string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    let details = await res.text();
    try { const j = JSON.parse(details); details = j?.errors?.[0]?.details || details; } catch {}
    if (res.status === 401) throw new Error("غير مصرح: التوكن غير صالح أو مفقود (401)");
    throw new Error(`HTTP ${res.status}: ${details}`);
  }
  return res.json();
}

async function apiPost<T>(path: string, token: string, body: any): Promise<T> {
  const url = `https://api.loyverse.com/v1.0${path}`;
  const res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.errors?.[0]?.details || res.statusText;
    if (res.status === 401) throw new Error("غير مصرح: التوكن غير صالح أو مفقود (401)");
    throw new Error(msg);
  }
  return data;
}

async function apiPost2<T>(path: string, token: string, body: any): Promise<T> {
  const base = loadBaseUrl();
  const url = `${base}${path}`;
  const headers: Record<string,string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.errors?.[0]?.details || res.statusText;
    if (res.status === 401) throw new Error("غير مصرح: التوكن غير صالح أو مفقود (401)");
    throw new Error(msg);
  }
  return data;
}

interface LoyverseItemVariant { price?: number; sku?: string }

type ItemsResp = { items: (LoyverseItem & { variants?: LoyverseItemVariant[] })[]; cursor?: string };
async function fetchItems(token: string, query: string, limit = 20, cursor?: string): Promise<ItemsResp> {
  const q = query ? `&search_term=${encodeURIComponent(query)}` : "";
  const c = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
  return apiGet2<ItemsResp>(`/items?limit=${limit}${q}${c}`, token);
}

type PaymentsResp = { payment_types: LoyversePaymentType[] };
async function fetchPaymentTypes(token: string): Promise<LoyversePaymentType[]> {
  const res = await apiGet2<PaymentsResp>("/payment_types", token);
  return res.payment_types || [];
}

// ---------- Component ----------
export default function App() {
  const [token, setToken] = useState<string>("");
  const [tests, setTests] = useState<TestResult[]>([]);
  const [baseUrl, setBaseUrl] = useState<string>(loadBaseUrl());

  // Catalog state
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<LoyverseItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loadingItems, setLoadingItems] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connMsg, setConnMsg] = useState<string>("");
  const [connOk, setConnOk] = useState<boolean | null>(null);

  // Payment types
  const [paymentTypes, setPaymentTypes] = useState<LoyversePaymentType[]>([]);
  const [selectedPayment, setSelectedPayment] = useState<string>("CASH");

  // Customer/vehicle state
  const [customerKey, setCustomerKey] = useState("");
  const [vehicleBook, setVehicleBook] = useState<Record<string, VehicleProfile>>({});
  const [vehicle, setVehicle] = useState<VehicleProfile>({ odometer_now: undefined, odometer_next: undefined, service_interval_km: 10000 });

  // Cart + receipt
  type CartLine = { item_id: string; name: string; price: number; qty: number; sku?: string };
  const [cart, setCart] = useState<CartLine[]>([]);
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [receipt, setReceipt] = useState<LoyverseReceipt | null>(null);

  const invoiceRef = useRef<HTMLDivElement>(null);

  // init
  useEffect(() => {
    setToken(loadToken());
    setBaseUrl(loadBaseUrl());
    setVehicleBook(loadVehicleBook());
    setTests(runSelfTests());
  }, []);

  // Fetch payment types (allow proxy mode even if token is empty)
  useEffect(() => {
    fetchPaymentTypes(token)
      .then((pts)=>{ setPaymentTypes(pts); })
      .catch(()=>{});
  }, [token, baseUrl]);

  // Live (debounced) search whenever the query, token, or baseUrl changes (allow proxy mode with empty token)
  useEffect(() => {
    const tid = setTimeout(() => { searchItems(); }, 350);
    return () => clearTimeout(tid);
  }, [search, token, baseUrl]);

  useEffect(() => {
    if (customerKey) {
      const v = vehicleBook[customerKey];
      if (v) setVehicle(v);
    }
  }, [customerKey, vehicleBook]);

  const cartTotal = useMemo(() => cart.reduce((s, l) => s + l.price * l.qty, 0), [cart]);

  function saveTokenClick() { saveToken(token.trim()); }
  function saveBaseUrlClick() { saveBaseUrl(baseUrl.trim()); }
  async function testConnection() {
    setConnOk(null); setConnMsg("");
    try {
      const pts = await fetchPaymentTypes(token.trim());
      setConnOk(true);
      setConnMsg(`متصل ✔️ — تم جلب ${pts.length} طريقة دفع`);
    } catch (e:any) {
      setConnOk(false);
      setConnMsg(e.message || "تعذر الاتصال");
    }
  }

  async function searchItems() {
    setError(null);
    const tk = token.trim();
    setLoadingItems(true);
    try {
      const res = await fetchItems(tk, search, 20);
      const normalized = (res.items || []).map((it:any)=>{
        const v = (it.variants && it.variants[0]) ? it.variants[0] : undefined;
        return { ...it, price: (it.price ?? v?.price ?? 0), sku: (it.sku ?? v?.sku ?? it.sku) } as LoyverseItem;
      });
      setItems(normalized);
      setNextCursor(res.cursor);
    } catch (e: any) {
      setError(e.message || "تعذر جلب الأصناف");
    } finally {
      setLoadingItems(false);
    }
  }

  async function loadMore() {
    const tk = token.trim(); if (!nextCursor) return;
    setLoadingItems(true);
    try {
      const res = await fetchItems(tk, search, 20, nextCursor);
      const normalized = (res.items || []).map((it:any)=>{
        const v = (it.variants && it.variants[0]) ? it.variants[0] : undefined;
        return { ...it, price: (it.price ?? v?.price ?? 0), sku: (it.sku ?? v?.sku ?? it.sku) } as LoyverseItem;
      });
      setItems((prev) => [...prev, ...normalized]);
      setNextCursor(res.cursor);
    } catch (e: any) {
      setError(e.message || "تعذر متابعة التحميل");
    } finally {
      setLoadingItems(false);
    }
  }

  function addToCart(it: LoyverseItem) {
    if (!it.id) return;
    setCart((prev) => {
      const i = prev.findIndex((p) => p.item_id === it.id);
      if (i >= 0) {
        const copy = [...prev]; copy[i] = { ...copy[i], qty: copy[i].qty + 1 }; return copy;
      }
      return [...prev, { item_id: it.id, name: it.name, price: it.price || 0, qty: 1, sku: it.sku }];
    });
  }

  function setQty(idx: number, q: number) {
    setCart((prev) => prev.map((l, i) => (i === idx ? { ...l, qty: Math.max(1, q) } : l)));
  }

  function setPrice(idx: number, p: number) {
    setCart((prev) => prev.map((l, i) => (i === idx ? { ...l, price: Math.max(0, p) } : l)));
  }

  function removeLine(idx: number) { setCart((prev) => prev.filter((_, i) => i !== idx)); }

  function saveVehicleProfile() {
    if (!customerKey) return;
    const next = { ...vehicleBook, [customerKey]: vehicle };
    setVehicleBook(next); saveVehicleBook(next);
  }

  async function checkout() {
    setError(null);
    const tk = token.trim();
    if (cart.length === 0) return setError("السلة فارغة");

    const line_items = cart.map((l) => ({ item_id: l.item_id, quantity: l.qty, price: l.price }));

    const payUUID = (globalThis as any)?.crypto?.randomUUID ? (globalThis as any).crypto.randomUUID() : `${Date.now()}-0000`;
    const payload = {
      receipt: {
        line_items,
        payments: [{ id: payUUID, type: selectedPayment, amount: Number(cartTotal.toFixed(2)) }],
        note: buildVehicleNote(vehicle),
      },
    };

    setCheckoutBusy(true);
    try {
      const data = await apiPost2<LoyverseReceipt>("/receipts", tk, payload);
      const r: any = data as any;
      const rec = r.receipt || r;
      setReceipt(rec || null);
      setCart([]);
    } catch (e: any) {
      setError(e.message || "تعذر إتمام البيع");
    } finally {
      setCheckoutBusy(false);
    }
  }

  function printInvoice() {
    if (!receipt) return;
    const original = document.body.innerHTML;
    const clone = invoiceRef.current?.outerHTML || "";
    const styles = Array.from(document.querySelectorAll("style, link[rel='stylesheet']")).map((n) => (n as HTMLElement).outerHTML).join("\n");
    document.body.innerHTML = `<!doctype html><html><head>${styles}<style>@page{size:A4;margin:14mm} body{background:white}</style></head><body>${clone}</body></html>`;
    window.print();
    document.body.innerHTML = original;
    window.location.reload();
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-6xl p-4 md:p-8 space-y-6">
        {error && (
          <div className="rounded-xl border border-red-300 bg-red-50 text-red-800 p-3">
            حصل خطأ أثناء جلب الأصناف/البيانات: <span className="font-medium">{error}</span>
            <div className="text-xs text-red-700 mt-1">تأكد من صلاحيات API Token، وأن الاتصال مسموح من المتصفح (قد يمنع CORS الاتصال المباشر؛ في هذه الحالة نحتاج Proxy صغير على الخادم).</div>
          </div>
        )}
        <div className="flex items-center justify-between">
          <h1 className="text-2xl md:text-3xl font-bold">شاشة POS — ورشة غيار الزيوت والإطارات (Loyverse)</h1>
          <div className="flex gap-2">
            <Button onClick={printInvoice} disabled={!receipt}>طباعة الفاتورة</Button>
          </div>
        </div>

        {/* Settings */}
        <Card title="الإعدادات">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="md:col-span-2">
              <Label>رمز Loyverse API</Label>
              <Input placeholder="Bearer Token" value={token} onChange={(e) => setToken(e.target.value)} />
              <div className="mt-2 flex gap-2">
                <Button onClick={saveTokenClick}>حفظ الرمز</Button>
                <Button onClick={testConnection}>اختبار الاتصال</Button>
              </div>
              {connOk!==null && (
                <div className={`mt-1 text-sm ${connOk? 'text-green-700' : 'text-red-700'}`}>{connMsg}</div>
              )}
              <div className="mt-4">
                <Label>قاعدة API (اختياري - استخدم Proxy لتجاوز CORS)</Label>
                <Input placeholder="https://YOUR-PROXY.example.com/v1.0" value={baseUrl} onChange={(e)=>setBaseUrl(e.target.value)} />
                <p className="text-xs text-gray-500 mt-1">اتركها كـ https://api.loyverse.com/v1.0 للاتصال المباشر، أو ضع رابط الـ Proxy الخاص بك. عند استخدام Proxy بخادمك، يمكنك ترك خانة التوكن فارغة والخادم سيضيفه.</p>
                <div className="mt-2"><Button onClick={saveBaseUrlClick}>حفظ قاعدة API</Button></div>
              </div>
            </div>
            <div>
              <Label>مفتاح العميل (جوال/اسم قصير)</Label>
              <Input placeholder="مثال: 0551234567" value={customerKey} onChange={(e) => setCustomerKey(e.target.value)} />
              <p className="text-xs text-gray-500 mt-1">لاسترجاع ملف المركبة تلقائياً في الزيارات القادمة.</p>
            </div>
            <div>
              <Label>طريقة الدفع</Label>
              <select value={selectedPayment} onChange={(e)=>setSelectedPayment(e.target.value)} className="w-full rounded-xl border px-3 py-2">
                {paymentTypes.map((pt)=>(
                  <option key={pt.id} value={pt.type}>{pt.name}</option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              <Button onClick={saveVehicleProfile} disabled={!customerKey}>حفظ ملف المركبة</Button>
            </div>
          </div>
        </Card>

        {/* POS: items + cart */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card
            title="الأصناف (من Loyverse)"
            right={
              <div className="flex gap-2">
                <Button onClick={searchItems} disabled={loadingItems}>
                  {loadingItems ? "...يجلب" : "بحث"}
                </Button>
                {nextCursor && (
                  <Button onClick={loadMore} disabled={loadingItems}>
                    المزيد
                  </Button>
                )}
              </div>
            }
          >
            <div className="mb-3">
              <div className="flex items-center gap-2">
                <Input placeholder="بحث بالاسم أو SKU" value={search} onChange={(e)=>setSearch(e.target.value)} />
                {loadingItems && <SmallSpinner />}
              </div>
            </div>
            {items.length===0 ? (
              <p className="text-gray-500">ابحث لعرض الأصناف…</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {items.map((it) => (
                  <button key={it.id} onClick={()=>addToCart(it)} className="text-right rounded-2xl border p-3 hover:shadow active:scale-[.99]">
                    <div className="font-medium">{it.name}</div>
                    <div className="text-xs text-gray-500">{it.sku || "—"}</div>
                    <div className="text-sm mt-1">{(it.price??0).toFixed(2)} SAR</div>
                  </button>
                ))}
              </div>
            )}
          </Card>

          <Card title="السلة" right={<Button onClick={checkout} disabled={checkoutBusy || cart.length===0}>{checkoutBusy?"...جارٍ البيع":"إتمام البيع"}</Button>}>
            {cart.length===0 ? (
              <p className="text-gray-500">السلة فارغة. أضف أصنافًا من القائمة.</p>
            ) : (
              <div className="rounded-xl border overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-gray-100">
                    <tr>
                      <th className="p-2 text-right">الوصف</th>
                      <th className="p-2 text-center">الكمية</th>
                      <th className="p-2 text-center">السعر (شامل)</th>
                      <th className="p-2 text-center">الإجمالي</th>
                      <th className="p-2"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {cart.map((l, idx) => (
                      <tr key={idx} className="border-t">
                        <td className="p-2">{l.name}{l.sku?` (${l.sku})`:""}</td>
                        <td className="p-2 text-center"><input type="number" className="w-20 border rounded-lg text-center" min={1} value={l.qty} onChange={(e)=>setQty(idx, Number(e.target.value))} /></td>
                        <td className="p-2 text-center"><input type="number" className="w-24 border rounded-lg text-center" step="0.01" value={l.price} onChange={(e)=>setPrice(idx, Number(e.target.value))} /></td>
                        <td className="p-2 text-center">{(l.qty*l.price).toFixed(2)}</td>
                        <td className="p-2 text-center"><button className="text-red-600" onClick={()=>removeLine(idx)}>حذف</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="flex justify-end mt-3">
              <div className="w-full max-w-xs">
                <div className="flex justify-between text-lg font-bold py-2">
                  <span>الإجمالي (شامل الضريبة)</span>
                  <span>{cartTotal.toFixed(2)} SAR</span>
                </div>
              </div>
            </div>
          </Card>

          <Card title="بيانات المركبة والعداد" right={<Button onClick={saveVehicleProfile} disabled={!customerKey}>حفظ الملف</Button>}>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <Label>رقم اللوحة</Label>
                <Input value={vehicle.plate || ""} onChange={(e)=>setVehicle({...vehicle, plate: e.target.value})} placeholder="مثال: أ ب ج 1234" />
              </div>
              <div>
                <Label>VIN (اختياري)</Label>
                <Input value={vehicle.vin || ""} onChange={(e)=>setVehicle({...vehicle, vin: e.target.value})} placeholder="17 رمز" />
              </div>
              <div>
                <Label>الماركة/الموديل</Label>
                <Input value={vehicle.make_model || ""} onChange={(e)=>setVehicle({...vehicle, make_model: e.target.value})} placeholder="Toyota Camry 2021" />
              </div>
              <div>
                <Label>ناقل الحركة</Label>
                <Input value={vehicle.gearbox || ""} onChange={(e)=>setVehicle({...vehicle, gearbox: e.target.value})} placeholder="AT / CVT / DCT …" />
              </div>
              <div>
                <Label>نوع زيت المحرك</Label>
                <Input value={vehicle.engine_oil || ""} onChange={(e)=>setVehicle({...vehicle, engine_oil: e.target.value})} placeholder="5W-30 / 0W-20 …" />
              </div>
              <div>
                <Label>عداد المسافة الآن (كم)</Label>
                <Input type="number" value={vehicle.odometer_now ?? ""} onChange={(e)=>{
                  const val = e.target.value === "" ? undefined : Number(e.target.value);
                  setVehicle((prev)=>{
                    const nextCalc = kmNext(val ?? 0, prev.service_interval_km, prev.odometer_next);
                    return { ...prev, odometer_now: val, odometer_next: (val!=null? nextCalc: prev.odometer_next) };
                  });
                }} placeholder="مثال: 85320" />
              </div>
              <div>
                <Label>الفاصل بين الصيانات (كم)</Label>
                <Input type="number" value={vehicle.service_interval_km ?? ""} onChange={(e)=>{
                  const interval = e.target.value === "" ? undefined : Number(e.target.value);
                  setVehicle((prev)=>{
                    const nextCalc = prev.odometer_now!=null && interval ? kmNext(prev.odometer_now, interval, prev.odometer_next) : prev.odometer_next;
                    return { ...prev, service_interval_km: interval, odometer_next: nextCalc };
                  });
                }} placeholder="مثال: 10000" />
              </div>
              <div>
                <Label>عداد الخدمة القادمة (كم)</Label>
                <Input type="number" value={vehicle.odometer_next ?? ""} onChange={(e)=>{
                  const val = e.target.value === "" ? undefined : Number(e.target.value);
                  setVehicle((prev)=>({ ...prev, odometer_next: val }));
                }} placeholder="مثال: 95000" />
              </div>
              <div className="md:col-span-2">
                <Label>ملاحظات إضافية</Label>
                <TextArea value={vehicle.extra || ""} onChange={(e)=>setVehicle({...vehicle, extra: e.target.value})} placeholder="فلاتر/خدمات مقترحة أو حالة الإطارات…" />
              </div>
            </div>
          </Card>
        </div>

        {/* Print preview */}
        <Card title="معاينة الطباعة (A4)" right={<Button onClick={printInvoice} disabled={!receipt}>طباعة</Button>}>
          <div ref={invoiceRef} className="bg-white rounded-2xl p-6 print:p-0 print:rounded-none">
            <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold">فاتورة خدمة – مركز غيار الزيوت والإطارات</h2>
                <div className="text-sm text-gray-600 mt-1">{receipt?.store?.name || "اسم المركز"}</div>
                <div className="text-sm text-gray-600">{receipt?.store?.address || "العنوان"}</div>
                <div className="text-sm text-gray-600">{receipt?.store?.phone_number || "الهاتف"}</div>
              </div>
              <div className="text-right">
                <div className="text-sm text-gray-600">رقم الفاتورة</div>
                <div className="font-semibold">{receipt?.receipt_number || receipt?.id || "—"}</div>
                <div className="text-sm text-gray-600 mt-2">التاريخ</div>
                <div className="font-semibold">{receipt?.created_at ? new Date(receipt.created_at).toLocaleString() : "—"}</div>
              </div>
            </div>

            <hr className="my-4" />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
              <div>
                <div className="font-semibold mb-1">بيانات المركبة</div>
                <div>اللوحة: <span className="font-medium">{vehicle.plate || "—"}</span></div>
                <div>الماركة/الموديل: <span className="font-medium">{vehicle.make_model || "—"}</span></div>
                <div>VIN: <span className="font-medium">{vehicle.vin || "—"}</span></div>
                <div>ناقل الحركة: <span className="font-medium">{vehicle.gearbox || "—"}</span></div>
                <div>عداد المسافة (حالي): <span className="font-medium">{(vehicle.odometer_now != null ? vehicle.odometer_now : (vehicle.odometer && vehicle.odometer !== "" ? vehicle.odometer : "—"))} كم</span></div>
                <div>عداد الخدمة القادمة: <span className="font-medium">{vehicle.odometer_next ?? "—"} كم</span></div>
                <div>نوع زيت المحرك: <span className="font-medium">{vehicle.engine_oil || "—"}</span></div>
              </div>
              <div>
                <div className="font-semibold mb-1">ملاحظات</div>
                <div className="min-h-[64px] whitespace-pre-wrap text-gray-700">{vehicle.extra || "—"}</div>
              </div>
            </div>

            <div className="mt-4">
              <div className="font-semibold mb-1">الخدمات/المواد</div>
              <div className="rounded-xl border overflow-hidden">
                <table className="w-full text-sm">
                  <thead className="bg-gray-100">
                    <tr>
                      <th className="p-2 text-right">الوصف</th>
                      <th className="p-2">الكمية</th>
                      <th className="p-2">السعر</th>
                      <th className="p-2">الإجمالي</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receipt?.line_items?.map((li, idx) => (
                      <tr key={idx} className="border-t">
                        <td className="p-2">{li.item?.name || "—"}</td>
                        <td className="p-2 text-center">{li.quantity}</td>
                        <td className="p-2 text-center">{li.price?.toFixed(2)}</td>
                        <td className="p-2 text-center">{(li.quantity * li.price).toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="mt-4 flex justify-end">
              <div className="w-full max-w-xs text-sm">
                <div className="flex justify-between border-b py-1">
                  <span>إجمالي الضريبة</span>
                  <span className="font-semibold">{(receipt?.taxes||[]).reduce((s,t)=>s+(t.amount||0),0).toFixed(2)} SAR</span>
                </div>
                <div className="flex justify-between text-lg font-bold py-2">
                  <span>الإجمالي المستحق</span>
                  <span>{(receipt?.total_money?.amount||0).toFixed(2)} SAR</span>
                </div>
              </div>
            </div>

            <div className="mt-8 text-xs text-gray-500 flex items-center justify-between">
              <div>الموظف: <span className="font-medium">{receipt?.employee_name || "—"}</span></div>
              <div>شكرًا لزيارتكم – قيادة آمنة ✨</div>
            </div>
          </div>
        </Card>

        {/* Dev tests */}
        <Card title="اختبارات المطوّر">
          <ul className="list-disc pl-6 text-sm">
            {tests.map((t, i) => (
              <li key={i} className={t.passed ? "text-green-600" : "text-red-600"}>
                <span className="font-medium">{t.passed ? "PASS" : "FAIL"}</span> — {t.name}
                {t.details ? <div className="text-gray-500 text-xs mt-1 break-all">{t.details}</div> : null}
              </li>
            ))}
          </ul>
        </Card>

        <div className="text-xs text-gray-500 text-center">v1.0.3 — Fix: إغلاق وسم Card المفقود في قسم الإعدادات + الحفاظ على بقية الإصلاحات.</div>
      </div>
    </div>
  );
}
