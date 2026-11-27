/* Dyno Test Smart Gauge — phone web app (Web Bluetooth: Chrome on Android, Bluefy on iOS)
 *
 * BLE protocol (must match src/ble.h in the firmware):
 *   service d7a50001-9c3b-4d6e-8f21-5a7c0e4b1d10
 *   ...0002 INFO read   JSON {"fw","n","shift","red","ect","hz","wb"}
 *   ...0003 LIVE notify packets <= 20 B: [page<<6 | flags][seq] + int16 LE values, 9 per page,
 *                       channel order = CH below, scaled by 10^d, -32768 = no data, last value = pollHz*10
 *   ...0004 CMD  write  "DTCR" | "DTCC" | "PEAK" | "TIME <utc> <tzmin>" | "LOGP <slot> <offset>" | "LOGD <slot>"
 *   ...0005 DTC  read   JSON {"b","ok","cl","age","c":[[major,minor,past]...]}; notify = "changed, read again"
 *   ...0006 LOGS read   JSON {"s":[[used,count,channels,peakRpm,epoch,savedAtS],...6]}   (firmware 2.5+)
 *                notify [slot][offset lo][offset hi] + int16 LE body bytes (sample-major, oldest first) | [0xFF][n] = list changed
 */
'use strict';
const APP_VER = '1.1.0';
const UUID = s => `d7a5000${s}-9c3b-4d6e-8f21-5a7c0e4b1d10`;
const SVC = UUID(1), C_INFO = UUID(2), C_LIVE = UUID(3), C_CMD = UUID(4), C_DTC = UUID(5), C_LOGS = UUID(6);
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
  dtc: null, dirty: true, paused: false, viewEnd: 0, cursor: 0, page: 'pgSun',
};
const mnV = CH.map(() => NaN), mxV = CH.map(() => NaN);      // session min / max (GRID)
const hist = CH.map(() => new Float32Array(HMAX).fill(NaN));
const histT = new Float64Array(HMAX);
let hHead = 0, hCount = 0;
const store = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem('dt.' + k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('dt.' + k, JSON.stringify(v)); } catch {} },
};
let sunSlots = store.get('sun', [CI.ect, CI.batt, CI.tps]);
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
  for (let c = 0; c < CH.length; c++) {
    const v = vals[c];
    hist[c][hHead] = v;
    if (!isNaN(v)) { if (!(v >= mnV[c])) mnV[c] = v; if (!(v <= mxV[c])) mxV[c] = v; }
  }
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
setInterval(() => { S.fps = S.frames; S.frames = 0; if (S.page === 'pgSetup' && typeof renderSetup === 'function') renderSetup(); }, 1000);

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
  // saved graphs on the gauge (firmware 2.5+; older firmware has no LOGS characteristic)
  try {
    ch.logs = await svc.getCharacteristic(C_LOGS);
    ch.logs.addEventListener('characteristicvaluechanged', e => onLogsPacket(e.target.value));
    await ch.logs.startNotifications();
  } catch (e) { ch.logs = null; console.warn('logs', e); }
  SV.list = null; if (G.mode !== 'live') readSlotList();
  // the gauge has no battery clock: give it the phone's time (UTC seconds + timezone in minutes)
  try { await ch.cmd.writeValue(enc.encode(`TIME ${Math.floor(Date.now() / 1000)} ${-new Date().getTimezoneOffset()}`)); } catch (e) { console.warn('time', e); }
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
  SV.list = null; SV.cur = null; SV.dl = null; demoSlotsData = null;
  showMain(); toast('DEMO MODE — ข้อมูลจำลอง');
}
function stopDemo() { if (demoTimer) clearInterval(demoTimer); demoTimer = null; S.demo = false; SV.list = null; SV.cur = null; SV.dl = null; if (G.mode !== 'live') setMode('live'); }
function demoCmd(c) {
  if (c === 'DTCR') { S.dtc = {...demoDtc, b: 1}; renderDtc(); setTimeout(() => { S.dtc = {...demoDtc, b: 0, age: 0}; renderDtc(); }, 1500); }
  if (c === 'DTCC') { S.dtc = {b: 0, ok: 1, cl: 1, age: 0, c: []}; renderDtc(); }
}

// ---------------------------------------------------------------------------------------------
// screens / tabs
// ---------------------------------------------------------------------------------------------
const PAGES = {pgSun: ['SUNDAY', 'ตัวเลขใหญ่'], pgGrid: ['GRID', 'ค่าทั้งหมด'], pgGraph: ['GRAPH', 'บันทึกกราฟ'], pgDtc: ['DTC', 'จัดการโค้ด'], pgSetup: ['SETUP', 'ตั้งค่า']};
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
  if (id === 'pgGraph') { sizeCanvas(); if (G.mode !== 'live' && !SV.list) readSlotList(); }
  if (id === 'pgSetup') renderSetup();
  S.dirty = true;
}

// ---------------------------------------------------------------------------------------------
// SUNDAY (gauge page 1): shift lights, LED bar, 7-segment RPM, PEAK / SHIFT, three value cards
// ---------------------------------------------------------------------------------------------
const shiftEls = [], ledEls = [], segEls = [], sunEls = [];
const SEG_DIGITS = 5;
// 7-segment glyphs, bit order a b c d e f g
const SEG_MAP = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f];
function buildDash() {
  const sh = $('shift'); sh.innerHTML = '';
  for (let i = 0; i < 15; i++) shiftEls.push(sh.appendChild(el('b')));
  const lb = $('ledbar'); lb.innerHTML = '';
  for (let i = 0; i < 40; i++) { const b = el('b'); b.style.height = (6 + 18 * (i + 0.5) / 40) + 'px'; ledEls.push(lb.appendChild(b)); }
  buildSeg(); buildScale(); buildSun(); buildGrid();
}
function buildSeg() {                                // hexagonal segments, slanted like the gauge
  const svg = $('seg7'), NS = 'http://www.w3.org/2000/svg';
  svg.innerHTML = '';
  const dw = 46, gap = 7, h = 100, t = 9, sk = 0.12;
  for (let d = 0; d < SEG_DIGITS; d++) {
    const x0 = 4 + d * (dw + gap), segs = [];
    const xl = x0, xr = x0 + dw, yt = 2, ym = 2 + h / 2, yb = 2 + h, gp = 2;
    const H = (x1, x2, y) => [[x1 + t / 2, y], [x1 + t, y - t / 2], [x2 - t, y - t / 2], [x2 - t / 2, y], [x2 - t, y + t / 2], [x1 + t, y + t / 2]];
    const V = (x, y1, y2) => [[x, y1 + t / 2], [x + t / 2, y1 + t], [x + t / 2, y2 - t], [x, y2 - t / 2], [x - t / 2, y2 - t], [x - t / 2, y1 + t]];
    const S7 = [H(xl + gp, xr - gp, yt + t / 2), V(xr - t / 2, yt + gp, ym - gp), V(xr - t / 2, ym + gp, yb - gp),
                H(xl + gp, xr - gp, yb - t / 2), V(xl + t / 2, ym + gp, yb - gp), V(xl + t / 2, yt + gp, ym - gp), H(xl + gp, xr - gp, ym)];
    for (const pts of S7) {
      const p = document.createElementNS(NS, 'polygon');
      p.setAttribute('points', pts.map(([x, y]) => (x + (yb - y) * sk).toFixed(1) + ',' + y.toFixed(1)).join(' '));
      svg.appendChild(p); segs.push(p);
    }
    segEls.push(segs);
  }
}
function rampColor(rpm) {                            // green -> amber 1500 below SHIFT -> red at SHIFT
  const s = S.info.shift;
  return rpm >= s ? '#ff3a22' : rpm >= s - 1500 ? '#ffb428' : '#18f318';
}
function buildSun() {
  const g = $('sunCards'); g.innerHTML = ''; sunEls.length = 0;
  sunSlots.forEach((c, i) => {
    const d = CH[c], t = el('div', 'card scard');
    t.innerHTML = `<div class="spine"></div><div class="hd"><span class="thai2">${d.th}</span><span class="unit">${d.u}</span></div>
      <div class="num">--</div><div class="lvl"><i></i></div>`;
    t.onclick = () => openPicker('sun', i);
    g.appendChild(t);
    sunEls.push({t, num: t.querySelector('.num'), bar: t.querySelector('.lvl i'), c});
  });
}
function frac(c, v) { const d = CH[c]; return isNaN(v) ? 0 : Math.max(0, Math.min(1, (v - d.min) / (d.max - d.min))); }

// GRID (gauge page 2): every value with session min / max, level bar and a 30 s trend
const gridEls = [];
function buildGrid() {
  const g = $('gridAll'); g.innerHTML = ''; gridEls.length = 0;
  $('gridN').textContent = CH.length;
  CH.forEach((d, c) => {
    const t = el('div', 'card gcard');
    t.innerHTML = `<div class="spine"></div><div class="hd"><span class="lab">${d.n}</span><span class="unit">${d.u}</span></div>
      <div class="thai">${d.th}</div><div class="num">--</div>
      <div class="mm"><span class="mn">▼ --</span><span class="mx">▲ --</span></div>
      <svg viewBox="0 0 150 26" preserveAspectRatio="none"><polyline fill="none" stroke-width="1.5" opacity=".55"/></svg>
      <div class="lvl"><i></i></div>`;
    g.appendChild(t);
    gridEls.push({t, c, num: t.querySelector('.num'), mn: t.querySelector('.mn'), mx: t.querySelector('.mx'), bar: t.querySelector('.lvl i'), pl: t.querySelector('polyline')});
  });
}
function renderGrid() {
  for (const e of gridEls) {
    const v = S.cur[e.c], w = warn(e.c, v);
    e.num.textContent = fmt(e.c, v);
    e.t.classList.toggle('w1', w === 1); e.t.classList.toggle('w2', w === 2);
    e.mn.textContent = '▼ ' + fmt(e.c, mnV[e.c]); e.mx.textContent = '▲ ' + fmt(e.c, mxV[e.c]);
    e.bar.style.width = (frac(e.c, v) * 100).toFixed(1) + '%';
  }
}
function renderGridSparks() { sparkInto(gridEls, 26); }
function sparkInto(list, hgt) {                      // 30 s mini trend
  const N = Math.min(hCount, 30 * HZ);
  for (const te of list) {
    if (N < 2) { te.pl.setAttribute('points', ''); continue; }
    const pts = [], step = Math.max(1, Math.floor(N / 75));
    let mn = Infinity, mx = -Infinity;
    for (let b = 0; b < N; b++) { const v = histAt(te.c, b); if (!isNaN(v)) { mn = Math.min(mn, v); mx = Math.max(mx, v); } }
    if (mn > mx) { te.pl.setAttribute('points', ''); continue; }
    const span = Math.max(mx - mn, (CH[te.c].max - CH[te.c].min) * 0.04);
    for (let b = N - 1; b >= 0; b -= step) {
      const v = histAt(te.c, b); if (isNaN(v)) continue;
      pts.push(((N - 1 - b) / (N - 1) * 150).toFixed(1) + ',' + (2 + (hgt - 4) * (1 - (v - mn) / span)).toFixed(1));
    }
    const w = warn(te.c, S.cur[te.c]);
    te.pl.setAttribute('stroke', w === 2 ? '#ff3a22' : w === 1 ? '#ffb428' : '#18f318');
    te.pl.setAttribute('points', pts.join(' '));
  }
}
function buildScale() {
  const steps = Math.ceil(S.info.red / 1000), sc = $('scale'); sc.innerHTML = '';
  for (let k = 0; k <= steps; k++) {
    if (steps > 12 && k % 2) continue;
    sc.appendChild(el('span', k * 1000 >= S.info.shift ? 'r' : '', String(k)));
  }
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
  // 7-segment RPM: leading zeros stay as dim ghosts, like the gauge
  const digits = live ? String(Math.max(0, Math.round(rpm))).slice(-SEG_DIGITS) : '';
  const on = live ? rampColor(rpm) : '#2c4a36', ghost = '#0d2216';
  for (let d = 0; d < SEG_DIGITS; d++) {
    const ch = digits.length ? digits[d - (SEG_DIGITS - digits.length)] : '-';
    const mask = ch === undefined ? 0 : ch === '-' ? 0x40 : SEG_MAP[+ch];
    segEls[d].forEach((p, s) => {
      const lit = mask >> s & 1;
      p.setAttribute('fill', lit ? on : ghost);
      p.style.filter = lit && live ? `drop-shadow(0 0 3px ${on}88)` : 'none';
    });
  }
  const n = 40, litN = live ? Math.round(rpm / red * n) : 0, redFrom = Math.floor(shiftR / red * n), ambFrom = Math.floor((shiftR - 1500) / red * n);
  ledEls.forEach((b, i) => {
    const on = i < litN;
    const c = on ? (i >= redFrom ? '#ff3a22' : i >= ambFrom ? '#ffb428' : i === litN - 1 ? '#ffffff' : LED_GREEN(i))
                 : (i >= redFrom ? '#3c0d08' : i >= ambFrom ? '#3e2a06' : '#10261a');
    b.style.background = c; b.style.boxShadow = on ? `0 0 4px ${c}` : 'none';
  });
  $('shiftV').textContent = shiftR; $('peakV').textContent = isNaN(S.peak) ? '--' : Math.round(S.peak);
  // the three cards
  for (const te of sunEls) {
    const v = S.cur[te.c], w = warn(te.c, v);
    te.num.textContent = fmt(te.c, v);
    te.t.classList.toggle('w1', w === 1); te.t.classList.toggle('w2', w === 2);
    te.bar.style.width = (frac(te.c, v) * 100).toFixed(1) + '%';
  }
}

// ---------------------------------------------------------------------------------------------
// GRAPH: one lane per trace. Source = the phone's live history, or a saved graph downloaded from the gauge.
// ---------------------------------------------------------------------------------------------
const G = {mode: 'live'};                            // 'live' | 'list' | 'view'
const ZOOMS = [60, 30, 10, 5, 2], ZOOM_DEF = 1;
// saved graphs: list from the gauge, the download in progress, the slot on screen
const SV = {list: null, dl: null, cur: null, zoom: ZOOM_DEF, pan: 0, cursor: 0, delArm: 0};
const slotCache = new Map();                         // signature -> {count, ch, data:Int16Array}

const cv = $('lanes'), cx = cv.getContext('2d'), ov = $('ov'), ox = ov.getContext('2d');
let cvW = 0, cvH = 0, ovW = 0, ovH = 0;
function fitCanvas(c, ctx) {
  const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  if (!r.width) return null;
  c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return r;
}
function sizeCanvas() {
  const r = fitCanvas(cv, cx); if (r) { cvW = r.width; cvH = r.height; }
  const q = fitCanvas(ov, ox); if (q) { ovW = q.width; ovH = q.height; }
  S.dirty = true;
}
window.addEventListener('resize', sizeCanvas);
if (window.ResizeObserver) { const ro = new ResizeObserver(() => sizeCanvas()); ro.observe(cv); ro.observe(ov); }

// what the lanes draw: count, value getter (back = samples before the newest), window, pan, cursor
function src() {
  if (G.mode === 'view' && SV.cur) {
    const s = SV.cur, n = ZOOMS[SV.zoom] * HZ;
    return {count: s.count, n, pan: SV.pan, cursor: SV.cursor, frozen: true, view: true,
            at: (c, b) => slotAt(s, c, b)};
  }
  const end = S.paused ? S.viewEnd : hHead;
  return {count: hCount, n: winS * HZ, pan: 0, cursor: S.cursor, frozen: S.paused, view: false, at: (c, b) => histAt(c, b, end)};
}
function slotAt(s, c, b) {
  if (b < 0 || b >= s.count || c >= s.ch) return NaN;
  const r = s.data[(s.count - 1 - b) * s.ch + c];
  return r === -32768 ? NaN : r / Math.pow(10, CH[c].d);
}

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
  const vs = $('legend').querySelectorAll('.lg'), s = src();
  traces.forEach((c, i) => {
    if (c < 0 || !vs[i]) return;
    const v = s.frozen ? s.at(c, s.cursor) : S.cur[c];
    vs[i].querySelector('.v').textContent = fmt(c, v);
    vs[i].classList.toggle('paused', s.frozen);
  });
}
function laneGeom() { return {x0: 8, pw: cvW - 64}; }
function drawLanes() {
  if (!cvW) sizeCanvas();
  const W = cvW, Hh = cvH, s = src(), n = s.n, win = n / HZ;
  cx.clearRect(0, 0, W, Hh);
  if (G.mode === 'view' && !SV.cur) return;
  const act = traces.map((c, i) => [c, i]).filter(([c]) => c >= 0);
  if (!act.length) { cx.fillStyle = '#6a8472'; cx.font = "14px 'Leelawadee UI',sans-serif"; cx.textAlign = 'center'; cx.fillText('แตะชื่อเส้นด้านบนเพื่อเลือกค่า', W / 2, Hh / 2); return; }
  const {x0, pw} = laneGeom(), lh = Hh / act.length;
  const stepS = win <= 5 ? 1 : win <= 10 ? 2 : win <= 30 ? 5 : win <= 60 ? 10 : 60;
  const at = (c, b) => s.at(c, b + s.pan);           // b = 0 is the right edge of the window
  act.forEach(([c, ti], k) => {
    const ly = k * lh, py = ly + 8, ph = lh - 16;
    if (k) { cx.fillStyle = '#183a24'; cx.fillRect(4, Math.round(ly), W - 8, 1); }
    cx.fillStyle = '#183a24';
    for (let t = stepS; t < win; t += stepS) { const gx = Math.round(x0 + pw - 1 - (pw - 1) * t / win); for (let y = ly + 3; y < ly + lh - 2; y += 4) cx.fillRect(gx, y, 1, 1); }
    let mn = Infinity, mx = -Infinity;
    const avail = Math.min(n, s.count - s.pan);
    for (let b = 0; b < avail; b++) { const v = at(c, b); if (!isNaN(v)) { if (v < mn) mn = v; if (v > mx) mx = v; } }
    cx.textAlign = 'center'; cx.font = "700 12px Rajdhani";
    if (mn > mx) { cx.fillStyle = '#6a8472'; cx.fillText('NO DATA', x0 + pw / 2, ly + lh / 2 + 4); return; }
    let lo = mn, hi = mx; const span = (CH[c].max - CH[c].min) * 0.04;
    if (hi - lo < span) { const m = (hi + lo) / 2; lo = m - span / 2; hi = m + span / 2; }
    const yOf = v => py + ph - (v - lo) / (hi - lo) * ph;
    const xOf = b => x0 + (n - 1 - b) / (n - 1) * pw;
    cx.strokeStyle = TRC[ti]; cx.lineWidth = 2; cx.lineJoin = 'round'; cx.beginPath();
    let pen = false;
    const cols = Math.max(2, Math.floor(pw));
    if (n < cols) {                                  // zoomed in: join the samples, dots when very close
      const dots = [];
      for (let i = 0; i < n; i++) {
        const v = at(c, n - 1 - i);
        if (isNaN(v)) { pen = false; continue; }
        const X = x0 + i / (n - 1) * pw, Y = yOf(v);
        if (!pen) { cx.moveTo(X, Y); pen = true; } else cx.lineTo(X, Y);
        if (n <= 60) dots.push([X, Y]);
      }
      cx.stroke();
      cx.fillStyle = TRC[ti]; for (const [X, Y] of dots) { cx.beginPath(); cx.arc(X, Y, 2.4, 0, 7); cx.fill(); }
    } else {
      for (let px = 0; px < cols; px++) {            // min/max per pixel column (old -> new)
        const i0 = Math.floor(px * n / cols), i1 = Math.max(i0 + 1, Math.floor((px + 1) * n / cols));
        let cmin = Infinity, cmax = -Infinity, last = NaN;
        for (let i = i0; i < i1; i++) { const v = at(c, n - 1 - i); if (!isNaN(v)) { if (v < cmin) cmin = v; if (v > cmax) cmax = v; last = v; } }
        if (cmin > cmax) { pen = false; continue; }
        const X = x0 + px * pw / cols;
        if (!pen) { cx.moveTo(X, yOf(cmax)); pen = true; } else cx.lineTo(X, yOf(cmax));
        if (cmax !== cmin) cx.lineTo(X, yOf(cmin));
        cx.lineTo(X, yOf(last));
      }
      cx.stroke();
    }
    const newest = at(c, 0);
    if (!s.frozen && !isNaN(newest)) { cx.fillStyle = TRC[ti]; cx.beginPath(); cx.arc(x0 + pw, yOf(newest), 3.5, 0, 7); cx.fill(); }
    if (s.frozen && s.cursor >= s.pan && s.cursor < s.pan + n) {
      const v = s.at(c, s.cursor), X = xOf(s.cursor - s.pan);
      if (!isNaN(v)) {
        const Y = yOf(v);
        cx.fillStyle = TRC[ti]; cx.beginPath(); cx.arc(X, Y, 4.5, 0, 7); cx.fill(); cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(X, Y, 1.8, 0, 7); cx.fill();
        // value bubble next to the dot (left of it near the right edge), like the gauge
        const t = fmt(c, v); cx.font = "700 13px Rajdhani"; const bw = cx.measureText(t).width + 12, bh = 17;
        const bx = X + 8 + bw < x0 + pw ? X + 8 : X - 8 - bw, by = Math.max(ly + 2, Math.min(Y - bh / 2, ly + lh - bh - 2 - (k === act.length - 1 ? 22 : 0)));
        cx.fillStyle = '#04100a'; cx.strokeStyle = TRC[ti]; cx.lineWidth = 1.2; cx.beginPath();
        cx.roundRect ? cx.roundRect(bx, by, bw, bh, 5) : cx.rect(bx, by, bw, bh); cx.fill(); cx.stroke();
        cx.fillStyle = '#e8fff0'; cx.textAlign = 'center'; cx.fillText(t, bx + bw / 2, by + 13);
      }
    }
    cx.textAlign = 'right'; cx.font = "600 15px Teko";
    const d1 = Math.min(CH[c].d, 1);
    cx.fillStyle = '#b9c9be'; cx.fillText('▲' + mx.toFixed(d1), W - 8, ly + 18);
    cx.fillStyle = '#6a8472'; cx.fillText('▼' + mn.toFixed(d1), W - 8, ly + lh - 8);
  });
  if (s.frozen && s.cursor >= s.pan && s.cursor < s.pan + n) {
    const X = x0 + (n - 1 - (s.cursor - s.pan)) / (n - 1) * pw;
    cx.fillStyle = '#f4fcf6'; for (let y = 2; y < Hh - 2; y += 4) cx.fillRect(Math.round(X), y, 1, 2);
    let tag = s.cursor === 0 ? (s.view ? 'END' : 'NOW') : '-' + (s.cursor / HZ).toFixed(1) + 's';
    if (s.view && SV.cur.epoch) tag = clockOf(SV.cur.epoch - s.cursor / HZ) + '  ' + tag;
    cx.font = "700 13px Rajdhani"; const tw = cx.measureText(tag).width + 16, tx = Math.min(Math.max(X - tw / 2, 2), W - tw - 2);
    cx.fillStyle = '#f4fcf6'; cx.beginPath(); cx.roundRect ? cx.roundRect(tx, Hh - 24, tw, 18, 9) : cx.rect(tx, Hh - 24, tw, 18); cx.fill();
    cx.fillStyle = '#021'; cx.textAlign = 'center'; cx.fillText(tag, tx + tw / 2, Hh - 10);
  }
  if (s.view) drawOverview();
}
// whole saved graph (first trace) with the visible window boxed; tap / drag it to move there
function drawOverview() {
  const s = SV.cur, W = ovW, H = ovH;
  ox.clearRect(0, 0, W, H);
  if (!s || !W) return;
  const c = traces.find(t => t >= 0) ?? CI.rpm, ti = Math.max(0, traces.indexOf(c));
  let mn = Infinity, mx = -Infinity;
  for (let b = 0; b < s.count; b++) { const v = slotAt(s, c, b); if (!isNaN(v)) { mn = Math.min(mn, v); mx = Math.max(mx, v); } }
  if (mn <= mx) {
    if (mx - mn < 1e-3) mx = mn + 1;
    ox.fillStyle = TRC[ti] + '88';
    for (let px = 0; px < W; px++) {
      const i0 = Math.floor(px * s.count / W), i1 = Math.max(i0 + 1, Math.floor((px + 1) * s.count / W));
      let m = -Infinity;
      for (let i = i0; i < i1; i++) { const v = slotAt(s, c, s.count - 1 - i); if (!isNaN(v)) m = Math.max(m, v); }
      if (m > -Infinity) { const y = H - 3 - (m - mn) / (mx - mn) * (H - 8); ox.fillRect(px, y, 1, H - 2 - y); }
    }
  }
  const n = ZOOMS[SV.zoom] * HZ, bw = Math.max(6, Math.min(W, n / s.count * W));
  let bx = (s.count - SV.pan - n) / s.count * W; bx = Math.max(0, Math.min(W - bw, bx));
  ox.strokeStyle = '#f4fcf6'; ox.lineWidth = 2; ox.strokeRect(bx + 1, 1, bw - 2, H - 2);
}
function maxPan() { return SV.cur ? Math.max(0, SV.cur.count - ZOOMS[SV.zoom] * HZ) : 0; }
function setZoom(z) {
  z = Math.max(0, Math.min(ZOOMS.length - 1, z));
  if (z === SV.zoom) return;
  SV.zoom = z;
  const n = ZOOMS[z] * HZ;
  SV.pan = Math.max(0, Math.min(maxPan(), SV.cursor - Math.floor(n / 2)));   // keep the cursor in the middle
  $('zLab').textContent = ZOOMS[z] + 's';
  $('zOut').classList.toggle('dis', z === 0); $('zIn').classList.toggle('dis', z === ZOOMS.length - 1);
  S.dirty = true;
}
function ovJump(clientX) {
  if (!SV.cur) return;
  const r = ov.getBoundingClientRect(), f = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
  const back = Math.round((1 - f) * (SV.cur.count - 1)), n = ZOOMS[SV.zoom] * HZ;
  SV.pan = Math.max(0, Math.min(maxPan(), back - Math.floor(n / 2)));
  SV.cursor = back; S.dirty = true;
}
ov.addEventListener('pointerdown', e => { ov.setPointerCapture(e.pointerId); ovJump(e.clientX); });
ov.addEventListener('pointermove', e => { if (e.buttons) ovJump(e.clientX); });

// finger on the lanes: live graph pauses; cursor follows; in a saved graph the edges scroll
function cursorFromX(clientX) {
  const r = cv.getBoundingClientRect(), {x0, pw} = laneGeom(), s = src(), n = s.n;
  const px = Math.max(0, Math.min(pw, clientX - r.left - x0));
  if (s.view) {
    const step = Math.max(1, Math.floor(n / 40));
    if (px < 18) SV.pan = Math.min(maxPan(), SV.pan + step);
    else if (px > pw - 18) SV.pan = Math.max(0, SV.pan - step);
    SV.cursor = Math.max(0, Math.min(SV.cur.count - 1, SV.pan + n - 1 - Math.round(px / pw * (n - 1))));
  } else S.cursor = Math.max(0, Math.min(hCount - 1, n - 1 - Math.round(px / pw * (n - 1))));
  S.dirty = true;
}
function setPaused(p) {
  S.paused = p; if (p) { S.viewEnd = hHead; S.cursor = 0; }
  const b = $('btnPause'); b.textContent = p ? '▶ RESUME' : '❚❚ PAUSE'; b.classList.toggle('paused', p);
  S.dirty = true;
}
// two fingers on a saved graph: pinch to zoom
const pts = new Map(); let pinch0 = 0;
cv.addEventListener('pointerdown', e => {
  cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, e.clientX);
  if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch0 = Math.abs(a - b); return; }
  if (G.mode === 'view') { if (SV.cur) cursorFromX(e.clientX); return; }
  if (!S.paused) setPaused(true);
  cursorFromX(e.clientX);
});
cv.addEventListener('pointermove', e => {
  if (!pts.has(e.pointerId)) return;
  pts.set(e.pointerId, e.clientX);
  if (pts.size === 2) {
    if (G.mode !== 'view' || !pinch0) return;
    const [a, b] = [...pts.values()], d = Math.abs(a - b);
    if (d > pinch0 * 1.45) { setZoom(SV.zoom + 1); pinch0 = d; }
    else if (d < pinch0 / 1.45) { setZoom(SV.zoom - 1); pinch0 = d; }
    return;
  }
  if (e.buttons && (G.mode === 'view' ? SV.cur : S.paused)) cursorFromX(e.clientX);
});
const ptrUp = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch0 = 0; };
cv.addEventListener('pointerup', ptrUp); cv.addEventListener('pointercancel', ptrUp);

// ---------------------------------------------------------------------------------------------
// saved graphs on the gauge: list, download (LOGP, resumes from the first missing byte), view, delete
// ---------------------------------------------------------------------------------------------
const sigOf = s => `${s.count}.${s.ch}.${s.peak}.${s.epoch}.${s.at}`;
function clockOf(epoch) { const d = new Date(epoch * 1000); return d.toLocaleTimeString('en-GB'); }
function slotWhen(s) {
  if (s.epoch) { const d = new Date(s.epoch * 1000); return d.toLocaleDateString('en-GB', {day: '2-digit', month: '2-digit'}) + ' ' + d.toLocaleTimeString('en-GB'); }
  const a = s.at; return 'หลังเปิดเครื่อง ' + [a / 3600 | 0, (a / 60 | 0) % 60, a % 60].map(x => String(x).padStart(2, '0')).join(':');
}
function parseList(j) {
  return (j.s || []).map((r, i) => r[0] ? {slot: i, used: true, count: r[1], ch: r[2], peak: r[3], epoch: r[4], at: r[5]} : {slot: i, used: false});
}
async function readSlotList() {
  if (S.demo) { SV.list = demoSlots(); renderSlots(); return; }
  if (!S.chars || !S.connected) { SV.list = null; renderSlots(); return; }
  if (!S.chars.logs) { SV.list = 'old'; renderSlots(); return; }
  try { SV.list = parseList(JSON.parse(dec.decode(await S.chars.logs.readValue()))); }
  catch (e) { console.warn('slots', e); SV.list = null; }
  renderSlots();
  if (G.mode === 'view' && SV.cur && !(SV.list || []).some(s => s.used && sigOf(s) === SV.cur.sig)) { toast('กราฟนี้ถูกลบจากเกจแล้ว'); setMode('list'); }
}
function renderSlots() {
  const box = $('slots');
  if (SV.list === 'old') { box.innerHTML = '<div class="empty"><b>UPDATE GAUGE</b>เฟิร์มแวร์เกจรุ่นนี้ยังส่งกราฟที่บันทึกไม่ได้<br>อัปเดตเกจเป็น v2.5.0 ขึ้นไป</div>'; return; }
  if (!SV.list) { box.innerHTML = `<div class="empty"><b>${S.connected ? 'LOADING ...' : 'NOT CONNECTED'}</b>${S.connected ? 'กำลังอ่านรายการจากเกจ' : 'เชื่อมต่อเกจก่อน'}</div>`; return; }
  box.innerHTML = SV.list.map(s => {
    if (!s.used) return `<div class="card slot empty-slot"><div class="sh"><b>SLOT ${s.slot + 1}</b></div><div class="se">ว่าง</div></div>`;
    const dl = SV.dl && SV.dl.slot === s.slot, cached = slotCache.has(sigOf(s));
    const pct = dl ? Math.floor(SV.dl.got / SV.dl.total * 100) : 0;
    return `<div class="card slot" data-s="${s.slot}"><div class="sh"><b>SLOT ${s.slot + 1}</b><span>PEAK <em>${s.peak}</em></span></div>
      <div class="sw2"><span>${slotWhen(s)}</span><span>${(s.count / HZ).toFixed(0)} วินาที</span></div>
      ${dl ? `<div class="prog"><i style="width:${pct}%"></i></div><div class="pl">กำลังโหลด ${pct}%</div>` : `<div class="pl">${cached ? 'โหลดแล้ว • แตะเพื่อดู' : 'แตะเพื่อโหลดจากเกจ'}</div>`}</div>`;
  }).join('');
  box.querySelectorAll('.slot[data-s]').forEach(e => e.onclick = () => openSlot(+e.dataset.s));
}
function openSlot(i) {
  const s = (SV.list || []).find(x => x.slot === i && x.used); if (!s) return;
  const sig = sigOf(s), hit = slotCache.get(sig) || loadCached(sig);
  if (hit) return showSlot(s, hit);
  if (SV.dl) return toast('กำลังโหลดอีกช่องอยู่');
  const total = s.count * s.ch * 2;
  SV.dl = {slot: i, s, sig, total, got: 0, buf: new Uint8Array(total), last: performance.now(), ask: 0, retry: 0};
  askChunk();
  renderSlots();
}
function askChunk() {
  const d = SV.dl; if (!d) return;
  d.ask = performance.now(); d.last = d.ask;
  if (S.demo) return demoStream();
  sendCmd(`LOGP ${d.slot} ${d.got}`);
}
function onLogsPacket(dv) {
  if (dv.byteLength < 2) return;
  const b0 = dv.getUint8(0);
  if (b0 === 0xFF) { readSlotList(); return; }          // saved / deleted on the gauge
  const d = SV.dl;
  if (!d || b0 !== d.slot || dv.byteLength < 4) return;
  const off = dv.getUint16(1, true), len = dv.byteLength - 3;
  d.last = performance.now();
  if (off !== d.got) {                                   // a packet went missing: ask again from the gap
    if (off > d.got && performance.now() - d.ask > 400) askChunk();
    return;
  }
  d.buf.set(new Uint8Array(dv.buffer, dv.byteOffset + 3, Math.min(len, d.total - d.got)), d.got);
  d.got += len; d.retry = 0;
  if (d.got >= d.total) finishDownload();
  else if (performance.now() - (d.paint || 0) > 150) { d.paint = performance.now(); renderSlots(); }
}
setInterval(() => {                                      // stalled download: resume from the first missing byte
  const d = SV.dl;
  if (d && performance.now() - d.last > 1500) { if (++d.retry > 8) { SV.dl = null; renderSlots(); toast('โหลดกราฟไม่สำเร็จ ลองใหม่'); } else askChunk(); }
}, 500);
function finishDownload() {
  const d = SV.dl; SV.dl = null;
  const data = new Int16Array(d.buf.buffer.slice(0, d.total));
  const g = {count: d.s.count, ch: d.s.ch, data};
  slotCache.set(d.sig, g);
  try {
    let bin = ''; for (let i = 0; i < d.total; i += 4096) bin += String.fromCharCode.apply(null, d.buf.subarray(i, i + 4096));
    localStorage.setItem('dt.slot.' + d.sig, btoa(bin)); pruneCache();
  } catch {}
  renderSlots();
  showSlot(d.s, g);
}
function loadCached(sig) {
  try {
    const b = localStorage.getItem('dt.slot.' + sig); if (!b) return null;
    const bin = atob(b), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const [count, ch] = sig.split('.').map(Number), g = {count, ch, data: new Int16Array(u.buffer)};
    slotCache.set(sig, g); return g;
  } catch { return null; }
}
function pruneCache() {                                  // keep the 12 newest downloads
  const keys = Object.keys(localStorage).filter(k => k.startsWith('dt.slot.'));
  if (keys.length > 12) keys.slice(0, keys.length - 12).forEach(k => localStorage.removeItem(k));
}
function showSlot(s, g) {
  SV.cur = {...g, slot: s.slot, sig: sigOf(s), epoch: s.epoch, at: s.at, peak: s.peak};
  SV.zoom = ZOOM_DEF; SV.pan = 0; SV.cursor = 0; SV.delArm = 0;
  $('zLab').textContent = ZOOMS[SV.zoom] + 's'; $('zOut').classList.remove('dis'); $('zIn').classList.remove('dis');
  $('viewTitle').innerHTML = `SLOT ${s.slot + 1} <small>${slotWhen(s)} • ${(s.count / HZ).toFixed(0)}s</small>`;
  resetDel();
  setMode('view');
}
function resetDel() { SV.delArm = 0; const b = $('btnSlotDel'); b.classList.remove('armed'); b.textContent = 'ลบกราฟนี้'; }
$('btnSlotDel').onclick = () => {
  if (!SV.cur) return;
  if (Date.now() < SV.delArm) {
    const i = SV.cur.slot; resetDel();
    if (S.demo) { demoSlotsData[i] = null; } else sendCmd('LOGD ' + i);
    toast('ลบ SLOT ' + (i + 1) + ' แล้ว'); SV.cur = null; setMode('list');
    setTimeout(readSlotList, S.demo ? 0 : 400);
    return;
  }
  SV.delArm = Date.now() + 3000; const b = $('btnSlotDel'); b.classList.add('armed'); b.textContent = 'แตะอีกครั้งเพื่อลบจากเกจ';
  setTimeout(() => { if (Date.now() >= SV.delArm) resetDel(); }, 3100);
};
$('btnSlotCsv').onclick = () => {
  const s = SV.cur; if (!s) return;
  const t0 = s.epoch ? s.epoch - (s.count - 1) / HZ : 0, rows = ['time,elapsed_s,' + csvHead()];
  for (let i = 0; i < s.count; i++) {
    const b = s.count - 1 - i, el_ = (i / HZ).toFixed(1);
    rows.push((t0 ? clockOf(t0 + i / HZ) + '.' + (i % HZ) : '') + ',' + el_ + ',' + CH.map((c, k) => { const v = slotAt(s, k, b); return isNaN(v) ? '' : v.toFixed(c.d); }).join(','));
  }
  saveCsv(rows, 'dynotest_slot' + (s.slot + 1) + '_' + (s.epoch ? new Date(s.epoch * 1000).toISOString().slice(0, 19).replace(/[-:T]/g, '') : 'noclock') + '.csv');
};
$('zIn').onclick = () => setZoom(SV.zoom + 1);
$('zOut').onclick = () => setZoom(SV.zoom - 1);
$('btnViewBack').onclick = () => setMode('list');

function setMode(m) {
  G.mode = m;
  document.querySelectorAll('#modeSeg span').forEach(x => x.classList.toggle('on', x.dataset.m === (m === 'live' ? 'live' : 'saved')));
  $('liveBar').hidden = m !== 'live'; $('liveActions').hidden = m !== 'live';
  $('savedList').hidden = m !== 'list';
  $('viewBar').hidden = m !== 'view'; $('viewActions').hidden = m !== 'view';
  $('graphBody').hidden = m === 'list';
  $('pgGraph').classList.toggle('viewing', m === 'view');
  if (m === 'list') { if (!SV.list || S.demo) readSlotList(); else renderSlots(); }
  requestAnimationFrame(sizeCanvas);
  S.dirty = true;
}
document.querySelectorAll('#modeSeg span').forEach(x => x.onclick = () => setMode(x.dataset.m === 'live' ? 'live' : (SV.cur ? 'view' : 'list')));

function csvHead() { return CH.map(c => c.n.replace(/\s/g, '_') + (c.u ? `_${c.u.replace('°', 'deg')}` : '')).join(','); }
function saveCsv(rows, name) {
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
function exportCsv() {
  if (!hCount) return toast('ยังไม่มีข้อมูล');
  const rows = ['time,elapsed_s,' + csvHead()];
  const t0 = histT[(hHead - hCount + HMAX) % HMAX];
  for (let b = hCount - 1; b >= 0; b--) {
    const i = (hHead - 1 - b + 2 * HMAX) % HMAX, d = new Date(histT[i]);
    const ts = d.toLocaleTimeString('en-GB') + '.' + String(Math.floor(d.getMilliseconds() / 100));
    rows.push(ts + ',' + ((histT[i] - t0) / 1000).toFixed(1) + ',' + CH.map((c, k) => isNaN(hist[k][i]) ? '' : hist[k][i].toFixed(c.d)).join(','));
  }
  saveCsv(rows, 'dynotest_' + new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '') + '.csv');
}

// DEMO: three saved graphs made from the demo signal (one without a clock), streamed like the gauge does
let demoSlotsData = null;
function demoSlots() {
  if (!demoSlotsData) {
    const now = Math.floor(Date.now() / 1000);
    const mk = (secs, t0, epoch, at) => {
      const count = secs * HZ, ch = CH.length, data = new Int16Array(count * ch);
      let peak = 0;
      for (let i = 0; i < count; i++) {
        const v = demoValues(t0 + i / HZ);
        v.forEach((x, c) => { data[i * ch + c] = isNaN(x) ? -32768 : Math.round(x * Math.pow(10, CH[c].d)); });
        peak = Math.max(peak, Math.round(v[CI.rpm]));
      }
      return {count, ch, data, peak, epoch, at};
    };
    demoSlotsData = [mk(60, 3, now - 3600 * 2, 1520), mk(42, 40, now - 600, 2311), null, mk(25, 80, 0, 431), null, null];
  }
  return demoSlotsData.map((d, i) => d ? {slot: i, used: true, count: d.count, ch: d.ch, peak: d.peak, epoch: d.epoch, at: d.at} : {slot: i, used: false});
}
function demoStream() {                              // feeds onLogsPacket exactly like the gauge would
  const d = SV.dl; if (!d) return;
  const src_ = new Uint8Array(demoSlotsData[d.slot].data.buffer), PAY = 180;
  let off = d.got;
  const tick = () => {
    if (!SV.dl || SV.dl !== d) return;
    for (let k = 0; k < 4 && off < d.total; k++) {
      const n = Math.min(PAY, d.total - off), p = new DataView(new ArrayBuffer(3 + n));
      p.setUint8(0, d.slot); p.setUint16(1, off, true);
      new Uint8Array(p.buffer, 3).set(src_.subarray(off, off + n));
      off += n; onLogsPacket(p);
    }
    if (off < d.total) setTimeout(tick, 50);
  };
  tick();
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
function resetPeaks() { sendCmd('PEAK'); S.peak = NaN; mnV.fill(NaN); mxV.fill(NaN); S.dirty = true; toast('รีเซ็ต MIN / MAX แล้ว'); }
$('btnPeak').onclick = resetPeaks;
$('btnGridReset').onclick = resetPeaks;
$('btnClearLog').onclick = () => { hCount = 0; hHead = 0; hist.forEach(h => h.fill(NaN)); setPaused(false); toast('ล้างข้อมูลกราฟแล้ว'); };
$('btnDisconnect').onclick = disconnect;

// ---------------------------------------------------------------------------------------------
// channel picker sheet
// ---------------------------------------------------------------------------------------------
let pick = null;
function openPicker(kind, idx) {
  pick = {kind, idx};
  $('sheetTitle').textContent = kind === 'sun' ? 'การ์ดที่ ' + (idx + 1) : 'เส้นที่ ' + (idx + 1);
  const curSel = kind === 'sun' ? sunSlots[idx] : traces[idx], others = kind === 'sun' ? sunSlots : traces;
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
  if (pick.kind === 'sun') { sunSlots[pick.idx] = c; store.set('sun', sunSlots); buildSun(); }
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
  if (S.page === 'pgSun' && (S.dirty || shiftFlash)) renderDash();
  if (S.page === 'pgGrid' && S.dirty) renderGrid();
  if (S.page === 'pgGrid' && ts - lastSpark > 300) { renderGridSparks(); lastSpark = ts; }
  if (S.page === 'pgGraph' && S.dirty && G.mode !== 'list') { renderLegend(); drawLanes(); }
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
// #demo opens DEMO mode; #demo-grid / #demo-graph / #demo-saved / #demo-dtc / #demo-setup / #demo-pick jump straight to a page
if (location.hash.startsWith('#demo')) {
  startDemo();
  const h = location.hash;
  const pg = {'#demo-grid': 'pgGrid', '#demo-graph': 'pgGraph', '#demo-saved': 'pgGraph', '#demo-dtc': 'pgDtc', '#demo-setup': 'pgSetup'}[h];
  if (pg) setPage(pg);
  if (h === '#demo-saved') setMode('list');
  if (h === '#demo-pick') setTimeout(() => openPicker('sun', 1), 300);
}
requestAnimationFrame(loop);
