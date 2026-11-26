/* Dyno Test Smart Gauge — phone web app (Web Bluetooth: Chrome on Android, Bluefy on iOS)
 *
 * BLE protocol (must match src/ble.h in the firmware):
 *   service d7a50001-9c3b-4d6e-8f21-5a7c0e4b1d10
 *   ...0002 INFO read   JSON {"fw","n","shift","red","ect","hz","wb"}
 *   ...0003 LIVE notify packets <= 20 B: [page<<6 | flags][seq] + int16 LE values, 9 per page,
 *                       channel order = CH below, scaled by 10^d, -32768 = no data, last value = pollHz*10
 *   ...0004 CMD  write  "DTCR" | "DTCC" | "PEAK"
 *   ...0005 DTC  read   JSON {"b","ok","cl","age","c":[[major,minor,past]...]}; notify = "changed, read again"
 */
'use strict';
const APP_VER = '1.0.1';
const UUID = s => `d7a5000${s}-9c3b-4d6e-8f21-5a7c0e4b1d10`;
const SVC = UUID(1), C_INFO = UUID(2), C_LIVE = UUID(3), C_CMD = UUID(4), C_DTC = UUID(5);
const PER_PAGE = 9, HZ = 10, HMAX = 300 * HZ;            // phone keeps 5 minutes

// channel table: same order as CHANNELS[] in src/ui.cpp
const CH = [
  {k:'rpm',   n:'RPM',    u:'rpm',   th:'รอบเครื่อง',      min:0,   max:12000, lo:null, hi:9500, d:0},
  {k:'tps',   n:'TPS',    u:'%',     th:'ลิ้นเร่ง',         min:0,   max:100,   lo:null, hi:null, d:1},
  {k:'tpsv',  n:'TPS V',  u:'V',     th:'โวลต์ลิ้นเร่ง',    min:0,   max:5,     lo:null, hi:null, d:2},
  {k:'afr',   n:'AFR',    u:'',      th:'ส่วนผสม (ECU)',    min:10,  max:20,    lo:11.5, hi:16,   d:1},
  {k:'o2v',   n:'O2',     u:'V',     th:'ออกซิเจน',        min:0,   max:1,     lo:null, hi:null, d:2},
  {k:'ect',   n:'W.TEMP', u:'°C',    th:'อุณหภูมิน้ำ',      min:0,   max:130,   lo:null, hi:105,  d:0},
  {k:'iat',   n:'IAT',    u:'°C',    th:'อุณหภูมิอากาศ',    min:0,   max:80,    lo:null, hi:null, d:0},
  {k:'map',   n:'MAP',    u:'kPa',   th:'แรงดันท่อไอดี',    min:0,   max:110,   lo:null, hi:null, d:0},
  {k:'baro',  n:'BARO',   u:'kPa',   th:'ความกดอากาศ',     min:60,  max:110,   lo:null, hi:null, d:0},
  {k:'batt',  n:'BATT',   u:'V',     th:'แบตเตอรี่',        min:9,   max:16,    lo:11.5, hi:15.2, d:1},
  {k:'inj',   n:'INJECT', u:'ms',    th:'หัวฉีด',           min:0,   max:20,    lo:null, hi:null, d:2},
  {k:'ign',   n:'IGNITI', u:'°BTDC', th:'องศาจุดระเบิด',    min:-10, max:60,    lo:null, hi:null, d:1},
  {k:'isc',   n:'ISC',    u:'step',  th:'วาล์วเดินเบา',     min:0,   max:255,   lo:null, hi:null, d:0},
  {k:'trim',  n:'TRIM',   u:'%',     th:'ชดเชยน้ำมัน',      min:-25, max:25,    lo:null, hi:null, d:1},
  {k:'mode',  n:'MODE',   u:'',      th:'โหมดขับขี่',       min:0,   max:4,     lo:null, hi:null, d:0},
  {k:'wbafr', n:'WB AFR', u:'',      th:'AFR ไวด์แบนด์',    min:10,  max:20,    lo:11.5, hi:16,   d:1},
  {k:'lambda',n:'LAMBDA', u:'λ',     th:'แลมบ์ดา',          min:0.6, max:1.4,   lo:0.78, hi:1.09, d:2},
];
const CI = Object.fromEntries(CH.map((c, i) => [c.k, i]));
const TRC = ['#18f318', '#ffb428', '#3aa8ff', '#ff5ab4'];
// Honda DTC descriptions (generated from DTC_DB[] in src/honda.cpp)
const DTC_TEXT = {'1-1':'MAP sensor voltage low','1-2':'MAP sensor voltage high','2-1':'MAP sensor performance','6-1':'Baro sensor voltage low','6-2':'Baro sensor voltage high','7-1':'ECT sensor voltage low','7-2':'ECT sensor voltage high','8-1':'TP sensor voltage low','8-2':'TP sensor voltage high','9-1':'IAT sensor voltage low','9-2':'IAT sensor voltage high','10-1':'MAP circuit - pressure low','10-2':'MAP circuit - pressure high','11-1':'Vehicle speed sensor no signal','12-1':'Injector #1 circuit','13-1':'Injector #2 circuit','14-1':'Injector #3 circuit','15-1':'Injector #4 circuit','16-1':'Secondary injector #1','17-1':'Secondary injector #2','18-1':'CMP sensor no signal','19-1':'CKP / ignition pulse no signal','21-1':'O2 sensor 1 voltage low','21-2':'O2 sensor 1 voltage high','22-1':'O2 sensor 2 voltage low','22-2':'O2 sensor 2 voltage high','23-1':'O2 sensor 1 heater','24-1':'O2 sensor 2 heater','25-1':'Knock sensor circuit','25-2':'Knock sensor circuit','25-3':'Knock sensor circuit','29-1':'IACV circuit','33-2':'ECM EEPROM error','34-1':'ECV pot voltage low','34-2':'ECV pot voltage high','35-1':'EGCA control system','36-1':'A/F sensor','38-1':'A/F sensor heater','41-1':'Gear drum angle voltage low','41-2':'Gear drum angle voltage high','42-1':'TCP circuit voltage low','42-2':'TCP circuit voltage high','43-1':'TCP sensor performance','44-1':'Oil temp sensor voltage low','44-2':'Oil temp sensor voltage high','45-1':'TCP sensor system','46-1':'MST switch circuit','47-1':'Engine overheat (ECT high)','48-1':'Secondary injector #3','49-1':'Secondary injector #4','51-1':'HESD solenoid','52-1':'CKP sensor voltage low','52-2':'CKP sensor voltage high','53-1':'CKP sensor signal','54-1':'Bank angle sensor voltage low','54-2':'Bank angle sensor voltage high','56-1':'Knock sensor IC','57-1':'ECT sensor circuit','66-1':'Rear wheel speed no signal','67-1':'Front wheel speed no signal','71-1':'TP1 sensor voltage low','71-2':'TP1 sensor voltage high','72-1':'TP2 sensor voltage low','72-2':'TP2 sensor voltage high','73-1':'TP1/TP2 correlation','73-2':'TP1/TP2 short circuit','74-1':'APS1 voltage low','74-2':'APS1 voltage high','75-1':'APS2 voltage low','75-2':'APS2 voltage high','76-1':'APS1/APS2 correlation','77-1':'TBW return spring','78-1':'TBW motor','79-1':'TBW control mismatch','82-1':'FISV / IACV solenoid','83-1':'EOP sensor voltage low','83-2':'EOP sensor voltage high','84-1':'ECU internal CPU','85-1':'TBW relay stuck ON','85-2':'TBW relay stuck OFF','86-1':'Meter communication (TxD/RxD)','87-1':'EOP sensor','88-1':'EVAP purge solenoid','89-1':'PAIR solenoid','91-1':'Ignition coil #1','92-1':'Ignition coil #2','93-1':'Ignition coil #3','94-1':'Ignition coil #4','99-1':'IMU sensor circuit','103-1':'CAN bus communication','103-2':'CAN bus communication','103-3':'CAN bus communication','103-4':'CAN bus communication','105-1':'Meter communication','105-2':'Meter communication','107-1':'Shift stroke sensor voltage low','107-2':'Shift stroke sensor voltage high','108-1':'Shift spindle switch voltage low','108-2':'Shift spindle switch voltage high','113-1':'Clutch switch voltage low','149-1':'ECU system / internal comm error'};

// ---------------------------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------------------------
const S = {
  info: {fw: '', n: CH.length, shift: 8500, red: 10000, ect: 105, hz: HZ, wb: 'on'},
  cur: CH.map(() => NaN), flags: 0, pollHz: 0, lastRx: 0, frames: 0, fps: 0,
  peak: NaN, dev: null, chars: null, connected: false, lost: false, userDisc: false, demo: false,
  dtc: null, dirty: true, paused: false, viewEnd: 0, cursor: 0, page: 'pgDash',
};
const hist = CH.map(() => new Float32Array(HMAX).fill(NaN));
const histT = new Float64Array(HMAX);
let hHead = 0, hCount = 0;
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem('dt.' + k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('dt.' + k, JSON.stringify(v)); } catch {} },
};
let tiles = store.get('tiles', [CI.wbafr, CI.tps, CI.ect, CI.batt, CI.ign, CI.inj]);
let traces = store.get('traces', [CI.rpm, CI.tps, CI.wbafr, CI.ect]);
let winS = store.get('win', 30);

const $ = id => document.getElementById(id);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

function fmt(c, v) {
  if (v == null || isNaN(v)) return '--';
  if (CH[c].k === 'mode') return v <= 0 ? '-' : 'M' + Math.round(v);
  return v.toFixed(CH[c].d);
}
function warn(c, v) {
  const d = CH[c];
  if (isNaN(v)) return 0;
  if (d.k === 'ect' && v >= S.info.ect) return 2;
  if (d.k === 'rpm') return v >= S.info.shift ? 2 : 0;
  if (d.hi != null && v >= d.hi) return 1;
  if (d.lo != null && v <= d.lo) return 1;
  return 0;
}
function toast(msg, ms = 1800) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => t.hidden = true, ms);
}

// ---------------------------------------------------------------------------------------------
// incoming data: LIVE packets -> frames -> history
// ---------------------------------------------------------------------------------------------
let asm = {seq: -1, vals: null, got: 0};
function onLivePacket(dv) {
  if (dv.byteLength < 2) return;
  const b0 = dv.getUint8(0), page = b0 >> 6, flags = b0 & 0x3f, seq = dv.getUint8(1);
  const n = S.info.n, total = n + 1, pages = Math.ceil(total / PER_PAGE);
  if (seq !== asm.seq) asm = {seq, vals: new Array(total).fill(NaN), got: 0};
  const cnt = (dv.byteLength - 2) >> 1;
  for (let k = 0; k < cnt; k++) {
    const i = page * PER_PAGE + k;
    if (i >= total) break;
    const r = dv.getInt16(2 + k * 2, true);
    asm.vals[i] = r === -32768 ? NaN : r;
  }
  asm.got |= 1 << page;
  if (asm.got !== (1 << pages) - 1) return;
  const vals = CH.map((c, i) => i < n ? asm.vals[i] / Math.pow(10, c.d) : NaN);
  S.pollHz = asm.vals[n] / 10;
  S.flags = flags;
  asm.got = 0;
  pushFrame(vals);
}
function pushFrame(vals) {
  S.cur = vals; S.lastRx = performance.now(); S.frames++;
  for (let c = 0; c < CH.length; c++) hist[c][hHead] = vals[c];
  histT[hHead] = Date.now();
  hHead = (hHead + 1) % HMAX;
  if (hCount < HMAX) hCount++;
  if (!isNaN(vals[CI.rpm])) S.peak = isNaN(S.peak) ? vals[CI.rpm] : Math.max(S.peak, vals[CI.rpm]);
  S.dirty = true;
}
// sample `back` steps before the newest (0 = newest) as of the frozen view end
function histAt(c, back, end = hHead) {
  if (back < 0 || back >= hCount) return NaN;
  return hist[c][(end - 1 - back + 2 * HMAX) % HMAX];
}
setInterval(() => { S.fps = S.frames; S.frames = 0; }, 1000);

// ---------------------------------------------------------------------------------------------
// Bluetooth
// ---------------------------------------------------------------------------------------------
const enc = new TextEncoder(), dec = new TextDecoder();
// every way the connect button can fail gets a visible Thai explanation
function connErr(e) {
  const n = (e && e.name) || '', m = (e && e.message) || String(e);
  if (n === 'NotFoundError') {
    if (/cancel/i.test(m)) return 'ยกเลิกการเลือกอุปกรณ์ — กด "เชื่อมต่อเกจ" แล้วเลือก DynoTest-Gauge';
    return 'ไม่พบเกจ — เช็คว่าเกจเปิดอยู่ บลูทูธโทรศัพท์เปิดอยู่ และอยู่ใกล้เกจ<br>Android: เปิด Location (ตำแหน่ง) ด้วย';
  }
  if (n === 'NotAllowedError' || n === 'SecurityError')
    return 'เบราว์เซอร์ไม่อนุญาตบลูทูธ<br>Android: ตั้งค่า > แอป > Chrome > สิทธิ์ > อนุญาต "อุปกรณ์ใกล้เคียง" และ "ตำแหน่ง"<br>iPhone: ตั้งค่า > Bluefy > เปิด Bluetooth';
  if (n === 'NetworkError') return 'เชื่อมต่อเกจไม่สำเร็จ — ลองอีกครั้ง หรือปิด/เปิดเกจใหม่';
  return 'เชื่อมต่อไม่สำเร็จ: ' + n + ' ' + m;
}
async function connect() {
  if (!window.isSecureContext) {
    $('connMsg').innerHTML = 'ต้องเปิดผ่าน https:// เท่านั้น บลูทูธจึงจะทำงาน';
    return;
  }
  if (!navigator.bluetooth) {
    $('connMsg').innerHTML = /iPhone|iPad|iPod/.test(navigator.userAgent)
      ? 'Safari / Chrome บน iPhone ใช้บลูทูธไม่ได้<br>ให้เปิดลิงก์นี้ในแอป <b>Bluefy</b>'
      : 'เบราว์เซอร์นี้ใช้บลูทูธไม่ได้ — Android ให้เปิดใน <b>Chrome</b>';
    return;
  }
  try {
    if (navigator.bluetooth.getAvailability && !(await navigator.bluetooth.getAvailability())) {
      $('connMsg').innerHTML = 'บลูทูธของโทรศัพท์ปิดอยู่ หรือเครื่องนี้ไม่มีบลูทูธ — เปิดบลูทูธแล้วลองใหม่';
      return;
    }
  } catch {}
  setBusy(true);
  try {
    const dev = await navigator.bluetooth.requestDevice({
      filters: [{services: [SVC]}, {namePrefix: 'DynoTest'}], optionalServices: [SVC]});
    S.dev = dev; S.userDisc = false;
    dev.addEventListener('gattserverdisconnected', onDisconnected);
    await attach();
    store.set('lastDev', {name: dev.name || 'DynoTest-Gauge', t: Date.now()});
    stopDemo();
    showMain();
    toast('เชื่อมต่อแล้ว');
  } catch (e) {
    console.warn('connect', e);
    setBusy(false);
    $('connMsg').innerHTML = connErr(e);
    return;
  }
  setBusy(false);
}
async function attach() {
  const gatt = await S.dev.gatt.connect();
  const svc = await gatt.getPrimaryService(SVC);
  const ch = {};
  for (const [k, u] of [['info', C_INFO], ['live', C_LIVE], ['cmd', C_CMD], ['dtc', C_DTC]]) ch[k] = await svc.getCharacteristic(u);
  S.chars = ch;
  try { S.info = Object.assign(S.info, JSON.parse(dec.decode(await ch.info.readValue()))); } catch (e) { console.warn('info', e); }
  if (S.info.n !== CH.length) toast(`เฟิร์มแวร์ส่ง ${S.info.n} ค่า แอปรู้จัก ${CH.length} ค่า — ควรอัปเดต`, 4000);
  ch.live.addEventListener('characteristicvaluechanged', e => onLivePacket(e.target.value));
  await ch.live.startNotifications();
  ch.dtc.addEventListener('characteristicvaluechanged', () => readDtc());
  await ch.dtc.startNotifications();
  await readDtc();
  S.connected = true; S.lost = false; S.dirty = true;
  buildScale();
}
async function onDisconnected() {
  S.connected = false; S.dirty = true;
  if (S.userDisc) return;
  S.lost = true;
  for (let i = 0; i < 20 && !S.userDisc && !S.connected; i++) {      // ~40 s of retries
    await new Promise(r => setTimeout(r, 2000));
    try { await attach(); toast('เชื่อมต่อกลับมาแล้ว'); return; } catch {}
  }
}
async function sendCmd(c) {
  if (S.demo) return demoCmd(c);
  if (!S.chars || !S.connected) return toast('ยังไม่ได้เชื่อมต่อ');
  try { await (S.chars.cmd.writeValueWithResponse ? S.chars.cmd.writeValueWithResponse(enc.encode(c)) : S.chars.cmd.writeValue(enc.encode(c))); }
  catch (e) { toast('ส่งคำสั่งไม่สำเร็จ'); }
}
async function readDtc() {
  if (S.demo || !S.chars) return;
  try { S.dtc = JSON.parse(dec.decode(await S.chars.dtc.readValue())); renderDtc(); } catch (e) { console.warn('dtc', e); }
}
function disconnect() {
  S.userDisc = true;
  if (S.demo) stopDemo();
  else if (S.dev && S.dev.gatt.connected) S.dev.gatt.disconnect();
  S.connected = false;
  showConnect();
}
function setBusy(b) { $('btnConnect').disabled = b; $('btRing').classList.toggle('busy', b); $('connMsg').textContent = b ? 'กำลังค้นหาเกจ...' : ''; }

// ---------------------------------------------------------------------------------------------
// DEMO: synthesises frames, encodes them exactly like the firmware and feeds the same decoder
// ---------------------------------------------------------------------------------------------
let demoTimer = null, demoSeq = 0, demoT0 = 0, demoDtc = {b: 0, ok: 1, cl: 0, age: 4, c: [[7, 1, 0], [21, 1, 0], [12, 1, 1]]};
function demoValues(t) {
  let rpm = 1450 + Math.sin(t * 9) * 30, tps = 0;
  const u = t % 11;                                  // a pull every 11 s
  if (u > 2 && u < 9.5) {
    const k = u - 2;
    rpm = k < 6 ? 1500 + 8200 * Math.pow(k / 6, 0.85) - (Math.abs(k - 3.2) < 0.25 ? 1400 * (1 - Math.abs(k - 3.2) / 0.25) : 0)
                : 9700 - 8200 * Math.pow(Math.min(1, (k - 6) / 1.5), 0.6);
    tps = k < 6 ? Math.min(100, k * 120) : Math.max(0, 100 - (k - 6) * 250);
  }
  const wb = tps > 20 ? 12.6 + Math.sin(t * 5) * 0.25 : 14.6 + Math.sin(t * 7) * 0.35;
  const v = {rpm, tps, tpsv: 0.5 + tps * 0.038, afr: wb + 0.3, o2v: tps > 20 ? 0.82 : 0.45 + Math.sin(t * 6) * 0.3,
    ect: 84 + (t % 600) / 200, iat: 36 + tps / 40, map: 30 + tps * 0.7, baro: 101, batt: 14.1 + Math.sin(t * 2) * 0.08,
    inj: 1.9 + tps / 18, ign: 8 + rpm / 400, isc: 42, trim: -2 + Math.sin(t) * 2, mode: 2, wbafr: wb, lambda: wb / 14.65};
  return CH.map(c => v[c.k]);
}
function demoTick() {
  const t = (performance.now() - demoT0) / 1000, vals = demoValues(t);
  const n = CH.length, all = vals.map((v, i) => isNaN(v) ? -32768 : Math.round(v * Math.pow(10, CH[i].d)));
  all.push(142);                                     // pollHz 14.2
  const flags = 1 | 2 | (vals[CI.rpm] >= S.info.shift ? 4 : 0);
  demoSeq = (demoSeq + 1) & 255;
  for (let p = 0; p * PER_PAGE < n + 1; p++) {
    const part = all.slice(p * PER_PAGE, (p + 1) * PER_PAGE), buf = new DataView(new ArrayBuffer(2 + part.length * 2));
    buf.setUint8(0, (p << 6) | flags); buf.setUint8(1, demoSeq);
    part.forEach((r, k) => buf.setInt16(2 + k * 2, r, true));
    onLivePacket(buf);
  }
}
function startDemo() {
  S.demo = true; S.connected = true; S.lost = false; S.userDisc = false;
  S.info = {fw: 'DEMO', n: CH.length, shift: 8500, red: 10000, ect: 105, hz: HZ, wb: 'on'};
  demoT0 = performance.now(); demoTimer = setInterval(demoTick, 1000 / HZ);
  S.dtc = demoDtc; renderDtc(); buildScale();
  showMain(); toast('DEMO MODE — ข้อมูลจำลอง');
}
function stopDemo() { if (demoTimer) clearInterval(demoTimer); demoTimer = null; S.demo = false; }
function demoCmd(c) {
  if (c === 'DTCR') { S.dtc = {...demoDtc, b: 1}; renderDtc(); setTimeout(() => { S.dtc = {...demoDtc, b: 0, age: 0}; renderDtc(); }, 1500); }
  if (c === 'DTCC') { S.dtc = {b: 0, ok: 1, cl: 1, age: 0, c: []}; renderDtc(); }
}

// ---------------------------------------------------------------------------------------------
// screens / tabs
// ---------------------------------------------------------------------------------------------
const PAGES = {pgDash: ['DASH', 'หน้าหลัก'], pgGraph: ['GRAPH', 'บันทึกกราฟ'], pgDtc: ['DTC', 'จัดการโค้ด'], pgSetup: ['SETUP', 'ตั้งค่า']};
function showMain() { $('scrConnect').classList.remove('on'); $('scrMain').classList.add('on'); S.dirty = true; }
function showConnect() {
  $('scrMain').classList.remove('on'); $('scrConnect').classList.add('on');
  const last = store.get('lastDev', null);
  $('lastDev').hidden = !last;
  if (last) { $('lastDevName').textContent = last.name; $('lastDevWhen').textContent = 'เชื่อมล่าสุด ' + ago(last.t); }
}
function ago(t) {
  const s = (Date.now() - t) / 1000;
  return s < 60 ? 'เมื่อสักครู่' : s < 3600 ? Math.round(s / 60) + ' นาทีที่แล้ว' : s < 86400 ? Math.round(s / 3600) + ' ชั่วโมงที่แล้ว' : Math.round(s / 86400) + ' วันที่แล้ว';
}
function setPage(id) {
  S.page = id;
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('on', p.id === id));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.pg === id));
  $('pgTitle').textContent = PAGES[id][0]; $('pgThai').textContent = PAGES[id][1];
  if (id === 'pgGraph') sizeCanvas();
  if (id === 'pgSetup') renderSetup();
  S.dirty = true;
}

// ---------------------------------------------------------------------------------------------
// DASH
// ---------------------------------------------------------------------------------------------
const shiftEls = [], ledEls = [], tileEls = [];
function buildDash() {
  const sh = $('shift'); sh.innerHTML = '';
  for (let i = 0; i < 15; i++) shiftEls.push(sh.appendChild(el('b')));
  const lb = $('ledbar'); lb.innerHTML = '';
  for (let i = 0; i < 40; i++) { const b = el('b'); b.style.height = (6 + 18 * (i + 0.5) / 40) + 'px'; ledEls.push(lb.appendChild(b)); }
  buildScale(); buildTiles();
}
function buildScale() {
  const steps = Math.ceil(S.info.red / 1000), sc = $('scale'); sc.innerHTML = '';
  for (let k = 0; k <= steps; k++) {
    if (steps > 12 && k % 2) continue;
    sc.appendChild(el('span', k * 1000 >= S.info.shift ? 'r' : '', String(k)));
  }
}
function buildTiles() {
  const g = $('tiles'); g.innerHTML = ''; tileEls.length = 0;
  tiles.forEach((c, i) => {
    const d = CH[c], t = el('div', 'card tile');
    t.innerHTML = `<div class="spine"></div><div class="hd"><span class="lab">${d.n}</span><span class="unit">${d.u}</span></div>
      <div class="bd"><span class="thai">${d.th}<br><span class="sub2"></span></span><span class="num">--</span></div>
      <svg viewBox="0 0 150 34" preserveAspectRatio="none"><polyline fill="none" stroke-width="1.6" opacity=".9"/></svg>`;
    t.onclick = () => openPicker('tile', i);
    g.appendChild(t);
    tileEls.push({t, num: t.querySelector('.num'), sub: t.querySelector('.sub2'), pl: t.querySelector('polyline'), c});
  });
}
const LED_GREEN = i => `hsl(120,85%,${28 + 32 * i / 40}%)`;
function renderDash() {
  const rpm = S.cur[CI.rpm], live = !isNaN(rpm), red = Math.ceil(S.info.red / 1000) * 1000, shiftR = S.info.shift;
  const over = live && rpm >= shiftR, flash = over && Math.floor(performance.now() / 90) % 2;
  // shift lights
  const f = live ? (rpm - (shiftR - 3500)) / 3500 : 0, lit = Math.max(0, Math.min(15, Math.ceil(f * 15)));
  shiftEls.forEach((b, i) => {
    const col = i < 8 ? '#18f318' : i < 12 ? '#ffb428' : '#ff3a22';
    const on = over ? flash : i < lit, c = over ? '#3aa8ff' : col;
    b.style.background = on ? c : c + '22'; b.style.boxShadow = on ? `0 0 6px ${c}` : 'none';
  });
  // big number + LED bar
  const big = $('rpmBig'); big.textContent = live ? Math.round(rpm) : '----'; big.classList.toggle('shiftOn', over);
  const n = 40, litN = live ? Math.round(rpm / red * n) : 0, redFrom = Math.floor(shiftR / red * n), ambFrom = Math.floor((shiftR - 1500) / red * n);
  ledEls.forEach((b, i) => {
    const on = i < litN;
    const c = on ? (i >= redFrom ? '#ff3a22' : i >= ambFrom ? '#ffb428' : i === litN - 1 ? '#ffffff' : LED_GREEN(i))
                 : (i >= redFrom ? '#3c0d08' : i >= ambFrom ? '#3e2a06' : '#10261a');
    b.style.background = c; b.style.boxShadow = on ? `0 0 4px ${c}` : 'none';
  });
  $('shiftV').textContent = shiftR; $('peakV').textContent = isNaN(S.peak) ? '--' : Math.round(S.peak);
  // tiles
  for (const te of tileEls) {
    const v = S.cur[te.c], w = warn(te.c, v);
    te.num.textContent = fmt(te.c, v);
    te.t.classList.toggle('w1', w === 1); te.t.classList.toggle('w2', w === 2);
    te.sub.textContent = CH[te.c].k === 'wbafr' && !isNaN(S.cur[CI.lambda]) ? 'λ ' + S.cur[CI.lambda].toFixed(2) : '';
  }
}
function renderSparks() {                            // 30 s mini trend per tile, 75 points
  const N = Math.min(hCount, 30 * HZ);
  for (const te of tileEls) {
    if (N < 2) { te.pl.setAttribute('points', ''); continue; }
    const pts = [], step = Math.max(1, Math.floor(N / 75));
    let mn = Infinity, mx = -Infinity;
    for (let b = 0; b < N; b++) { const v = histAt(te.c, b); if (!isNaN(v)) { mn = Math.min(mn, v); mx = Math.max(mx, v); } }
    if (mn > mx) { te.pl.setAttribute('points', ''); continue; }
    const span = Math.max(mx - mn, (CH[te.c].max - CH[te.c].min) * 0.04);
    for (let b = N - 1; b >= 0; b -= step) {
      const v = histAt(te.c, b); if (isNaN(v)) continue;
      pts.push(((N - 1 - b) / (N - 1) * 150).toFixed(1) + ',' + (2 + 30 * (1 - (v - mn) / span)).toFixed(1));
    }
    const w = warn(te.c, S.cur[te.c]);
    te.pl.setAttribute('stroke', w === 2 ? '#ff3a22' : w === 1 ? '#ffb428' : '#18f318');
    te.pl.setAttribute('points', pts.join(' '));
  }
}

// ---------------------------------------------------------------------------------------------
// GRAPH (lanes)
// ---------------------------------------------------------------------------------------------
const cv = $('lanes'), cx = cv.getContext('2d');
let cvW = 0, cvH = 0;
function sizeCanvas() {
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  if (!r.width) return;
  cvW = r.width; cvH = r.height;
  cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  S.dirty = true;
}
window.addEventListener('resize', sizeCanvas);
function buildLegend() {
  const lg = $('legend'); lg.innerHTML = '';
  traces.forEach((c, i) => {
    const off = c < 0, d = el('div', 'card lg' + (off ? ' off' : ''));
    d.innerHTML = `<i style="background:${off ? '#2c4a36' : TRC[i]}"></i><span class="n" style="color:${TRC[i]}">${off ? 'OFF' : CH[c].n}</span><span class="v">${off ? '+' : '--'}</span>`;
    d.onclick = () => openPicker('trace', i);
    lg.appendChild(d);
  });
}
function renderLegend() {
  const vs = $('legend').querySelectorAll('.lg');
  traces.forEach((c, i) => {
    if (c < 0 || !vs[i]) return;
    const v = S.paused ? histAt(c, S.cursor, S.viewEnd) : S.cur[c];
    vs[i].querySelector('.v').textContent = fmt(c, v);
    vs[i].classList.toggle('paused', S.paused);
  });
}
function laneGeom() { return {x0: 8, pw: cvW - 64}; }
function drawLanes() {
  if (!cvW) sizeCanvas();
  const W = cvW, Hh = cvH, n = winS * HZ, end = S.paused ? S.viewEnd : hHead;
  cx.clearRect(0, 0, W, Hh);
  const act = traces.map((c, i) => [c, i]).filter(([c]) => c >= 0);
  if (!act.length) { cx.fillStyle = '#6a8472'; cx.font = "14px 'Leelawadee UI',sans-serif"; cx.textAlign = 'center'; cx.fillText('แตะชื่อเส้นด้านบนเพื่อเลือกค่า', W / 2, Hh / 2); return; }
  const {x0, pw} = laneGeom(), lh = Hh / act.length;
  const stepS = winS <= 10 ? 2 : winS <= 30 ? 5 : winS <= 60 ? 10 : 60;
  act.forEach(([c, ti], k) => {
    const ly = k * lh, py = ly + 8, ph = lh - 16;
    if (k) { cx.fillStyle = '#183a24'; cx.fillRect(4, Math.round(ly), W - 8, 1); }
    cx.fillStyle = '#183a24';
    for (let s = stepS; s < winS; s += stepS) { const gx = Math.round(x0 + pw - 1 - (pw - 1) * s / winS); for (let y = ly + 3; y < ly + lh - 2; y += 4) cx.fillRect(gx, y, 1, 1); }
    let mn = Infinity, mx = -Infinity;
    const avail = Math.min(n, hCount);
    for (let b = 0; b < avail; b++) { const v = histAt(c, b, end); if (!isNaN(v)) { if (v < mn) mn = v; if (v > mx) mx = v; } }
    cx.textAlign = 'center'; cx.font = "700 12px Rajdhani";
    if (mn > mx) { cx.fillStyle = '#6a8472'; cx.fillText('NO DATA', x0 + pw / 2, ly + lh / 2 + 4); return; }
    let lo = mn, hi = mx; const span = (CH[c].max - CH[c].min) * 0.04;
    if (hi - lo < span) { const m = (hi + lo) / 2; lo = m - span / 2; hi = m + span / 2; }
    const yOf = v => py + ph - (v - lo) / (hi - lo) * ph;
    cx.strokeStyle = TRC[ti]; cx.lineWidth = 2; cx.lineJoin = 'round'; cx.beginPath();
    let pen = false;
    const cols = Math.max(2, Math.floor(pw));
    for (let px = 0; px < cols; px++) {                  // min/max per pixel column (old -> new)
      const i0 = Math.floor(px * n / cols), i1 = Math.max(i0 + 1, Math.floor((px + 1) * n / cols));
      let cmin = Infinity, cmax = -Infinity, last = NaN;
      for (let i = i0; i < i1; i++) { const v = histAt(c, n - 1 - i, end); if (!isNaN(v)) { if (v < cmin) cmin = v; if (v > cmax) cmax = v; last = v; } }
      if (cmin > cmax) { pen = false; continue; }
      const X = x0 + px * pw / cols;
      if (!pen) { cx.moveTo(X, yOf(cmax)); pen = true; } else cx.lineTo(X, yOf(cmax));
      if (cmax !== cmin) cx.lineTo(X, yOf(cmin));
      cx.lineTo(X, yOf(last));
    }
    cx.stroke();
    const newest = histAt(c, 0, end);
    if (!S.paused && !isNaN(newest)) { cx.fillStyle = TRC[ti]; cx.beginPath(); cx.arc(x0 + pw, yOf(newest), 3.5, 0, 7); cx.fill(); }
    if (S.paused) {
      const v = histAt(c, S.cursor, end), X = x0 + (n - 1 - S.cursor) / (n - 1) * pw;
      if (!isNaN(v)) { cx.fillStyle = TRC[ti]; cx.beginPath(); cx.arc(X, yOf(v), 4.5, 0, 7); cx.fill(); cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(X, yOf(v), 1.8, 0, 7); cx.fill(); }
    }
    cx.textAlign = 'right'; cx.font = "600 15px Teko";
    const d1 = Math.min(CH[c].d, 1);
    cx.fillStyle = '#b9c9be'; cx.fillText('▲' + mx.toFixed(d1), W - 8, ly + 18);
    cx.fillStyle = '#6a8472'; cx.fillText('▼' + mn.toFixed(d1), W - 8, ly + lh - 8);
  });
  if (S.paused) {
    const X = x0 + (n - 1 - S.cursor) / (n - 1) * pw;
    cx.fillStyle = '#f4fcf6'; for (let y = 2; y < Hh - 2; y += 4) cx.fillRect(Math.round(X), y, 1, 2);
    const tag = S.cursor === 0 ? 'NOW' : '-' + (S.cursor / HZ).toFixed(1) + 's';
    cx.font = "700 13px Rajdhani"; const tw = cx.measureText(tag).width + 16, tx = Math.min(Math.max(X - tw / 2, 2), W - tw - 2);
    cx.fillStyle = '#f4fcf6'; cx.beginPath(); cx.roundRect ? cx.roundRect(tx, Hh - 24, tw, 18, 9) : cx.rect(tx, Hh - 24, tw, 18); cx.fill();
    cx.fillStyle = '#021'; cx.textAlign = 'center'; cx.fillText(tag, tx + tw / 2, Hh - 10);
  }
}
function cursorFromX(clientX) {
  const r = cv.getBoundingClientRect(), {x0, pw} = laneGeom(), n = winS * HZ;
  const px = Math.max(0, Math.min(pw, clientX - r.left - x0));
  S.cursor = Math.max(0, Math.min(hCount - 1, n - 1 - Math.round(px / pw * (n - 1))));
  S.dirty = true;
}
function setPaused(p) {
  S.paused = p; if (p) { S.viewEnd = hHead; S.cursor = 0; }
  const b = $('btnPause'); b.textContent = p ? '▶ RESUME' : '❚❚ PAUSE'; b.classList.toggle('paused', p);
  S.dirty = true;
}
cv.addEventListener('pointerdown', e => { if (!S.paused) setPaused(true); cv.setPointerCapture(e.pointerId); cursorFromX(e.clientX); });
cv.addEventListener('pointermove', e => { if (e.buttons && S.paused) cursorFromX(e.clientX); });

function exportCsv() {
  if (!hCount) return toast('ยังไม่มีข้อมูล');
  const rows = ['time,elapsed_s,' + CH.map(c => c.n.replace(/\s/g, '_') + (c.u ? `_${c.u.replace('°', 'deg')}` : '')).join(',')];
  const t0 = histT[(hHead - hCount + HMAX) % HMAX];
  for (let b = hCount - 1; b >= 0; b--) {
    const i = (hHead - 1 - b + 2 * HMAX) % HMAX, d = new Date(histT[i]);
    const ts = d.toLocaleTimeString('en-GB') + '.' + String(Math.floor(d.getMilliseconds() / 100));
    rows.push(ts + ',' + ((histT[i] - t0) / 1000).toFixed(1) + ',' + CH.map((c, k) => isNaN(hist[k][i]) ? '' : hist[k][i].toFixed(c.d)).join(','));
  }
  const name = 'dynotest_' + new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '') + '.csv';
  const blob = new Blob(['﻿' + rows.join('\r\n')], {type: 'text/csv'});
  const file = typeof File === 'function' ? new File([blob], name, {type: 'text/csv'}) : null;
  if (file && navigator.canShare && navigator.canShare({files: [file]})) {
    navigator.share({files: [file], title: name}).catch(() => {});
  } else {
    const a = el('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    toast('บันทึก ' + name);
  }
}

// ---------------------------------------------------------------------------------------------
// DTC
// ---------------------------------------------------------------------------------------------
let clearArm = 0;
function renderDtc() {
  const r = S.dtc, list = $('dtcList');
  const busy = r && r.b, have = r && r.age >= 0 && r.ok;
  const now = have ? r.c.filter(c => !c[2]).length : null, past = have ? r.c.filter(c => c[2]).length : null;
  $('dtcNow').textContent = now ?? '-'; $('dtcNow').style.color = now ? '#ff3a22' : '';
  $('dtcPast').textContent = past ?? '-';
  $('dtcAge').textContent = !r || r.age < 0 ? '--' : r.age < 60 ? r.age + 's' : Math.round(r.age / 60) + 'm';
  $('btnDtcRead').classList.toggle('busy', !!busy); $('btnDtcClear').classList.toggle('busy', !!busy);
  if (busy) list.innerHTML = '<div class="empty"><b>READING ECU ...</b>กำลังอ่านข้อมูลจากกล่อง</div>';
  else if (!r || r.age < 0) list.innerHTML = '<div class="empty"><b>TAP READ</b>กดอ่านโค้ดเพื่อตรวจกล่อง ECU</div>';
  else if (!r.ok) list.innerHTML = '<div class="empty"><b style="color:#ff3a22">ECU DID NOT ANSWER</b>กล่องไม่ตอบ เช็คสาย K-Line / เปิดกุญแจ</div>';
  else if (!r.c.length) list.innerHTML = `<div class="empty ok"><b>${r.cl ? 'CODES CLEARED' : 'NO FAULT CODES'}</b>ไม่พบโค้ดเสีย</div>`;
  else list.innerHTML = r.c.map(([a, b, p]) => `<div class="card code${p ? '' : ' now'}"><span class="c">${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}</span>
      <span class="d">${DTC_TEXT[a + '-' + b] || 'No description'}</span><span class="tag">${p ? 'PAST' : 'NOW'}</span></div>`).join('');
}
$('btnDtcRead').onclick = () => { if (S.dtc && S.dtc.b) return; sendCmd('DTCR'); };
$('btnDtcClear').onclick = () => {
  const b = $('btnDtcClear');
  if (S.dtc && S.dtc.b) return;
  if (Date.now() < clearArm) { clearArm = 0; b.classList.remove('armed'); b.textContent = 'ลบโค้ด'; sendCmd('DTCC'); return; }
  clearArm = Date.now() + 3000; b.classList.add('armed'); b.textContent = 'แตะอีกครั้งเพื่อลบ';
  setTimeout(() => { if (Date.now() >= clearArm) { b.classList.remove('armed'); b.textContent = 'ลบโค้ด'; } }, 3100);
};

// ---------------------------------------------------------------------------------------------
// SETUP
// ---------------------------------------------------------------------------------------------
function renderSetup() {
  const i = S.info, rows = [
    ['อุปกรณ์', S.demo ? 'DEMO' : (S.dev && S.dev.name) || '-'],
    ['เฟิร์มแวร์เกจ', i.fw || '-'],
    ['รับข้อมูล', S.connected ? S.fps + ' เฟรม/วินาที' : 'ไม่ได้เชื่อมต่อ'],
    ['ECU', S.flags & 1 ? 'LIVE • ' + S.pollHz.toFixed(1) + ' Hz' : 'ไม่มีสัญญาณ'],
    ['Wideband', i.wb === 'off' ? 'ปิด' : (S.flags & 2 ? 'OK' : 'ไม่มีสัญญาณ') + (i.wb === 'raw' ? ' (RAW)' : '')],
    ['SHIFT / REDLINE', i.shift + ' / ' + i.red],
    ['เก็บกราฟในโทรศัพท์', (hCount / HZ).toFixed(0) + ' / ' + HMAX / HZ + ' วินาที'],
  ];
  $('infoRows').innerHTML = rows.map(([a, b]) => `<div class="row"><span class="rl">${a}</span><span class="rv">${b}</span></div>`).join('');
}
let wakeLock = null;
async function setWake(on) {
  $('swWake').classList.toggle('on', on); store.set('wake', on);
  try {
    if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { if (on) toast('อุปกรณ์นี้ไม่รองรับการล็อกหน้าจอ'); }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && store.get('wake', false)) setWake(true); });
$('swWake').onclick = () => setWake(!$('swWake').classList.contains('on'));
$('btnPeak').onclick = () => { sendCmd('PEAK'); S.peak = NaN; S.dirty = true; toast('รีเซ็ต MIN / MAX แล้ว'); };
$('btnClearLog').onclick = () => { hCount = 0; hHead = 0; hist.forEach(h => h.fill(NaN)); setPaused(false); toast('ล้างข้อมูลกราฟแล้ว'); };
$('btnDisconnect').onclick = disconnect;

// ---------------------------------------------------------------------------------------------
// channel picker sheet
// ---------------------------------------------------------------------------------------------
let pick = null;
function openPicker(kind, idx) {
  pick = {kind, idx};
  $('sheetTitle').textContent = kind === 'tile' ? 'ช่องที่ ' + (idx + 1) : 'เส้นที่ ' + (idx + 1);
  const curSel = kind === 'tile' ? tiles[idx] : traces[idx], others = kind === 'tile' ? tiles : traces;
  const items = CH.map((d, c) => {
    const j = others.findIndex((o, k) => o === c && k !== idx);
    const badge = j < 0 ? '' : `<span class="badge" style="background:${kind === 'trace' ? TRC[j] : '#18f318'}">${j + 1}</span>`;
    return `<div class="opt${c === curSel ? ' on' : ''}" data-c="${c}"><div class="n"><span>${d.n}${badge}</span><em>${d.u}</em></div>
      <div class="t"><span>${d.th}</span><span class="live">${fmt(c, S.cur[c])}</span></div></div>`;
  });
  if (kind === 'trace') items.push(`<div class="opt off${curSel < 0 ? ' on' : ''}" data-c="-1"><div class="n"><span>OFF</span></div><div class="t">ปิดเส้นนี้</div></div>`);
  $('opts').innerHTML = items.join('');
  $('opts').querySelectorAll('.opt').forEach(o => o.onclick = () => choose(+o.dataset.c));
  $('sheet').hidden = false; $('sheetDim').hidden = false;
}
function closePicker() { $('sheet').hidden = true; $('sheetDim').hidden = true; pick = null; }
function choose(c) {
  if (!pick) return;
  if (pick.kind === 'tile') { tiles[pick.idx] = c; store.set('tiles', tiles); buildTiles(); }
  else { traces[pick.idx] = c; store.set('traces', traces); buildLegend(); }
  closePicker(); S.dirty = true;
}
$('sheetDim').onclick = closePicker;

// ---------------------------------------------------------------------------------------------
// status chips + render loop
// ---------------------------------------------------------------------------------------------
function renderChips() {
  const ble = $('chipBle'), ecu = $('chipEcu'), wb = $('chipWb');
  const stale = S.connected && performance.now() - S.lastRx > 1500;
  ble.className = 'chip ' + (S.demo ? 'warn' : S.lost ? 'bad' : stale ? 'warn' : S.connected ? 'blue' : 'bad');
  ble.lastChild.textContent = S.demo ? 'DEMO' : S.lost ? 'LOST' : 'BLE';
  ecu.className = 'chip ' + (S.flags & 1 ? 'ok' : 'bad');
  ecu.lastChild.textContent = S.flags & 1 ? 'ECU ' + Math.round(S.pollHz) + 'Hz' : 'NO ECU';
  wb.hidden = S.info.wb === 'off';
  wb.className = 'chip ' + (S.flags & 2 ? 'ok' : 'warn');
}
let lastDraw = 0, lastSpark = 0;
function loop(ts) {
  requestAnimationFrame(loop);
  if (ts - lastDraw < 33) return;                     // ~30 fps is plenty
  lastDraw = ts;
  if (!$('scrMain').classList.contains('on')) return;
  renderChips();
  const shiftFlash = S.cur[CI.rpm] >= S.info.shift;
  if (S.page === 'pgDash' && (S.dirty || shiftFlash)) renderDash();
  if (S.page === 'pgDash' && ts - lastSpark > 200) { renderSparks(); lastSpark = ts; }
  if (S.page === 'pgGraph' && S.dirty) { renderLegend(); drawLanes(); }
  if (S.page === 'pgSetup' && ts - lastSpark > 500) { renderSetup(); lastSpark = ts; }
  S.dirty = false;
}

// ---------------------------------------------------------------------------------------------
// wire up
// ---------------------------------------------------------------------------------------------
$('btnConnect').onclick = connect;
$('lastDevCard').onclick = connect;
$('btnDemo').onclick = startDemo;
document.querySelectorAll('.tab').forEach(t => t.onclick = () => setPage(t.dataset.pg));
document.querySelectorAll('#winSeg span').forEach(s => {
  s.classList.toggle('on', +s.dataset.w === winS);
  s.onclick = () => { winS = +s.dataset.w; store.set('win', winS); document.querySelectorAll('#winSeg span').forEach(x => x.classList.toggle('on', x === s)); S.cursor = Math.min(S.cursor, winS * HZ - 1); S.dirty = true; };
});
$('btnPause').onclick = () => setPaused(!S.paused);
$('btnCsv').onclick = exportCsv;
$('appVer').textContent = APP_VER;
buildDash(); buildLegend(); renderDtc(); showConnect();
if (store.get('wake', false)) $('swWake').classList.add('on');
if (!navigator.bluetooth) $('connMsg').innerHTML = /iPhone|iPad|iPod/.test(navigator.userAgent)
  ? 'Safari / Chrome บน iPhone ใช้บลูทูธไม่ได้ — เปิดลิงก์นี้ในแอป <b>Bluefy</b> (ลอง DEMO ได้)'
  : 'เบราว์เซอร์นี้ใช้บลูทูธไม่ได้ — Android ให้เปิดใน <b>Chrome</b> (ลอง DEMO ได้)';
document.querySelector('.hint').insertAdjacentHTML('beforeend', `<br><span style="opacity:.6">แอป v${APP_VER} • Web Bluetooth: ${navigator.bluetooth ? 'รองรับ' : 'ไม่รองรับ'}</span>`);
if (location.hash === '#demo') startDemo();
requestAnimationFrame(loop);
