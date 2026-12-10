"use strict";
// 화면·이벤트·IndexedDB. 순수 계산은 lib.js(Lib)에 있다.
const L = globalThis.Lib;

const HEAD = 32, COLLAPSED_H = 34, MAX_W = 480, MAX_H = 360;
const MM_W = 180, MM_H = 140;
const NS = "http://www.w3.org/2000/svg";
const DEFAULTS = { width: 4000, height: 3000, zoom: 1, sort: "created", view: "board", sidebarOpen: true, defColor: null, defCollapsed: false };
const MSG = {
  empty: "아직 카드가 없습니다. 글·표·이미지를 복사한 뒤 판에서 Ctrl+V를 누르거나 붙여넣기 버튼을 눌러 보세요",
  noResult: "찾는 카드가 없습니다. 다른 검색어를 입력해 보세요",
  loadFail: "카드를 불러오지 못했습니다",
  noContent: "붙여넣을 수 있는 내용이 없습니다. 글·표·이미지를 복사한 뒤 다시 시도하세요",
  denied: "브라우저가 막았습니다. 판을 한 번 누르고 Ctrl+V를 눌러 주세요",
  sizeRange: "500에서 20000 사이 숫자를 입력하세요",
  quota: "저장 공간이 부족합니다. 큰 이미지 카드를 지우거나 내보내기 후 정리하세요",
  saveFail: "저장하지 못했습니다",
  badFile: "클립보드판에서 내보낸 파일이 아닙니다",
  imageFail: "이미지를 읽지 못했습니다. 다른 이미지로 다시 시도하세요",
  copyFail: "복사하지 못했습니다. 내용 보기에서 직접 복사해 주세요",
};
// 카드 본문 Shadow DOM 안 기본 모양 (엑셀의 <style>이 앱으로 새지 않게 여기서만 적용)
const SHADOW_CSS = ":host{display:block}.c{color:var(--text);font:13px/1.4 var(--font)}img{max-width:100%}" +
  "td[contenteditable],th[contenteditable]{outline:1px dashed var(--accent)}";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const byId = (id) => cards.find((c) => c.id === id);

const viewport = $("viewport"), sizer = $("sizer"), boardEl = $("board");
const menu = $("menu"), toast = $("toast"), confirmDlg = $("confirm"), viewer = $("viewer");

let db = null, cards = [], board = { ...DEFAULTS, groups: L.cleanGroups() }, loadError = false;
let tombs = []; // 지운 카드 중 원격에 있던 것: { id, sha }[] (meta "tombstones")
let query = "", selectMode = false;
let focusGroup = null; // "이 그룹만 보기" 중인 그룹 이름(저장 안 함)
const closedGroups = new Set((() => { // 접힌 그룹 이름들. 그룹 없음 묶음은 ""
  try { const a = JSON.parse(localStorage.getItem("cb-groups-closed")); return Array.isArray(a) ? a.filter((v) => typeof v === "string") : []; } catch { return []; }
})());
const saveClosed = () => { try { localStorage.setItem("cb-groups-closed", JSON.stringify([...closedGroups])); } catch {} };
const selected = new Set();
const els = new Map(); // id -> 카드 요소
let lastPoint = null;  // 마지막 마우스 위치(판 좌표)
let zTop = 1, g = null; // g: 진행 중인 포인터 동작

function icon(name) {
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("aria-hidden", "true");
  const u = document.createElementNS(NS, "use");
  u.setAttribute("href", "#i-" + name);
  s.append(u);
  return s;
}
function iconBtn(name, label) {
  const b = el("button", "icon-btn");
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.append(icon(name));
  return b;
}

/* ---------- 알림 ---------- */
// 열린 대화상자가 있으면 그 안에 둬야 보이고 읽힌다
const topHost = () => [...document.querySelectorAll("dialog[open]")].pop() || document.body;
let toastTimer;
function notify(msg, err) {
  topHost().append(toast);
  toast.textContent = "";
  toast.dataset.err = err ? "1" : "";
  clearTimeout(toastTimer);
  setTimeout(() => { toast.textContent = msg; toast.classList.add("show"); }, 30);
  toastTimer = setTimeout(() => toast.classList.remove("show"), err ? 5000 : 2200);
}

/* ---------- IndexedDB ---------- */
function openDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open("clipboard-board", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("cards", { keyPath: "id" });
      r.result.createObjectStore("meta");
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function run(mode, fn) {
  return new Promise((res, rej) => {
    if (!db) return rej(new Error("DB 없음"));
    const t = db.transaction(["cards", "meta"], mode);
    let out;
    fn(t.objectStore("cards"), t.objectStore("meta"), (v) => { out = v; });
    t.oncomplete = () => res(out);
    t.onerror = (ev) => rej((ev.target && ev.target.error) || t.error);
    t.onabort = () => rej(t.error);
  });
}
const dbAll = () => run("readonly", (c, m, set) => { const r = c.getAll(); r.onsuccess = () => set(r.result); });
// 동기화 표시는 여기 한 곳: 화면 쪽 dbPut은 updatedAt·dirty를 찍고, 동기화·복사 기록은 dbPutRaw로 그대로 저장
const dbPutRaw = (card) => run("readwrite", (c) => c.put(card));
const dbPut = (card) => {
  card.updatedAt = Date.now();
  card.dirty = true;
  return dbPutRaw(card).then(syncSoon);
};
const tombsFor = (list) => list.filter((c) => c.remoteSha).map((c) => ({ id: c.id, sha: c.remoteSha }));
function dbDelete(ids) {
  const add = tombsFor(ids.map(byId).filter(Boolean));
  tombs = tombs.filter((t) => !ids.includes(t.id)).concat(add);
  return run("readwrite", (c, m) => { ids.forEach((id) => c.delete(id)); m.put(tombs, "tombstones"); }).then(syncSoon);
}
const metaGet = () => run("readonly", (c, m, set) => {
  const r = m.get("board"), t = m.get("tombstones"), out = [];
  r.onsuccess = () => { out[0] = r.result; };
  t.onsuccess = () => { out[1] = t.result; set(out); };
});
const saveErrMsg = (err) => (err && err.name === "QuotaExceededError" ? MSG.quota : MSG.saveFail);
const persist = (card, quiet) => (quiet ? dbPutRaw(card) : dbPut(card)).catch((e) => notify(saveErrMsg(e), true));
// 저장 실패 시 카드를 before 값으로 되돌리고 다시 그린다. 성공 여부를 돌려준다
async function commit(c, before) {
  try { await dbPut(c); return true; } catch (err) {
    Object.assign(c, before);
    renderCard(c);
    refresh();
    notify(saveErrMsg(err), true);
    return false;
  }
}
const putBoardRaw = () => (db ? run("readwrite", (c, m) => m.put(board, "board")) : Promise.resolve());
// touch: 판 크기가 바뀐 저장만 동기화 대상(확대·정렬·보기·사이드바는 기기마다 다름)
function saveBoard(touch) {
  if (touch) { board.updatedAt = Date.now(); board.dirty = true; }
  return putBoardRaw().then(touch ? syncSoon : undefined).catch((e) => notify(saveErrMsg(e), true));
}

/* ---------- 붙여넣은 HTML 정리 (신뢰하지 않는다) ---------- */
const BAD_TAGS = "script,iframe,frame,frameset,object,embed,link,meta,base,form,input,button,select,textarea,noscript,title,template,foreignObject,animate,set";
const URL_ATTRS = ["href", "src", "xlink:href", "action", "formaction", "data"];
// style 속성·<style>의 url()/@import는 고치지 않는다(고치다 글자가 이어 붙어 우회된다). 외부 요청은 index.html의 CSP가 막는다.
function sanitizeOnce(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(BAD_TAGS).forEach((n) => n.remove());
  doc.querySelectorAll("*").forEach((n) => {
    for (const a of [...n.attributes]) {
      const k = a.name.toLowerCase();
      const v = a.value.replace(/[\u0000- ]/g, "").toLowerCase();
      const bad =
        k.startsWith("on") || k === "ping" || k === "srcdoc" || k === "srcset" || k === "background" || k === "poster" ||
        (URL_ATTRS.includes(k) && /^(javascript:|vbscript:|data:text\/html)/.test(v)) ||
        (k === "src" && !v.startsWith("data:image/"));
      if (bad) n.removeAttribute(a.name);
    }
  });
  doc.querySelectorAll("img:not([src])").forEach((n) => n.remove());
  const body = doc.body;
  if (!body.textContent.trim() && !body.querySelector("img,table")) return "";
  const styles = [...doc.head.querySelectorAll("style")].map((s) => s.outerHTML).join("");
  return styles + body.innerHTML;
}
// 직렬화 결과를 다시 파싱해 같아질 때까지 반복(최대 3회). 안 같아지면 html을 보관하지 않는다
function sanitizeHtml(html) {
  let cur = sanitizeOnce(html);
  for (let i = 0; i < 3; i++) {
    const next = sanitizeOnce(cur);
    if (next === cur) return cur;
    cur = next;
  }
  return "";
}
const tableMatrix = (root) => {
  const t = root.querySelector("table");
  return t ? [...t.rows].map((r) => [...r.cells].map((c) => c.textContent)) : [];
};

/* ---------- 클립보드 -> 카드 내용 ---------- */
async function toPng(blob) {
  if (blob.type === "image/png") return blob;
  const bmp = await createImageBitmap(blob);
  const cv = document.createElement("canvas");
  cv.width = bmp.width; cv.height = bmp.height;
  cv.getContext("2d").drawImage(bmp, 0, 0);
  bmp.close();
  return new Promise((res, rej) => cv.toBlob((b) => (b ? res(b) : rej(new Error("PNG 변환 실패"))), "image/png"));
}
// clip: { html, text, imageBlob } -> { kind, text, html, image } 또는 null
async function toContent(clip) {
  let html = clip.html ? sanitizeHtml(clip.html) : "";
  const text = clip.text || "";
  let image = null;
  if (clip.imageBlob) {
    try { image = await toPng(clip.imageBlob); } catch { image = null; }
  }
  // 웹에서 이미지를 복사하면 글자 없는 <img> HTML이 함께 온다 -> 이미지 카드로
  if (html && image && !/<table[\s>]/i.test(html)) {
    const body = new DOMParser().parseFromString(html, "text/html").body;
    if (!body.textContent.trim()) html = "";
  }
  if (!html && !text.trim() && !image) {
    if (clip.imageBlob) throw new Error("이미지 변환 실패");
    return null;
  }
  const kind = L.kindOf({ html, text, image });
  let t = text;
  if (kind === "table" && !t.trim()) {
    t = L.matrixToTsv(tableMatrix(new DOMParser().parseFromString(html, "text/html").body));
  }
  return { kind, text: t, html: html || null, image };
}
// navigator.clipboard.read() 결과 -> clip. 권한 거부는 안내 문구를 띄우고 null
async function readClipboard() {
  try {
    const clip = { html: "", text: "", imageBlob: null };
    for (const item of await navigator.clipboard.read()) {
      if (item.types.includes("text/html")) clip.html = await (await item.getType("text/html")).text();
      if (item.types.includes("text/plain")) clip.text = await (await item.getType("text/plain")).text();
      const it = item.types.find((t) => t.startsWith("image/"));
      if (it) clip.imageBlob = await item.getType(it);
    }
    return clip;
  } catch (err) {
    notify(err && err.name === "NotAllowedError" ? MSG.denied : MSG.noContent, true);
    return null;
  }
}

/* ---------- 카드 본문 그리기 ---------- */
// ponytail: 이미지 주소를 해제하지 않음(탭을 닫을 때까지 유지), 카드가 수백 장이면 WeakMap 대신 카드 삭제 때 revoke
const urls = new WeakMap();
const urlOf = (blob) => { if (!urls.has(blob)) urls.set(blob, URL.createObjectURL(blob)); return urls.get(blob); };

function fillBody(host, c) {
  host.replaceChildren();
  if (host.shadowRoot) host.shadowRoot.replaceChildren();
  const pic = c.cover || (c.kind === "image" && c.image);
  if (pic) {
    host.dataset.mode = c.cover ? "cover" : "image";
    const i = document.createElement("img");
    i.src = urlOf(pic);
    i.alt = c.name || "";
    host.append(i);
  } else if (c.html) {
    host.dataset.mode = "html";
    const root = host.shadowRoot || host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${SHADOW_CSS}</style><div class="c">${c.html}</div>`; // c.html은 정리를 거친 것
  } else {
    host.dataset.mode = "text";
    host.textContent = c.text;
  }
}

async function measure(content) {
  if (content.kind === "image" && content.image) {
    const bmp = await createImageBitmap(content.image);
    const s = Math.min(1, MAX_W / bmp.width, (MAX_H - HEAD) / bmp.height);
    const size = { w: bmp.width * s, h: bmp.height * s + HEAD };
    bmp.close();
    return fit(size);
  }
  const host = el("div", "card-body measure");
  if (!content.html) host.style.width = "320px";
  fillBody(host, content);
  document.body.append(host);
  const size = content.html
    ? { w: host.scrollWidth + 2, h: host.scrollHeight + HEAD + 2 }
    : { w: 320, h: host.getBoundingClientRect().height + HEAD + 2 };
  host.remove();
  return fit(size);
}
const fit = (s) => ({ w: Math.ceil(clamp(s.w, 220, MAX_W)), h: Math.ceil(clamp(s.h, L.MIN_H, MAX_H)) }); // 재는 쪽의 +2는 카드 테두리, 220은 이름이 보이는 최소 너비

// 색: 자동(null)이면 종류별 색(--head)을 그대로 쓴다. 팔레트는 Lib.COLORS 한 곳, 팔레트 밖(#RRGGBB)은 글자색도 맞춘다
function tint(node, k) {
  const hex = L.colorHex(k);
  if (!hex) return;
  node.dataset.color = k;
  node.style.setProperty("--head", hex);
  if (L.COLORS[k]) return; // 팔레트 색은 기존 모양 그대로
  const light = L.textOn(hex) === "#FFFFFF";
  node.style.setProperty("--ink", L.textOn(hex));
  node.style.setProperty("--ink-sub", light ? "#E8E4F3" : "var(--text-sub)");
  if (light) node.dataset.ink = "light";
}
// 색 견본 한 줄(카드 메뉴·그룹 메뉴·기본값 창 공용): 자동 + 팔레트 + 직접 고르기. palette=true면 색 창용으로 팔레트만. 좌우 화살표로 이동
function swatches(role, cur, pick, palette) {
  const box = el("div", "swatches");
  const now = L.validColor(cur) ? cur : null, custom = now !== null && !L.COLORS[now];
  for (const k of palette ? Object.keys(L.COLORS) : [null, ...Object.keys(L.COLORS)]) {
    const b = el("button", "swatch", k ? "" : "자동");
    b.type = "button";
    b.setAttribute("role", role);
    b.setAttribute("aria-checked", String(k === now));
    b.setAttribute("aria-label", k ? L.COLORS[k].label : "자동 (종류별 색)");
    tint(b, k);
    b.addEventListener("click", () => pick(k));
    box.append(b);
  }
  if (!palette) {
    const b = el("button", "swatch custom");
    b.type = "button";
    b.setAttribute("role", role);
    b.setAttribute("aria-checked", String(custom));
    b.setAttribute("aria-label", "직접 고르기");
    b.title = "직접 고르기";
    if (custom) tint(b, now);
    b.addEventListener("click", async () => {
      closeMenu(true); // 메뉴는 닫고 창을 연다
      const v = await askColor(cur);
      if (v !== null) pick(v);
    });
    box.append(b);
  }
  box.addEventListener("keydown", (e) => {
    const bs = [...box.children], i = bs.indexOf(document.activeElement);
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation(); // 메뉴의 위아래 이동과 섞이지 않게
    bs[(i + (e.key === "ArrowRight" ? 1 : bs.length - 1)) % bs.length].focus();
  });
  return box;
}

/* ---------- 카드 요소 ---------- */
function buildCard(c) {
  const e = el("div", "card" + (c.collapsed ? " collapsed" : ""));
  e.dataset.id = c.id;
  e.dataset.kind = c.kind;
  tint(e, c.color);
  e.tabIndex = 0;
  e.setAttribute("role", "group");
  e.setAttribute("aria-label", `${L.KIND_LABEL[c.kind]} 카드 ${c.name}`);
  const head = el("div", "card-head");
  const cb = el("input", "sel");
  cb.type = "checkbox";
  cb.setAttribute("aria-label", `${c.name} 선택`);
  cb.addEventListener("change", () => toggleSelect(c.id));
  const nameBox = el("span", "name");
  nameBox.append(el("span", "name-text", c.name), icon("pencil"));
  nameBox.lastChild.classList.add("pen");
  const more = iconBtn("more", `${c.name} 더보기`);
  more.addEventListener("click", () => {
    const r = more.getBoundingClientRect();
    openMenu(menuFor(c), r.left, r.bottom, more);
  });
  const fold = iconBtn("chevron", `${c.name} 접기/펴기`);
  fold.classList.add("fold");
  fold.setAttribute("aria-expanded", String(!c.collapsed));
  fold.addEventListener("click", () => { toggleCollapse(c); els.get(c.id).querySelector(".fold").focus(); });
  head.append(cb, icon(c.kind), el("span", "kind", L.KIND_LABEL[c.kind]), nameBox, fold, more);
  const body = el("div", "card-body");
  fillBody(body, c);
  e.append(head, body);
  place(c, e);
  return e;
}
function place(c, e = els.get(c.id)) {
  if (!e) return;
  e.hidden = hiddenCard(c);
  e.style.left = c.x + "px"; e.style.top = c.y + "px";
  e.style.width = c.w + "px"; e.style.height = c.h + "px";
  e.style.zIndex = (c.z || 0) * 2; // 짝수층: 그룹 틀이 자기 그룹 카드 바로 아래(홀수)층에 낀다
}
// 앞뒤 순서(z)는 PC별 로컬 상태: 동기화 표시 없이 저장하고, 동기화로 받아도 덮지 않는다
// 그룹 카드는 먼저 그룹을 통째로 올리고, 그다음 그 카드를 그룹 안에서 맨 위로
function front(c) {
  if (c.group) frontGroup(c.group);
  if (c.z === zTop) return;
  c.z = ++zTop;
  place(c);
  persist(c, true);
  if (c.group) layerFrames();
}
// list를 상대 순서 유지한 채 맨 위 블록으로. 이미 최상위 연속 블록이면 false
function raise(list) {
  const ord = L.topBlock(cards, new Set(list.map((c) => c.id)));
  if (!ord) return false;
  ord.forEach((id) => { const c = byId(id); c.z = ++zTop; place(c); persist(c, true); });
  return true;
}
function frontGroup(name) {
  if (raise(cards.filter((c) => c.group === name))) layerFrames();
}
// 새로 그룹에 들어온 카드(fresh)는 그 그룹 블록의 맨 위로
function joinFront(name, fresh) {
  raise(cards.filter((c) => c.group === name && !fresh.includes(c)));
  raise(fresh);
}
// 틀·이름표 층만 갱신(다시 그리지 않음): 틀은 그룹 최소 z 카드 바로 아래, 이름표는 모든 카드·끌기 중 카드(999999) 위에서 그룹 순서대로
function layerFrames() {
  const r = new Map();
  cards.forEach((c) => { if (c.group) { const q = r.get(c.group) || [Infinity, -Infinity]; q[0] = Math.min(q[0], c.z || 0); q[1] = Math.max(q[1], c.z || 0); r.set(c.group, q); } });
  boardEl.querySelectorAll(".group-frame,.group-label").forEach((n) => {
    const q = r.get(n.dataset.name);
    if (q) n.style.zIndex = n.matches(".group-frame") ? q[0] * 2 - 1 : 1000000 + q[1];
  });
}
function applyZ(m) { // Map(id -> z)에서 바뀐 카드만 반영
  m.forEach((z, id) => { const c = byId(id); if (c.z !== z) { c.z = z; place(c); persist(c, true); } });
  zTop = Math.max(zTop, ...cards.map((c) => c.z || 0));
  layerFrames();
}
function sendGroupBack(name) {
  const ids = new Set(cards.filter((c) => c.group === name).map((c) => c.id));
  applyZ(L.backZ(cards, ids));
}
// 순서만 유지한 채 1..N으로 다시 매김(이름표 z-index에 닿지 않게). 저장은 그 카드가 다음에 저장될 때
function renumberZ() {
  cards.map((c, i) => [c, i]).sort((a, b) => (a[0].z || 0) - (b[0].z || 0) || a[1] - b[1]).forEach(([c], i) => { c.z = i + 1; });
  zTop = cards.length;
}
function sendBack(c) {
  if (c.group) return applyZ(L.sendFirstZ(cards.filter((o) => o.group === c.group), c.id)); // 그룹 안에서만
  const rest = cards.filter((o) => o !== c);
  if (!rest.length || c.z < Math.min(...rest.map((o) => o.z))) return;
  c.z = Math.min(...rest.map((o) => o.z)) - 1;
  if (c.z < 0) { // 0 미만이면 이 카드를 맨 밑으로 두고 전체를 다시 매김
    c.z = -1;
    renumberZ();
    cards.forEach((o) => { place(o); persist(o, true); });
    return;
  }
  place(c);
  persist(c, true);
}
function renderCard(c) {
  const old = els.get(c.id);
  const e = buildCard(c);
  if (old) {
    const hadFocus = document.activeElement === old;
    old.replaceWith(e);
    if (hadFocus) e.focus();
  } else boardEl.append(e);
  els.set(c.id, e);
}
function renderAllCards() {
  boardEl.replaceChildren();
  els.clear();
  cards.forEach(renderCard);
}

/* ---------- 목록·빈 화면·선택 ---------- */
const listed = (c) => L.matchCard(c, query) && (focusGroup === null || c.group === focusGroup); // 목록에 나오는 카드
function emptyInfo() {
  if (loadError) return { msg: MSG.loadFail, retry: true };
  if (!cards.length) return { msg: MSG.empty };
  if (!cards.some(listed)) return { msg: MSG.noResult };
  return null;
}
function buildItem(c) {
  const li = el("li", "item");
  li.dataset.id = c.id;
  const cb = el("input", "sel");
  cb.type = "checkbox";
  cb.setAttribute("aria-label", `${c.name} 선택`);
  cb.addEventListener("change", () => toggleSelect(c.id));
  const main = el("button", "item-main");
  main.type = "button";
  main.dataset.kind = c.kind;
  tint(main, c.color);
  main.append(icon(c.kind), el("span", "chip", L.KIND_LABEL[c.kind]), el("span", "item-name", c.name));
  main.addEventListener("click", () => activate(c));
  const view = iconBtn("target", `${c.name} 카드 보기`);
  view.title = `${c.name} 카드 보기`;
  view.addEventListener("click", () => showCard(c));
  const more = iconBtn("more", `${c.name} 더보기`);
  more.addEventListener("click", () => {
    const r = more.getBoundingClientRect();
    openMenu(menuFor(c), r.left, r.bottom, more);
  });
  li.addEventListener("contextmenu", (e) => { e.preventDefault(); openMenu(menuFor(c), e.clientX, e.clientY, main); });
  li.append(cb, main, view, more);
  return li;
}
// 그룹 머리줄(줄 전체가 접기 버튼 + 그룹 메뉴 버튼) + 그 아래 항목. name null = 그룹 없음
function buildGroup(name, items) {
  const key = name ?? "", searching = query.trim().length >= 2; // 검색 중에는 접혀 있어도 펼쳐서 보여 준다
  const li = el("li", "list-group"), head = el("div", "group-head");
  const tog = el("button", "group-toggle");
  tog.type = "button";
  tog.append(icon("chevron"));
  const hex = name !== null && L.colorHex(board.groups[name]?.color);
  if (hex) { // 그룹 색 점(색이 있을 때만)
    const dot = el("span", "group-dot");
    dot.style.background = hex;
    dot.setAttribute("aria-hidden", "true");
    tog.append(dot);
  }
  tog.append(el("span", "group-name", name ?? "그룹 없음"), el("span", "group-count", `${items.length}개`));
  const ul = el("ul", "group-items");
  ul.append(...items.map(buildItem));
  const sync = () => {
    const open = searching || !closedGroups.has(key);
    tog.setAttribute("aria-expanded", String(open));
    ul.hidden = !open;
  };
  tog.addEventListener("click", () => {
    if (closedGroups.has(key)) closedGroups.delete(key); else closedGroups.add(key);
    saveClosed();
    sync();
  });
  sync();
  head.append(tog);
  if (name !== null) {
    const eye = iconBtn("eye", `${name}만 보기`);
    eye.classList.add("eye");
    eye.title = `${name}만 보기`;
    eye.dataset.group = name;
    eye.setAttribute("aria-pressed", String(focusGroup === name));
    eye.addEventListener("click", () => {
      setFocus(name);
      [...$("list").querySelectorAll(".eye")].find((b) => b.dataset.group === name)?.focus(); // 목록을 다시 그리므로 초점 되돌리기
    });
    const more = iconBtn("more", `${name} 그룹 더보기`);
    more.addEventListener("click", () => {
      const r = more.getBoundingClientRect();
      openMenu(groupMenu(name), r.left, r.bottom, more);
    });
    head.append(eye, more);
  }
  li.append(head, ul);
  return li;
}
// 카드가 없어진 그룹의 부가 정보를 지운다. 정리만으로는 dirty를 찍지 않는다(동기화를 돌리지 않음)
function pruneGroups() {
  if (sync.running) return; // 동기화 중엔 board.json이 카드보다 먼저 와 있을 수 있어 건너뛴다(끝난 뒤 정리)
  const have = new Set(cards.map((c) => c.group));
  let n = 0;
  for (const k of Object.keys(board.groups)) if (!have.has(k)) { delete board.groups[k]; n++; }
  if (n) putBoardRaw().catch(() => {});
}
function refresh() {
  if (!loadError) pruneGroups();
  if (focusGroup !== null && !cards.some((c) => c.group === focusGroup)) focusGroup = null; // 그룹이 비면 자동 해제
  const shown = L.sortCards(cards.filter(listed), board.sort);
  $("list").replaceChildren(...(cards.some((c) => c.group) ? L.groupCards(shown).map((x) => buildGroup(x.name, x.cards)) : shown.map(buildItem)));
  $("focus-chip").hidden = focusGroup === null;
  if (focusGroup !== null) $("focus-label").textContent = `"${focusGroup}"만 보는 중`;
  const info = emptyInfo();
  for (const [box, p] of [[$("list-empty"), $("list-empty")], [$("board-empty"), $("board-empty").querySelector("p")]]) {
    box.hidden = !info;
    if (info) { p.textContent = info.msg; box.dataset.state = info.msg === MSG.empty ? "empty" : "other"; }
  }
  $("retry").hidden = !(info && info.retry);
  els.forEach((e, id) => e.classList.toggle("dim", !listed(byId(id)))); // 검색·그룹만 보기 중 하나라도 해당하면 흐림
  updateSelectUI();
  drawMinimap();
  drawFrames();
}
function updateSelectUI() {
  document.body.classList.toggle("selecting", selectMode);
  $("btn-select").setAttribute("aria-pressed", String(selectMode));
  $("select-tools").hidden = !selectMode;
  document.querySelectorAll("[data-id]").forEach((n) => {
    const on = selected.has(n.dataset.id);
    n.classList.toggle("selected", on);
    n.querySelector(".sel").checked = on;
  });
  const shown = cards.filter(listed);
  const all = shown.length > 0 && shown.every((c) => selected.has(c.id));
  const searching = query.trim().length >= 2;
  $("btn-select-all").textContent = all ? "선택 해제" : `${searching ? "검색된" : "전체"} ${shown.length}개 선택`;
  $("btn-select-all").disabled = !shown.length;
  $("btn-delete-sel").textContent = `선택 삭제 (${selected.size})`;
  $("btn-delete-sel").disabled = !selected.size;
  $("btn-group-sel").textContent = `그룹 지정 (${selected.size})`;
  $("btn-group-sel").disabled = !selected.size;
  $("btn-clear").disabled = !cards.length;
}
function toggleSelect(id) {
  if (selected.has(id)) selected.delete(id); else selected.add(id);
  updateSelectUI();
}
const activate = (c) => (selectMode ? toggleSelect(c.id) : copyCard(c));

/* ---------- 복사 ---------- */
// 서식이 걸러지지 않게 copy 이벤트로 원문 HTML을 넣는 방식을 1순위로 쓴다
function execCopyHtml(card) {
  let done = false;
  const h = (e) => {
    e.clipboardData.setData("text/html", card.html);
    e.clipboardData.setData("text/plain", card.text);
    e.preventDefault();
    done = true;
  };
  document.addEventListener("copy", h, { once: true });
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  document.removeEventListener("copy", h);
  return ok && done;
}
async function copyCard(card) {
  try {
    if (card.html) {
      if (!execCopyHtml(card)) {
        const parts = { "text/html": new Blob([card.html], { type: "text/html" }), "text/plain": new Blob([card.text], { type: "text/plain" }) };
        if (card.image) parts["image/png"] = card.image;
        await navigator.clipboard.write([new ClipboardItem(parts)]);
      }
    } else if (card.image) {
      const parts = { "image/png": card.image };
      if (card.text.trim()) parts["text/plain"] = new Blob([card.text], { type: "text/plain" });
      await navigator.clipboard.write([new ClipboardItem(parts)]);
    } else {
      await navigator.clipboard.writeText(card.text);
    }
  } catch {
    notify(MSG.copyFail, true);
    return;
  }
  card.copiedAt = Date.now();
  persist(card, true); // 복사 기록만으로는 동기화(이미지 다시 올리기)를 일으키지 않는다
  document.querySelectorAll(`[data-id="${CSS.escape(card.id)}"]`).forEach((n) => {
    n.classList.add("copied");
    setTimeout(() => n.classList.remove("copied"), 1500);
  });
  notify(`복사됨: ${card.name}`);
  if (board.sort === "copied") refresh();
}

/* ---------- 카드 만들기 ---------- */
async function addFromClip(clip, pt) {
  let content, size;
  try {
    content = await toContent(clip);
    if (!content) return notify(MSG.noContent, true);
    size = await measure(content);
  } catch { return notify(MSG.imageFail, true); }
  const now = Date.now();
  const card = {
    id: crypto.randomUUID(), name: L.autoName(content.kind, new Date()), ...content, cover: null,
    color: board.defColor ?? null, collapsed: !!board.defCollapsed, group: null,
    ...L.clampCard({ x: pt.x, y: pt.y, ...size }, board.width, board.height), createdAt: now, copiedAt: null, z: ++zTop,
    updatedAt: now, remoteSha: null, dirty: true,
  };
  try { await dbPut(card); } catch (err) { return notify(saveErrMsg(err), true); }
  cards.push(card);
  renderCard(card);
  refresh();
  startRename(card);
}
// 마지막 포인터가 지금 보이는 범위 안이면 그 위치, 아니면 보이는 범위의 가운데
function pointNow() {
  const z = board.zoom, l = viewport.scrollLeft / z, t = viewport.scrollTop / z;
  const w = viewport.clientWidth / z, h = viewport.clientHeight / z, p = lastPoint;
  if (p && p.x >= l && p.x <= l + w && p.y >= t && p.y <= t + h) return p;
  return { x: l + w / 2 - 100, y: t + h / 2 - 60 };
}

document.addEventListener("paste", (e) => {
  if (document.querySelector("dialog[open]")) return;
  if (e.target.closest && e.target.closest("input,textarea,[contenteditable]")) return;
  e.preventDefault();
  if (board.view !== "board") setView("board"); // 목록 보기면 판으로 돌아와 보이는 범위를 잰다
  const cd = e.clipboardData;
  addFromClip({
    html: cd.getData("text/html"), text: cd.getData("text/plain"),
    imageBlob: [...cd.files].find((f) => f.type.startsWith("image/")) || null,
  }, pointNow());
});
$("btn-paste").addEventListener("click", async () => {
  const clip = await readClipboard();
  if (!clip) return;
  const r = viewport.getBoundingClientRect();
  addFromClip(clip, {
    x: (viewport.scrollLeft + r.width / 2) / board.zoom - 100,
    y: (viewport.scrollTop + r.height / 2) / board.zoom - 60,
  });
});
viewport.addEventListener("dragover", (e) => {
  if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault();
});
viewport.addEventListener("drop", (e) => {
  const files = [...(e.dataTransfer?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  const imgs = files.filter((f) => f.type.startsWith("image/"));
  if (!imgs.length) return notify(MSG.noContent, true);
  const p = toBoard(e);
  imgs.forEach((f, i) => addFromClip({ html: "", text: "", imageBlob: f }, { x: p.x + i * 20, y: p.y + i * 20 }));
});
function toBoard(e) {
  const r = boardEl.getBoundingClientRect();
  return { x: (e.clientX - r.left) / board.zoom, y: (e.clientY - r.top) / board.zoom };
}

/* ---------- 포인터: 이동·크기·판 끌기 ---------- */
const CURSORS = { n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", ne: "nesw-resize", sw: "nesw-resize", nw: "nwse-resize", se: "nwse-resize" };
function dirAt(e, ce) {
  const r = ce.getBoundingClientRect(), t = 8, x = e.clientX - r.left, y = e.clientY - r.top;
  const v = ce.classList.contains("collapsed") ? "" : y < t ? "n" : y > r.height - t ? "s" : ""; // 접힌 카드는 위아래 크기 조절 없음
  return v + (x < t ? "w" : x > r.width - t ? "e" : "");
}
viewport.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  if (e.target === viewport && (e.offsetX > viewport.clientWidth || e.offsetY > viewport.clientHeight)) return; // 스크롤바
  const lb = e.target.closest(".group-label");
  if (lb) { // 이름표: 끌면 그룹 전체 이동, 끌지 않고 놓으면 메뉴
    if (e.target.closest(".gl-fold")) return;
    frontGroup(lb.dataset.name);
    const list = cards.filter((c) => c.group === lb.dataset.name);
    const nodes = [...boardEl.querySelectorAll(".group-frame,.group-label")].filter((n) => n.dataset.name === lb.dataset.name).map((n) => ({ n, name: n.dataset.name, sel: n.matches(".group-frame") ? ".group-frame" : ".group-label", l: parseFloat(n.style.left), t: parseFloat(n.style.top) }));
    g = { mode: "gmove", list, nodes, o: list.map((c) => ({ x: c.x, y: c.y })), main: lb.querySelector(".gl-main"), sx: e.clientX, sy: e.clientY, moved: false };
    viewport.setPointerCapture(e.pointerId); // 끄는 동안 누른 이름표를 지우면 브라우저가 잡기를 놓으므로, 끄는 중엔 틀·이름표를 다시 그리지 않고 옮기기만 한다
    return;
  }
  const ce = e.target.closest(".card");
  if (!ce) {
    if (e.target === viewport || e.target === sizer || e.target === boardEl) {
      g = { mode: "pan", sx: e.clientX, sy: e.clientY, sl: viewport.scrollLeft, st: viewport.scrollTop };
      viewport.setPointerCapture(e.pointerId);
      viewport.classList.add("panning");
    }
    return;
  }
  if (e.target.closest("button,input")) return;
  const c = byId(ce.dataset.id);
  const dir = dirAt(e, ce);
  g = {
    mode: dir ? "resize" : "move", dir, c, ce, sx: e.clientX, sy: e.clientY,
    o: { x: c.x, y: c.y, w: c.w, h: c.h }, moved: false,
    click: selectMode || !!e.target.closest(".card-body") || !!c.collapsed, // 접힌 카드는 머리줄 클릭도 복사
  };
  front(c);
  ce.setPointerCapture(e.pointerId);
});
viewport.addEventListener("pointermove", (e) => {
  lastPoint = toBoard(e);
  if (!g) {
    const ce = e.target.closest && e.target.closest(".card");
    if (ce && !e.target.closest("button,input")) ce.style.setProperty("--cur", CURSORS[dirAt(e, ce)] || "");
    return;
  }
  const dx = e.clientX - g.sx, dy = e.clientY - g.sy;
  if (g.mode === "pan") {
    viewport.scrollLeft = g.sl - dx;
    viewport.scrollTop = g.st - dy;
    return;
  }
  if (!g.moved) {
    if (Math.hypot(dx, dy) <= 4) return; // 4px 넘게 움직여야 이동, 그 전에 놓으면 클릭
    g.moved = true;
    if (g.ce) g.ce.classList.add("dragging");
  }
  if (g.mode === "gmove") return shiftCards(g.list, g.o, dx / board.zoom, dy / board.zoom, g.nodes);
  const z = board.zoom, c = g.c, o = g.o, W = board.width, H = board.height;
  if (g.mode === "move") {
    c.x = clamp(o.x + dx / z, 0, W - c.w);
    c.y = clamp(o.y + dy / z, 0, H - c.h);
    g.shift = e.shiftKey;
  } else {
    let { x, y, w, h } = o;
    const d = g.dir;
    if (d.includes("e")) w = o.w + dx / z;
    if (d.includes("s")) h = o.h + dy / z;
    if (d.includes("w")) { w = o.w - dx / z; x = o.x + o.w - w; }
    if (d.includes("n")) { h = o.h - dy / z; y = o.y + o.h - h; }
    if (w < L.MIN_W) { if (d.includes("w")) x -= L.MIN_W - w; w = L.MIN_W; }
    if (h < L.MIN_H) { if (d.includes("n")) y -= L.MIN_H - h; h = L.MIN_H; }
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    if (x + w > W) w = W - x;
    if (y + h > H) h = H - y;
    Object.assign(c, { x, y, w, h });
  }
  place(c);
  drawMinimap();
  if (c.group) frameSoon();
  markDrop();
});
let frameRaf = 0;
const frameSoon = () => { if (!frameRaf) frameRaf = requestAnimationFrame(() => { frameRaf = 0; drawFrames(); }); }; // 끌기 중엔 프레임당 한 번만
// 그룹 카드 전체를 같은 만큼 옮긴다(o: 시작 위치들). 이동량을 한 번에 clamp해 배치가 찌그러지지 않게 한다
function shiftCards(list, o, dx, dy, nodes) {
  const W = board.width, H = board.height;
  dx = clamp(dx, -Math.min(...o.map((p) => p.x)), W - Math.max(...list.map((c, i) => o[i].x + c.w)));
  dy = clamp(dy, -Math.min(...o.map((p) => p.y)), H - Math.max(...list.map((c, i) => o[i].y + c.h)));
  list.forEach((c, i) => { c.x = o[i].x + dx; c.y = o[i].y + dy; place(c); });
  drawMinimap();
  if (nodes) {
    for (const o of nodes) { // 끄는 중 refresh로 틀·이름표가 교체될 수 있어 떨어진 요소는 다시 찾는다
      if (!o.n.isConnected) o.n = [...boardEl.querySelectorAll(o.sel)].find((m) => m.dataset.name === o.name) || o.n;
      o.n.style.left = o.l + dx + "px"; o.n.style.top = o.t + dy + "px";
    }
  } else drawFrames();
}
// Shift를 누르고 끄는 중이면 놓았을 때 들어갈 그룹(없으면 null), Shift가 아니면 undefined
function dropTarget() {
  return g && g.mode === "move" && g.moved && g.shift && lastPoint ? L.dropGroup(lastPoint, dropBoxes(g.c, g.o)) : undefined;
}
// 끌고 있는 카드를 뺀 틀들. 접힌 그룹은 이름표 자리. 자기 하나뿐인 그룹은 끌기 시작 때 자기 자리(o)의 상자
function dropBoxes(skip, o) {
  const out = [];
  for (const { name, cards: list } of L.groupCards(cards)) {
    const rest = list.filter((c) => c !== skip);
    if (name === null) continue;
    if (!rest.length) { if (o && skip.group === name) out.push({ name, ...groupBox([{ ...skip, x: o.x, y: o.y }]) }); continue; }
    if (!closedGroup(name)) { out.push({ name, ...groupBox(rest) }); continue; }
    const lb = [...boardEl.querySelectorAll(".group-label")].find((n) => n.dataset.name === name);
    if (lb) out.push({ name, x: lb.offsetLeft, y: lb.offsetTop, w: lb.offsetWidth, h: lb.offsetHeight });
  }
  return out;
}
// 끄는 중 대상 틀 강조(.drop), 그룹에서 빠질 카드는 원래 틀을 흐리게(.leave)와 카드 표시(.leaving)
function markDrop() {
  const t = dropTarget(), from = g && g.c && g.c.group;
  boardEl.querySelectorAll(".group-frame,.group-label.closed").forEach((n) => {
    n.classList.toggle("drop", t != null && n.dataset.name === t);
    n.classList.toggle("leave", t !== undefined && !!from && n.dataset.name === from && t !== from && n.classList.contains("group-frame"));
  });
  if (g && g.ce) g.ce.classList.toggle("leaving", t === null && !!from);
}
document.addEventListener("keydown", (e) => { if (e.key === "Shift" && g && g.mode === "move") { g.shift = true; markDrop(); } });
document.addEventListener("keyup", (e) => { if (e.key === "Shift" && g && g.mode === "move") { g.shift = false; markDrop(); } });
function endPointer(e) {
  if (!g) return;
  const gg = g;
  g = null;
  if (gg.mode === "pan") return viewport.classList.remove("panning");
  if (gg.mode === "gmove") {
    if (!gg.moved) { if (e.type === "pointerup") openGroupMenu(gg.main); }
    else { drawFrames(); gg.list.forEach((c, i) => { if (c.x !== gg.o[i].x || c.y !== gg.o[i].y) commit(c, { x: gg.o[i].x, y: gg.o[i].y }); }); }
    return;
  }
  gg.ce.classList.remove("dragging", "leaving");
  if (gg.moved && gg.mode === "move" && e.type === "pointerup" && e.shiftKey) { // Shift+놓기: 그룹에 넣기/빼기
    const c = gg.c, from = c.group || null, to = L.dropGroup(toBoard(e), dropBoxes(c, gg.o));
    if (to !== from) {
      c.group = to;
      if (to) joinFront(to, [c]);
      refresh();
      notify(to ? `'${to}' 그룹에 넣었습니다` : "그룹에서 뺐습니다");
      return commit(c, { x: gg.o.x, y: gg.o.y, group: from });
    }
  }
  if (gg.moved) { if (gg.c.group) drawFrames(); persist(gg.c); }
  else if (gg.mode === "move" && gg.click && e.type === "pointerup") activate(gg.c);
  markDrop();
}
viewport.addEventListener("pointerup", endPointer);
viewport.addEventListener("pointercancel", endPointer);
// 붙여넣은 내용(Shadow root 안)의 링크로 페이지가 이동하지 않게. href는 지우지 않는다
const blockLink = (ev) => {
  if (ev.composedPath().some((n) => n.matches && n.matches("a[href],area[href]") && n.getRootNode() instanceof ShadowRoot)) ev.preventDefault();
};
document.addEventListener("click", blockLink, true);
document.addEventListener("auxclick", blockLink, true);
boardEl.addEventListener("dblclick", (e) => {
  const ce = e.target.closest(".card");
  if (!ce || e.target.closest("button,input")) return;
  if (e.clientY <= ce.querySelector(".card-head").getBoundingClientRect().bottom) startRename(byId(ce.dataset.id));
});
boardEl.addEventListener("contextmenu", (e) => {
  const lb = e.target.closest(".group-label");
  if (lb) { e.preventDefault(); frontGroup(lb.dataset.name); return openMenu(groupMenu(lb.dataset.name), e.clientX, e.clientY, lb.querySelector(".gl-main")); }
  const ce = e.target.closest(".card");
  if (!ce) return;
  e.preventDefault();
  openMenu(menuFor(byId(ce.dataset.id)), e.clientX, e.clientY, ce);
});

/* ---------- 키보드 (카드에 초점) ---------- */
boardEl.addEventListener("keydown", (e) => {
  const ce = e.target;
  if (ce.classList && ce.classList.contains("gl-main")) { // 그룹 이름표: 방향키로 그룹 이동(카드와 같은 10px), Enter/Space는 메뉴(버튼 기본 동작)
    const k = e.key, name = ce.closest(".group-label").dataset.name;
    if (k === "ContextMenu" || (e.shiftKey && k === "F10")) { e.preventDefault(); openGroupMenu(ce); }
    else if (k.startsWith("Arrow") && !e.shiftKey) { // Shift+방향키는 카드 크기 조절용이라 그룹에는 없다
      e.preventDefault();
      frontGroup(name);
      const list = cards.filter((c) => c.group === name), o = list.map((c) => ({ x: c.x, y: c.y }));
      shiftCards(list, o, k === "ArrowRight" ? 10 : k === "ArrowLeft" ? -10 : 0, k === "ArrowDown" ? 10 : k === "ArrowUp" ? -10 : 0);
      list.forEach((c, i) => { if (c.x !== o[i].x || c.y !== o[i].y) commit(c, o[i]); });
    }
    return;
  }
  if (!ce.classList || !ce.classList.contains("card")) return;
  const c = byId(ce.dataset.id);
  const k = e.key;
  if (/^(Enter|F2|ContextMenu|F10|Arrow)/.test(k)) front(c);
  if (k === "Enter") { e.preventDefault(); activate(c); }
  else if (k === "F2") { e.preventDefault(); startRename(c); }
  else if (k === "Delete") { e.preventDefault(); deleteWithConfirm([c]); }
  else if (k === "ContextMenu" || (e.shiftKey && k === "F10")) {
    e.preventDefault();
    const r = ce.getBoundingClientRect();
    openMenu(menuFor(c), r.left + 8, r.top + 8, ce);
  } else if (k.startsWith("Arrow")) {
    e.preventDefault();
    const dx = k === "ArrowRight" ? 10 : k === "ArrowLeft" ? -10 : 0;
    const dy = k === "ArrowDown" ? 10 : k === "ArrowUp" ? -10 : 0;
    if (e.shiftKey) {
      c.w = clamp(c.w + dx, L.MIN_W, board.width - c.x);
      if (!c.collapsed) c.h = clamp(c.h + dy, L.MIN_H, board.height - c.y);
    } else {
      c.x = clamp(c.x + dx, 0, board.width - c.w);
      c.y = clamp(c.y + dy, 0, board.height - c.h);
    }
    place(c);
    drawMinimap();
    drawFrames();
    ce.scrollIntoView({ block: "nearest", inline: "nearest" });
    persist(c);
  }
});

/* ---------- 이름 수정 ---------- */
function startRename(c) {
  if (board.view !== "board") setView("board");
  const e = els.get(c.id);
  if (!e) return;
  const text = e.querySelector(".name-text");
  const inp = el("input", "name-input");
  inp.type = "text";
  inp.value = c.name;
  inp.setAttribute("aria-label", "카드 이름");
  text.replaceWith(inp);
  inp.focus();
  inp.select();
  let done = false;
  const finish = (save, refocus) => {
    if (done) return;
    done = true;
    const v = inp.value.trim();
    const before = { name: c.name }, changed = save && v && v !== c.name;
    if (changed) c.name = v;
    renderCard(c); // 빈 이름이면 원래 이름 그대로
    refresh();
    if (refocus) els.get(c.id).focus();
    if (changed) commit(c, before);
  };
  inp.addEventListener("keydown", (ev) => {
    if (ev.isComposing) return;
    if (ev.key === "Enter") { ev.preventDefault(); finish(true, true); }
    else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); finish(false, true); }
  });
  inp.addEventListener("blur", () => finish(true, false));
}

/* ---------- 메뉴 ---------- */
let menuRet = null;
function toggleCollapse(c) {
  const before = { collapsed: !!c.collapsed };
  c.collapsed = !c.collapsed;
  renderCard(c);
  drawMinimap();
  drawFrames();
  commit(c, before);
}
function setColor(c, k) {
  const before = { color: c.color ?? null };
  if (before.color === k) return;
  c.color = k;
  renderCard(c);
  refresh();
  drawMinimap();
  commit(c, before);
}
function menuFor(c) {
  const items = [
    { label: "내용 보기", run: () => openViewer(c) },
    { label: "복사", run: () => copyCard(c) },
    { label: c.collapsed ? "펴기" : "접기", run: () => toggleCollapse(c) },
    { label: "이름 변경", run: () => { showCard(c); startRename(c); } },
    { label: "그룹 지정…", run: () => assignGroup([c]) },
    { label: "맨 뒤로 보내기", run: () => sendBack(c) },
    { label: "표지 변경", run: () => { coverTarget = c; $("file-cover").click(); } },
  ];
  if (c.cover) items.push({ label: "표지 제거", run: () => { const before = { cover: c.cover }; c.cover = null; renderCard(c); refresh(); commit(c, before); } });
  items.push({ swatch: true, cur: c.color, run: (k) => setColor(c, k) });
  items.push({ label: "삭제", danger: true, run: () => deleteWithConfirm([c]) });
  return items;
}
function openMenu(items, x, y, ret) {
  closeMenu(false);
  menu.replaceChildren();
  for (const it of items) {
    if (it.swatch) {
      const sw = swatches("menuitemradio", it.cur, (k) => { closeMenu(true); it.run(k); });
      if (!it.title) { menu.append(sw); continue; }
      const wrap = el("div", "menu-sw");
      wrap.append(el("div", "menu-title", it.title), sw);
      menu.append(wrap);
      continue;
    }
    const b = el("button", "menu-item" + (it.danger ? " danger" : ""), it.label);
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.addEventListener("click", () => { closeMenu(true); it.run(); });
    menu.append(b);
  }
  topHost().append(menu);
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  // 화면 밖으로 넘치면 방향을 바꾼다
  menu.style.left = Math.max(0, x + r.width > innerWidth ? x - r.width : x) + "px";
  menu.style.top = Math.max(0, y + r.height > innerHeight ? y - r.height : y) + "px";
  menuRet = ret;
  menu.firstChild.focus();
}
function closeMenu(restore) {
  if (menu.hidden) return;
  menu.hidden = true;
  if (restore && menuRet && menuRet.isConnected) menuRet.focus();
}
menu.addEventListener("keydown", (e) => {
  const items = [...menu.children]; // 색 견본 줄은 한 칸으로 치고, 들어갈 땐 선택된 색에 초점
  const i = items.findIndex((r) => r.contains(document.activeElement));
  const go = (r) => (r.matches("button") ? r : r.querySelector('[aria-checked="true"]')).focus();
  if (e.key === "ArrowDown") go(items[(i + 1) % items.length]);
  else if (e.key === "ArrowUp") go(items[(i - 1 + items.length) % items.length]);
  else if (e.key === "Home") go(items[0]);
  else if (e.key === "End") go(items[items.length - 1]);
  else if (e.key === "Escape") { e.stopPropagation(); closeMenu(true); }
  else if (e.key === "Tab") closeMenu(false);
  else return;
  e.preventDefault();
});
document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(false); }, true);
window.addEventListener("resize", () => closeMenu(false));

/* ---------- 그룹 ---------- */
// 그룹은 따로 저장하지 않고 카드들의 group 값에서 만든다
const grpDlg = $("group-dlg");
// -> 입력한 이름(비면 ""), 취소는 null. renaming: 이름 변경 모드(value 그룹은 목록에서 뺌)
let gsRows = [], gsActive = -1, gsTouched = false; // gsTouched: 글자를 고치기 전에는 걸러내지 않고 전부 보여 준다
function gsRender() {
  const gl = $("g-list"), name = $("g-name"), q = gsTouched ? name.value.trim() : "", ql = q.toLowerCase(), cur = grpDlg.dataset.cur, self = grpDlg.dataset.self;
  const all = L.groupCards(cards).filter((x) => x.name !== null && x.name !== self);
  const rows = all.filter((x) => x.name.toLowerCase().includes(ql)).map((x) => ({ name: x.name, count: x.cards.length }));
  const nm = L.cleanGroup(q);
  if (nm && !all.some((x) => x.name === nm)) rows.unshift({ name: nm, add: true });
  gsRows = rows;
  gsActive = Math.min(gsActive, rows.length - 1);
  gl.replaceChildren(...rows.map((r, i) => {
    const o = el("div", "g-opt" + (r.add ? " add" : ""));
    o.id = "g-o" + i;
    o.setAttribute("role", "option");
    o.setAttribute("aria-selected", String(!r.add && r.name === cur));
    if (r.add) {
      o.append(icon("plus"), el("span", "g-name", `'${r.name}' 새 그룹 만들기`));
    } else {
      const dot = el("span", "group-dot"), hex = L.colorHex(board.groups[r.name]?.color);
      if (hex) dot.style.background = hex; else dot.classList.add("plain");
      dot.setAttribute("aria-hidden", "true");
      const nmEl = el("span", "g-name"), k = ql ? r.name.toLowerCase().indexOf(ql) : -1;
      if (k < 0) nmEl.append(r.name);
      else nmEl.append(r.name.slice(0, k), el("b", "", r.name.slice(k, k + ql.length)), r.name.slice(k + ql.length));
      o.append(dot, nmEl);
      if (r.name === cur) o.append(icon("check"), el("span", "g-sub", "현재"));
      o.append(el("span", "g-sub", self ? `합치기 · ${r.count}개` : `${r.count}개`));
    }
    return o;
  }));
  gl.hidden = !rows.length;
  $("g-cap").hidden = !all.length;
  $("g-none").hidden = !!all.length || !!self;
  gsMark();
}
function gsMark() {
  const gl = $("g-list");
  [...gl.children].forEach((o, i) => o.classList.toggle("active", i === gsActive));
  const a = gl.children[gsActive];
  $("g-name").setAttribute("aria-activedescendant", a ? a.id : "");
  if (a) a.scrollIntoView({ block: "nearest" });
}
function askGroup(title, desc, value, canRemove, renaming) {
  return new Promise((res) => {
    $("g-title").textContent = title;
    $("g-desc").textContent = desc;
    $("g-name").value = value;
    $("g-remove").hidden = !canRemove;
    $("g-help").textContent = "최대 30자";
    grpDlg.dataset.cur = renaming ? "" : value;
    grpDlg.dataset.self = renaming ? value : "";
    gsActive = -1;
    gsTouched = false;
    gsRender();
    grpDlg.returnValue = "cancel";
    grpDlg.addEventListener("close", () => res(grpDlg.returnValue === "ok" ? $("g-name").value : grpDlg.returnValue === "remove" ? "" : null), { once: true });
    grpDlg.showModal();
    $("g-name").select();
  });
}
$("g-ok").addEventListener("click", () => grpDlg.close("ok"));
$("g-remove").addEventListener("click", () => grpDlg.close("remove"));
$("g-cancel").addEventListener("click", () => grpDlg.close("cancel"));
$("g-name").addEventListener("input", () => { gsTouched = true; gsActive = -1; gsRender(); });
$("g-list").addEventListener("click", (e) => {
  const o = e.target.closest(".g-opt");
  if (!o) return;
  $("g-name").value = gsRows[[...$("g-list").children].indexOf(o)].name;
  grpDlg.close("ok");
});
$("g-name").addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  if (e.key === "Enter") {
    e.preventDefault();
    if (gsRows[gsActive]) $("g-name").value = gsRows[gsActive].name;
    grpDlg.close("ok");
  } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && gsRows.length) {
    e.preventDefault();
    const n = gsRows.length, d = e.key === "ArrowDown" ? 1 : -1;
    gsActive = gsActive < 0 ? (d > 0 ? 0 : n - 1) : (gsActive + d + n) % n;
    gsMark();
  }
});
// 카드마다 commit. 이미 그 그룹이면 건너뜀
function setGroup(list, name) {
  list = list.filter((c) => byId(c.id) === c); // 창이 열린 사이 동기화로 지워진 카드는 되살리지 않음
  const g = L.cleanGroup(name), todo = list.filter((c) => (c.group || null) !== g);
  const befores = todo.map((c) => ({ group: c.group || null }));
  todo.forEach((c) => { c.group = g; });
  if (g) joinFront(g, todo);
  refresh();
  todo.forEach((c, i) => commit(c, befores[i]));
}
async function assignGroup(list) {
  const names = new Set(list.map((c) => c.group || null));
  const v = await askGroup("그룹 지정", list.length === 1 ? `"${list[0].name}" 카드` : `카드 ${list.length}개`, names.size === 1 ? [...names][0] || "" : "", list.some((c) => c.group));
  if (v !== null) setGroup(list, v);
}
async function renameGroup(name) {
  const list = cards.filter((c) => c.group === name);
  const g = L.cleanGroup(await askGroup("그룹 이름 변경", `"${name}" 그룹 (카드 ${list.length}개). 다른 그룹과 같은 이름으로 바꾸면 합쳐집니다.`, name, false, true));
  if (!g || g === name) return;
  if (focusGroup === name) focusGroup = g;
  closedGroups.delete(name);
  saveClosed();
  moveGroupInfo(name, g);
  setGroup(list, g);
}
async function ungroup(name) {
  const list = cards.filter((c) => c.group === name);
  const r = await ask("그룹 풀기", `"${name}" 그룹을 풉니다. 카드 ${list.length}개는 지워지지 않고 그룹 없음으로 옮겨집니다.`, [CANCEL, { label: "그룹 풀기", value: "ok" }]);
  if (r !== "ok") return;
  closedGroups.delete(name);
  saveClosed();
  moveGroupInfo(name, null);
  setGroup(list, null);
}
// 그룹별 부가 정보(board.groups): 색·판에서 접힘. 동기화 대상이라 saveBoard(true)
const closedGroup = (name) => !!name && board.groups[name]?.closed === true;
const hiddenCard = (c) => closedGroup(c.group);
function setGroupInfo(name, patch) {
  const cur = { color: null, closed: false, ...board.groups[name], ...patch };
  if (cur.color || cur.closed) board.groups[name] = cur; else delete board.groups[name];
  saveBoard(true);
}
// 이름을 바꾸거나(합치면 받는 쪽 정보를 유지) 풀 때(to=null) 정보를 옮기거나 지운다
function moveGroupInfo(from, to) {
  const e = board.groups[from];
  if (!e) return;
  delete board.groups[from];
  if (to && !board.groups[to]) board.groups[to] = e;
  saveBoard(true);
}
function toggleGroupClosed(name) {
  setGroupInfo(name, { closed: !closedGroup(name) });
  refresh();
}
function setGroupColor(name, k) {
  setGroupInfo(name, { color: k });
  refresh();
}
function openGroupMenu(ret) {
  const r = ret.getBoundingClientRect();
  frontGroup(ret.closest(".group-label").dataset.name);
  openMenu(groupMenu(ret.closest(".group-label").dataset.name), r.left, r.bottom, ret);
}
function groupMenu(name) {
  const list = cards.filter((c) => c.group === name), colors = new Set(list.map((c) => c.color ?? null));
  return [
    { label: closedGroup(name) ? "그룹 펴기" : "그룹 접기", run: () => toggleGroupClosed(name) },
    { label: "카드 모두 접기", run: () => list.filter((c) => !c.collapsed).forEach((c) => toggleCollapse(c)) },
    { label: "카드 모두 펴기", run: () => list.filter((c) => c.collapsed).forEach((c) => toggleCollapse(c)) },
    { title: "그룹 색", swatch: true, cur: board.groups[name]?.color ?? null, run: (k) => setGroupColor(name, k) },
    { title: "카드 색 한꺼번에", swatch: true, cur: colors.size === 1 ? [...colors][0] : undefined, run: (k) => list.forEach((c) => setColor(c, k)) },
    { label: "그룹 맨 뒤로 보내기", run: () => sendGroupBack(name) },
    { label: "그룹 이름 변경…", run: () => renameGroup(name) },
    { label: "그룹 풀기", danger: true, run: () => ungroup(name) },
  ];
}
function setFocus(name) {
  focusGroup = focusGroup === name ? null : name;
  for (const id of [...selected]) if (!listed(byId(id))) selected.delete(id);
  refresh();
  updateSelectUI();
  if (focusGroup === null || board.view !== "board") return;
  const b = groupBox(cards.filter((c) => c.group === name)), z = board.zoom;
  viewport.scrollLeft = b.w * z > viewport.clientWidth ? b.x * z : (b.x + b.w / 2) * z - viewport.clientWidth / 2;
  viewport.scrollTop = b.h * z > viewport.clientHeight ? b.y * z : (b.y + b.h / 2) * z - viewport.clientHeight / 2;
}
$("focus-off").addEventListener("click", () => { focusGroup = null; refresh(); });

/* ---------- 판 위의 그룹 틀 ---------- */
// 카드들의 경계 상자(여백 12px, 판 안으로 clamp). 접힌 카드는 머리줄 높이
function groupBox(list) {
  const P = 12;
  const x0 = Math.max(0, Math.min(...list.map((c) => c.x)) - P), y0 = Math.max(0, Math.min(...list.map((c) => c.y)) - P);
  const x1 = Math.min(board.width, Math.max(...list.map((c) => c.x + c.w)) + P);
  const y1 = Math.min(board.height, Math.max(...list.map((c) => c.y + (c.collapsed ? COLLAPSED_H : c.h))) + P);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
// 카드 위치에서 매번 다시 계산해 그린다(사용자가 끄는 대상이 아님). 틀은 카드 뒤, 이름표만 눌린다
// 접힌 그룹은 카드(와 틀)를 숨기고 이름표(이름 · 카드 수)만 같은 자리에 둔다
function drawFrames() {
  const ae = document.activeElement, was = ae && ae.closest ? ae.closest(".group-label") : null;
  const back = was && { name: was.dataset.name, cls: ae.classList.contains("gl-fold") ? ".gl-fold" : ".gl-main" };
  boardEl.querySelectorAll(".group-frame,.group-label").forEach((n) => n.remove());
  cards.forEach((c) => { const e = els.get(c.id); if (e) e.hidden = hiddenCard(c); });
  const hit = query.trim().length >= 2;
  for (const { name, cards: list } of L.groupCards(cards)) {
    if (name === null) continue;
    const closed = closedGroup(name), hex = L.colorHex(board.groups[name]?.color), b = groupBox(list);
    const paint = (n) => { if (hex) { n.classList.add("colored"); n.style.setProperty("--gc", hex); n.style.setProperty("--ink", L.textOn(hex)); } n.dataset.name = name; };
    if (!closed) {
      const f = el("div", "group-frame");
      f.style.cssText = `left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`;
      paint(f);
      boardEl.prepend(f);
    }
    const lb = el("div", "group-label" + (closed ? " closed" : "") + (closed && hit && list.some((c) => L.matchCard(c, query)) ? " hit" : "") + (closed && !list.some(listed) ? " dim" : ""));
    paint(lb); // 이름표는 카드 위 레이어. 위 공간이 없으면 틀 안쪽에
    lb.style.left = `${b.y < 26 ? b.x + 6 : b.x - 1}px`;
    lb.style.top = `${b.y < 26 ? b.y + 4 : b.y - 26}px`;
    const fold = iconBtn("chevron", `${name} 그룹 접기/펴기`);
    fold.classList.add("gl-fold");
    fold.setAttribute("aria-expanded", String(!closed));
    fold.addEventListener("click", () => toggleGroupClosed(name));
    const main = el("button", "gl-main", closed ? `${name} · ${list.length}` : name); // 이름은 textContent로만
    main.type = "button";
    main.title = `${name} 그룹 메뉴 (끌면 그룹 이동)`;
    main.setAttribute("aria-label", closed ? `${name} 그룹 메뉴, 카드 ${list.length}개, 접힘` : `${name} 그룹 메뉴`);
    main.addEventListener("click", (e) => { if (!e.detail) openGroupMenu(main); }); // 마우스 클릭은 포인터 처리(endPointer)에서 연다
    lb.append(fold, main);
    boardEl.append(lb);
  }
  layerFrames();
  if (back) [...boardEl.querySelectorAll(".group-label")].find((n) => n.dataset.name === back.name)?.querySelector(back.cls).focus({ preventScroll: true });
  markDrop();
}

/* ---------- 표지 ---------- */
let coverTarget = null;
$("file-cover").addEventListener("change", (e) => {
  const f = e.target.files[0], c = coverTarget;
  e.target.value = "";
  if (!f || !c || !f.type.startsWith("image/")) return;
  const before = { cover: c.cover };
  c.cover = f; // ponytail: 원본 크기 그대로 보관, 큰 사진이 많으면 캔버스로 줄여 저장
  renderCard(c);
  refresh();
  commit(c, before);
});

/* ---------- 확인 창 ---------- */
// actions: { label, value, danger, focus, run(닫지 않고 실행만) }
function ask(title, msg, actions) {
  return new Promise((res) => {
    $("c-title").textContent = title;
    $("c-msg").textContent = msg;
    const box = $("c-actions");
    box.replaceChildren();
    let focusBtn = null;
    for (const a of actions) {
      const b = el("button", "btn" + (a.danger ? " danger" : ""), a.label);
      b.type = "button";
      b.addEventListener("click", () => (a.run ? a.run() : confirmDlg.close(a.value)));
      if (a.focus) focusBtn = b;
      box.append(b);
    }
    confirmDlg.returnValue = "cancel";
    confirmDlg.addEventListener("close", () => res(confirmDlg.returnValue), { once: true });
    confirmDlg.showModal();
    if (focusBtn) focusBtn.focus();
  });
}
const CANCEL = { label: "취소", value: "cancel", focus: true };

async function deleteWithConfirm(list) {
  const msg = list.length === 1 ? `"${list[0].name}" 카드를 삭제합니다. 되돌릴 수 없습니다.` : `카드 ${list.length}개를 삭제합니다. 되돌릴 수 없습니다.`;
  const r = await ask("카드 삭제", msg, [CANCEL, { label: "삭제", value: "ok", danger: true }]);
  if (r !== "ok") return;
  const ids = list.map((c) => c.id);
  try { await dbDelete(ids); } catch (err) { return notify(saveErrMsg(err), true); }
  cards = cards.filter((c) => !ids.includes(c.id));
  ids.forEach((id) => { els.get(id)?.remove(); els.delete(id); selected.delete(id); });
  refresh();
}

/* ---------- 내용 보기 창 ---------- */
let vcard = null, vedit = false;
const canEdit = (c) => (c.kind === "text" && !c.html) || c.kind === "table";
function openViewer(c) {
  vcard = c;
  vedit = false;
  renderViewer();
  viewer.showModal();
}
function renderViewer() {
  const c = vcard, body = $("v-body");
  $("v-title").textContent = c.name;
  $("v-edit").hidden = vedit || !canEdit(c);
  $("v-save").hidden = $("v-cancel").hidden = !vedit;
  body.replaceChildren();
  if (vedit && c.kind === "text") {
    const ta = el("textarea");
    ta.value = c.text;
    ta.setAttribute("aria-label", "내용 수정");
    body.append(ta);
    ta.focus();
    return;
  }
  const host = el("div", "view-host");
  body.append(host);
  fillBody(host, { ...c, cover: null });
  if (vedit) {
    const cells = host.shadowRoot.querySelectorAll("td,th");
    cells.forEach((t) => { t.contentEditable = "true"; });
    if (cells[0]) cells[0].focus();
  }
}
async function saveEdit() {
  const c = vcard, body = $("v-body");
  const before = { text: c.text, html: c.html, image: c.image };
  if (c.kind === "text") {
    c.text = body.querySelector("textarea").value;
  } else {
    const clone = body.firstChild.shadowRoot.querySelector(".c").cloneNode(true);
    clone.querySelectorAll("[contenteditable]").forEach((n) => n.removeAttribute("contenteditable"));
    c.html = sanitizeHtml(clone.innerHTML) || c.html;
    c.text = L.matrixToTsv(tableMatrix(new DOMParser().parseFromString(c.html, "text/html").body));
    c.image = null; // 엑셀이 같이 준 옛 그림은 고친 내용과 달라 버린다
  }
  renderCard(c);
  refresh();
  if (!await commit(c, before)) return; // 실패하면 수정 중인 화면은 그대로 둔다
  vedit = false;
  renderViewer();
  notify("수정했습니다");
}
async function replaceFromClipboard(c) {
  const clip = await readClipboard();
  if (!clip) return;
  let content;
  try { content = await toContent(clip); } catch { return notify(MSG.imageFail, true); }
  if (!content) return notify(MSG.noContent, true);
  const before = { kind: c.kind, text: c.text, html: c.html, image: c.image };
  Object.assign(c, content);
  renderCard(c);
  refresh();
  if (!await commit(c, before)) return;
  if (viewer.open && vcard === c) { vedit = false; renderViewer(); }
  notify("클립보드 내용으로 교체했습니다");
}
$("v-copy").addEventListener("click", () => copyCard(vcard));
$("v-edit").addEventListener("click", () => { vedit = true; renderViewer(); });
$("v-save").addEventListener("click", saveEdit);
$("v-cancel").addEventListener("click", () => { vedit = false; renderViewer(); });
$("v-replace").addEventListener("click", () => replaceFromClipboard(vcard));
$("v-close").addEventListener("click", () => viewer.close());
viewer.addEventListener("cancel", (e) => { // 수정 중 Esc는 창을 닫지 않고 수정만 취소
  if (vedit) { e.preventDefault(); vedit = false; renderViewer(); }
});
viewer.addEventListener("close", () => closeMenu(false));
viewer.addEventListener("contextmenu", (e) => {
  if (vedit || !$("v-body").contains(e.target)) return;
  e.preventDefault();
  const items = [{ label: "복사", run: () => copyCard(vcard) }];
  if (canEdit(vcard)) items.push({ label: "수정", run: () => { vedit = true; renderViewer(); } });
  items.push({ label: "지금 클립보드 내용으로 교체", run: () => replaceFromClipboard(vcard) });
  openMenu(items, e.clientX, e.clientY, $("v-body"));
});

/* ---------- 판 크기·확대 ---------- */
function clampAll(save) { // 줄어든 판 안으로 카드 당기기
  cards.forEach((c) => {
    const next = L.clampCard(c, board.width, board.height);
    if (next.x !== c.x || next.y !== c.y || next.w !== c.w || next.h !== c.h) {
      Object.assign(c, next);
      place(c);
      save(c);
    }
  });
}
function applyBoard() {
  const z = board.zoom;
  boardEl.style.width = board.width + "px";
  boardEl.style.height = board.height + "px";
  boardEl.style.transform = `scale(${z})`;
  sizer.style.width = board.width * z + "px";
  sizer.style.height = board.height * z + "px";
  $("zoom-label").textContent = Math.round(z * 100) + "%";
  $("board-w").value = board.width;
  $("board-h").value = board.height;
}
function setZoom(z, cx, cy) {
  z = Math.round(clamp(z, 0.25, 2) * 100) / 100;
  if (z === board.zoom) return;
  cx = cx ?? viewport.clientWidth / 2;
  cy = cy ?? viewport.clientHeight / 2;
  const bx = (viewport.scrollLeft + cx) / board.zoom, by = (viewport.scrollTop + cy) / board.zoom;
  board.zoom = z;
  applyBoard();
  viewport.scrollLeft = bx * z - cx;
  viewport.scrollTop = by * z - cy;
  saveBoard();
  drawMinimap();
}
viewport.addEventListener("wheel", (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  const r = viewport.getBoundingClientRect();
  setZoom(board.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - r.left, e.clientY - r.top);
}, { passive: false });
$("zoom-in").addEventListener("click", () => setZoom(board.zoom + 0.1));
$("zoom-out").addEventListener("click", () => setZoom(board.zoom - 0.1));
$("zoom-label").addEventListener("click", () => setZoom(1));

for (const [id, key] of [["board-w", "width"], ["board-h", "height"]]) {
  const inp = $(id);
  inp.addEventListener("input", () => { $("size-error").textContent = ""; inp.removeAttribute("aria-invalid"); });
  inp.addEventListener("change", () => {
    const v = inp.value.trim(), n = Number(v);
    if (!/^\d+$/.test(v) || n < 500 || n > 20000) {
      $("size-error").textContent = MSG.sizeRange;
      inp.setAttribute("aria-invalid", "true");
      inp.value = board[key]; // 이전 값 유지
      return;
    }
    if (n === board[key]) return;
    board[key] = n;
    clampAll(persist);
    applyBoard();
    saveBoard(true);
    drawMinimap();
    drawFrames();
  });
}

/* ---------- 미니맵 ---------- */
const mm = $("minimap"), mmView = $("mm-view");
let mmScale = 1;
function drawMinimap() {
  if (board.view !== "board") return;
  mmScale = Math.min(MM_W / board.width, MM_H / board.height);
  mm.style.width = board.width * mmScale + "px";
  mm.style.height = board.height * mmScale + "px";
  mm.querySelectorAll(".mm-card").forEach((n) => n.remove());
  const closedBoxes = L.groupCards(cards).filter((x) => closedGroup(x.name)).map((x) => { // 접힌 그룹은 이름표 자리에 작은 네모 하나
    const b = groupBox(x.cards), d = el("div", "mm-card mm-grp");
    tint(d, board.groups[x.name].color);
    d.style.cssText += `;left:${b.x * mmScale}px;top:${b.y * mmScale}px`;
    return d;
  });
  mm.prepend(...closedBoxes, ...[...cards].sort((a, b) => (a.z || 0) - (b.z || 0)).filter((c) => !hiddenCard(c)).map((c) => {
    const d = el("div", "mm-card");
    d.dataset.kind = c.kind;
    tint(d, c.color);
    d.style.cssText += `;left:${c.x * mmScale}px;top:${c.y * mmScale}px;width:${c.w * mmScale}px;height:${(c.collapsed ? COLLAPSED_H : c.h) * mmScale}px`;
    return d;
  }));
  drawMmView();
}
function drawMmView() {
  const z = board.zoom;
  mmView.style.left = (viewport.scrollLeft / z) * mmScale + "px";
  mmView.style.top = (viewport.scrollTop / z) * mmScale + "px";
  mmView.style.width = Math.min(viewport.clientWidth / z, board.width) * mmScale + "px";
  mmView.style.height = Math.min(viewport.clientHeight / z, board.height) * mmScale + "px";
}
function mmGo(e) {
  const r = mm.getBoundingClientRect(), z = board.zoom;
  viewport.scrollLeft = ((e.clientX - r.left) / mmScale) * z - viewport.clientWidth / 2;
  viewport.scrollTop = ((e.clientY - r.top) / mmScale) * z - viewport.clientHeight / 2;
}
let mmDown = false;
mm.addEventListener("pointerdown", (e) => { mmDown = true; mm.setPointerCapture(e.pointerId); mmGo(e); });
mm.addEventListener("pointermove", (e) => { if (mmDown) mmGo(e); });
mm.addEventListener("pointerup", () => { mmDown = false; });
mm.addEventListener("pointercancel", () => { mmDown = false; });
viewport.addEventListener("scroll", drawMmView);
new ResizeObserver(drawMmView).observe(viewport);

/* ---------- 보기·사이드바·검색·정렬 ---------- */
let boardScroll = null; // 목록으로 가기 전 판 스크롤 위치
function setView(v) {
  if (v === "list" && board.view === "board") boardScroll = { l: viewport.scrollLeft, t: viewport.scrollTop };
  const back = v === "board" && board.view === "list" && boardScroll;
  board.view = v;
  document.body.dataset.view = v;
  $("view-board").setAttribute("aria-pressed", String(v === "board"));
  $("view-list").setAttribute("aria-pressed", String(v === "list"));
  $("btn-sidebar").disabled = v === "list";
  if (back) { viewport.scrollLeft = boardScroll.l; viewport.scrollTop = boardScroll.t; }
  saveBoard();
  drawMinimap();
}
function setSidebar(open) {
  board.sidebarOpen = open;
  document.body.dataset.sidebar = open ? "open" : "closed";
  $("btn-sidebar").setAttribute("aria-expanded", String(open));
}
function showCard(c) {
  if (closedGroup(c.group)) toggleGroupClosed(c.group); // 숨은 카드는 그룹을 펴고 이동
  setView("board");
  const z = board.zoom;
  viewport.scrollLeft = (c.x + c.w / 2) * z - viewport.clientWidth / 2;
  viewport.scrollTop = (c.y + c.h / 2) * z - viewport.clientHeight / 2;
  const e = els.get(c.id);
  front(c);
  if (!e) return;
  e.classList.add("flash");
  setTimeout(() => e.classList.remove("flash"), 1600);
  e.focus({ preventScroll: true });
}
$("view-board").addEventListener("click", () => setView("board"));
$("view-list").addEventListener("click", () => setView("list"));
$("btn-sidebar").addEventListener("click", () => { setSidebar(!board.sidebarOpen); saveBoard(); });
$("search").addEventListener("input", (e) => { query = e.target.value; refresh(); });
$("sort").addEventListener("change", (e) => { board.sort = e.target.value; saveBoard(); refresh(); });

/* ---------- 선택 모드 ---------- */
$("btn-select").addEventListener("click", () => {
  selectMode = !selectMode;
  if (!selectMode) selected.clear();
  updateSelectUI();
});
$("btn-select-all").addEventListener("click", () => {
  const shown = cards.filter(listed);
  const all = shown.every((c) => selected.has(c.id));
  shown.forEach((c) => (all ? selected.delete(c.id) : selected.add(c.id)));
  updateSelectUI();
});
$("btn-delete-sel").addEventListener("click", () => deleteWithConfirm(cards.filter((c) => selected.has(c.id))));
$("btn-group-sel").addEventListener("click", () => assignGroup(cards.filter((c) => selected.has(c.id))));
$("btn-clear").addEventListener("click", async () => {
  const r = await ask("모두 비우기", `카드 ${cards.length}개를 모두 삭제합니다. 되돌릴 수 없습니다. 먼저 내보내기로 백업할 수 있습니다.` + (syncOn() ? " 연결된 다른 PC의 카드도 함께 지워집니다." : ""), [
    { label: "먼저 내보내기", run: exportAll },
    CANCEL,
    { label: "삭제", value: "ok", danger: true },
  ]);
  if (r !== "ok") return;
  const next = tombs.filter((t) => !cards.some((c) => c.id === t.id)).concat(tombsFor(cards));
  try { await run("readwrite", (c, m) => { c.clear(); m.put(next, "tombstones"); }); } catch (err) { return notify(saveErrMsg(err), true); }
  tombs = next;
  cards = [];
  selected.clear();
  renderAllCards();
  refresh();
  syncSoon();
});

/* ---------- 내보내기·가져오기 ---------- */
const blobToData = (b) => (!b ? Promise.resolve(null) : new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(fr.result);
  fr.onerror = () => rej(fr.error);
  fr.readAsDataURL(b);
}));
function dataToBlob(s) {
  const m = typeof s === "string" && /^data:(image\/[\w.+-]+);base64,(.*)$/.exec(s);
  if (!m) return null;
  const bin = atob(m[2]);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: m[1] });
}
// 내보내기·원격 공통 직렬화: 이미지·표지는 data URL, 동기화 표시(remoteSha·dirty)는 뺀다. updatedAt은 남긴다
async function serializeCard(c) {
  return { ...c, image: await blobToData(c.image), cover: await blobToData(c.cover), remoteSha: undefined, dirty: undefined };
}
// ponytail: 이미지를 base64로 JSON 하나에 담음, 수백 MB가 되면 느려지므로 그때 zip으로
async function exportAll() {
  const out = {
    app: "clipboard-board", version: 1, board: { ...board, remoteSha: undefined, dirty: undefined },
    cards: await Promise.all(cards.map(serializeCard)),
  };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: "application/json" }));
  const d = new Date();
  a.download = `클립보드판-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  notify(`카드 ${cards.length}개를 내보냈습니다`);
}
const num = (v) => typeof v === "number" && Number.isFinite(v);
function normalizeCard(c, seen) {
  const kinds = ["text", "rich", "table", "image"];
  if (!c || typeof c.name !== "string" || !kinds.includes(c.kind)) return null;
  if (![c.x, c.y, c.w, c.h, c.createdAt].every(num)) return null;
  const id = typeof c.id === "string" && !seen.has(c.id) ? c.id : crypto.randomUUID();
  seen.add(id);
  return {
    id, name: c.name, kind: c.kind, text: typeof c.text === "string" ? c.text : "",
    html: typeof c.html === "string" && c.html ? sanitizeHtml(c.html) || null : null, // 가져온 파일도 신뢰하지 않는다
    image: dataToBlob(c.image), cover: dataToBlob(c.cover),
    x: Math.max(c.x, 0), y: Math.max(c.y, 0), w: Math.max(c.w, L.MIN_W), h: Math.max(c.h, L.MIN_H), createdAt: c.createdAt, copiedAt: num(c.copiedAt) ? c.copiedAt : null,
    z: Number.isInteger(c.z) && c.z >= 0 ? c.z : 0,
    updatedAt: num(c.updatedAt) ? c.updatedAt : 0, remoteSha: null, dirty: false,
    color: L.cleanColor(c.color), collapsed: c.collapsed === true, group: L.cleanGroup(c.group),
  };
}
async function importFile(file) {
  let data = null;
  try { data = JSON.parse(await file.text()); } catch { data = null; }
  if (!data || data.app !== "clipboard-board" || !Array.isArray(data.cards)) return notify(MSG.badFile, true);
  let incoming;
  try { // base64가 깨져 atob가 던지면 가져오기 전체를 중단한다(기존 데이터는 그대로)
    const seen = new Set();
    incoming = data.cards.map((c) => normalizeCard(c, seen)).filter(Boolean);
  } catch { return notify(MSG.badFile, true); }
  if (data.cards.length && !incoming.length) return notify(MSG.badFile, true);
  let mode = "replace";
  if (cards.length) {
    mode = await ask("가져오기", `지금 판에 카드 ${cards.length}개가 있습니다. 가져온 카드 ${incoming.length}개를 합칠까요, 모두 바꿀까요?`, [
      { label: "합치기", value: "merge" },
      { label: "모두 바꾸기", value: "replace", danger: true },
      CANCEL,
    ]);
    if (mode === "cancel") return;
  }
  const nb = { ...board };
  if (mode === "replace" && data.board) {
    for (const k of ["width", "height"]) if (num(data.board[k]) && data.board[k] >= 500 && data.board[k] <= 20000) nb[k] = data.board[k];
    nb.defColor = L.cleanColor(data.board.defColor);
    nb.defCollapsed = data.board.defCollapsed === true;
  }
  const fileGroups = L.cleanGroups(data.board && data.board.groups); // 합치기는 지금 판의 그룹 정보를 우선
  nb.groups = L.cleanGroups(mode === "replace" ? fileGroups : { ...fileGroups, ...board.groups });
  if (["width", "height", "defColor", "defCollapsed"].some((k) => nb[k] !== board[k]) || JSON.stringify(nb.groups) !== JSON.stringify(board.groups)) { nb.updatedAt = Date.now(); nb.dirty = true; }
  const have = new Set(cards.map((c) => c.id));
  if (mode === "merge") incoming.forEach((c) => { if (have.has(c.id)) c.id = crypto.randomUUID(); });
  incoming.forEach((c) => Object.assign(c, L.clampCard(c, nb.width, nb.height), { updatedAt: Date.now(), dirty: true }));
  let nextTombs = tombs;
  if (mode === "replace") { // 같은 id는 원격 sha를 이어받아 덮어쓰고, 사라지는 카드는 삭제 목록으로
    incoming.forEach((c) => { const o = byId(c.id); if (o) c.remoteSha = o.remoteSha; });
    nextTombs = tombs.filter((t) => !incoming.some((c) => c.id === t.id)).concat(tombsFor(cards.filter((o) => !incoming.some((c) => c.id === o.id))));
  }
  try {
    await run("readwrite", (cs, m) => {
      if (mode === "replace") cs.clear();
      incoming.forEach((c) => cs.put(c));
      m.put(nb, "board");
      m.put(nextTombs, "tombstones");
    });
  } catch (err) { return notify(saveErrMsg(err), true); }
  tombs = nextTombs;
  board = nb;
  cards = mode === "replace" ? incoming : cards.concat(incoming);
  selected.clear();
  renumberZ();
  applyBoard();
  renderAllCards();
  refresh();
  notify(`카드 ${incoming.length}개를 가져왔습니다`);
  syncSoon();
}
$("btn-export").addEventListener("click", exportAll);
$("btn-import").addEventListener("click", () => $("file-import").click());
$("file-import").addEventListener("change", (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (f) importFile(f);
});

/* ---------- GitHub 동기화 ---------- */
// 카드는 저장소의 cards/<id>.json, 판 크기는 board.json. 규칙·한계는 DEV_LOG.md 참고
const API = "https://api.github.com";
const REPO_RE = /^(?!\.{1,2}\/)(?!.*\/\.{1,2}$)[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/; // "."·".." 세그먼트는 경로를 바꾸므로 거부
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYNC_TEXT = { off: "동기화 설정", idle: "동기화됨", busy: "동기화 중…", fail: "동기화 실패" };
const SYNC_MSG = {
  token: "토큰이 올바르지 않습니다. 다시 만들어 붙여넣으세요",
  repo: "저장소를 찾을 수 없거나 토큰에 이 저장소 권한이 없습니다",
  pub: "공개 저장소입니다. 카드가 누구에게나 보이게 되므로 비공개 저장소를 쓰세요",
  net: "GitHub에 연결하지 못했습니다. 인터넷 연결을 확인하세요",
  badRepo: "저장소는 계정/이름 형식으로 입력하세요. 예: 내계정/clipboard-board-data",
  noToken: "접근 토큰을 붙여넣으세요",
  fail: "동기화하지 못했습니다. 잠시 뒤 다시 시도하세요",
};
const sync = { running: false, again: false, state: "off", last: 0, branch: null, timer: 0 };
const syncToken = () => localStorage.getItem("cb-sync-token") || "";
const syncRepo = () => localStorage.getItem("cb-sync-repo") || "";
const syncOn = () => !!syncToken() && REPO_RE.test(syncRepo());

// 토큰은 여기 fetch 헤더에만 쓴다. 실패 때 던지는 오류에도 토큰·응답 본문을 넣지 않는다
async function gh(method, path, body, token) {
  const r = await fetch(API + path, {
    method,
    headers: {
      Authorization: "Bearer " + (token || syncToken()),
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) { const e = new Error("GitHub " + r.status); e.status = r.status; throw e; }
  return r.status === 204 ? null : r.json();
}
function utf8b64(s) {
  const u = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < u.length; i += 32768) bin += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); // 큰 이미지에서 스택이 넘치지 않게
  return btoa(bin);
}
async function blobJson(base, sha) {
  if (!/^[0-9a-f]{40}$/i.test(sha)) return null;
  const b = await gh("GET", `${base}/git/blobs/${sha}`);
  try {
    const bin = atob(String(b.content).replace(/\s/g, ""));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0))));
  } catch { return null; }
}
async function listRemote(base) {
  let t;
  try { t = await gh("GET", `${base}/git/trees/${encodeURIComponent(sync.branch)}?recursive=1`); } catch (e) {
    if (e.status === 409 || e.status === 404) return { cards: [], board: null, empty: true }; // 빈 저장소
    throw e;
  }
  // ponytail: 트리가 잘리면(항목 10만 개 초과) 목록을 믿을 수 없어 회차를 실패시킨다. 그 규모가 되면 폴더별로 나눠 읽을 것
  if (t.truncated) throw new Error("tree truncated");
  const out = { cards: [], board: null, empty: false };
  for (const n of t.tree || []) {
    const m = n.type === "blob" && /^cards\/(.+)\.json$/.exec(n.path);
    if (m && UUID_RE.test(m[1])) out.cards.push({ id: m[1], sha: n.sha }); // UUID가 아닌 파일은 무시
    else if (n.path === "board.json") out.board = { sha: n.sha };
  }
  return out;
}
const conflict = (e) => e.status === 409 || e.status === 422;
// 사용자가 만지고 있는 카드: 끄는 중, 이름 고치는 중, 내용 보기 창에서 수정 중
function busyIds() {
  const s = new Set();
  if (g && g.c) s.add(g.c.id);
  if (g && g.list) g.list.forEach((c) => s.add(c.id)); // 그룹 이동 중인 카드들
  document.querySelectorAll(".name-input").forEach((i) => { const ce = i.closest(".card"); if (ce) s.add(ce.dataset.id); });
  if (viewer.open && vedit && vcard) s.add(vcard.id);
  return s;
}
const saveTombs = () => run("readwrite", (c, m) => m.put(tombs, "tombstones"));

// 한 회차. 순서: 목록 -> 받기 -> 원격 삭제 반영 -> 올리기 -> 삭제 올리기 -> 판 크기
// ponytail: 쓰기·삭제는 순차(느리지만 같은 브랜치 409를 피함). 409/422는 건너뛰고 다음 회차가 다시 맞춘다
async function syncNow(manual) {
  if (sync.running || !syncOn() || loadError) return;
  sync.running = true;
  setSyncState("busy");
  let received = false;
  try {
    const base = `/repos/${syncRepo()}`;
    if (!sync.branch) sync.branch = (await gh("GET", base)).default_branch;
    const branch = sync.branch;
    const tree = await listRemote(base);
    if (tree.empty) { // 저장소가 비어 보이면 지우지 말고 전부 다시 올린다(브랜치가 사라진 경우 대비)
      cards.forEach((c) => { c.remoteSha = null; });
      board.remoteSha = null;
    }
    // 받기
    const got = new Map(), ru = {};
    let remote = tree.cards;
    for (const r of L.planSync(remote, syncCards(), tombs).download) {
      let n = null;
      try {
        const j = await blobJson(base, r.sha);
        n = j && j.id === r.id ? normalizeCard(j, new Set()) : null; // 파일 이름과 id가 다르면 무시
      } catch { n = null; }
      if (n) { got.set(r.id, n); ru[r.id] = n.updatedAt; continue; }
      // 받기 실패(네트워크·깨진 파일): 지워진 것으로 보지 않게, 로컬이 알던 sha 그대로인 것처럼 둔다. 로컬에 없으면 그냥 뺀다
      const known = byId(r.id);
      remote = remote.map((x) => (x === r ? (known && known.remoteSha ? { id: r.id, sha: known.remoteSha } : null) : x)).filter(Boolean);
    }
    let rb = null;
    if (tree.board) {
      const j = await blobJson(base, tree.board.sha);
      if (j && [j.width, j.height].every((v) => num(v) && v >= 500 && v <= 20000)) rb = j;
    }
    // 판 크기: 받은 뒤 카드를 당긴다(카드 받기보다 먼저)
    if (!tree.board) board.remoteSha = null;
    else if (tree.board.sha !== board.remoteSha) {
      const keepLocal = !rb || L.localWins(board, num(rb.updatedAt) ? rb.updatedAt : 0);
      board.remoteSha = tree.board.sha;
      if (keepLocal) board.dirty = true;
      else {
        Object.assign(board, { width: rb.width, height: rb.height, defColor: L.cleanColor(rb.defColor), defCollapsed: rb.defCollapsed === true, groups: L.cleanGroups(rb.groups), updatedAt: num(rb.updatedAt) ? rb.updatedAt : 0, dirty: false });
        applyBoard();
        if (defDlg.open) renderDefaults();
        clampAll((c) => dbPutRaw(c).catch(() => {}));
        drawMinimap();
        received = true;
      }
      await putBoardRaw();
    }
    // 카드 반영(계획부터 메모리 반영까지 await 없이)
    const plan = L.planSync(remote, syncCards(), tombs, ru);
    const busy = busyIds(), puts = [], dels = [], shown = [];
    for (const r of plan.take) {
      if (busy.has(r.id)) continue; // 이번 회차는 건너뜀: remoteSha가 그대로라 다음에 다시 받는다
      const old = byId(r.id);
      const n = Object.assign(got.get(r.id), L.clampCard(got.get(r.id), board.width, board.height), { remoteSha: r.sha, dirty: false, z: old ? old.z : ++zTop });
      if (old) Object.assign(old, n); else cards.push(n);
      puts.push(old || n);
      shown.push(old || n);
    }
    for (const r of plan.keep) { const c = byId(r.id); c.remoteSha = r.sha; c.dirty = true; puts.push(c); }
    plan.resetSha.forEach((id) => { const c = byId(id); c.remoteSha = null; puts.push(c); });
    for (const id of plan.deleteLocal) {
      if (busy.has(id)) continue;
      cards = cards.filter((c) => c.id !== id);
      selected.delete(id);
      dels.push(id);
    }
    if (puts.length || dels.length) {
      await run("readwrite", (cs) => { puts.forEach((c) => cs.put(c)); dels.forEach((id) => cs.delete(id)); });
      shown.forEach((c) => { renderCard(c); if (viewer.open && vcard === c && !vedit) renderViewer(); });
      dels.forEach((id) => { els.get(id)?.remove(); els.delete(id); if (viewer.open && vcard && vcard.id === id) viewer.close(); });
      received = true;
    }
    // 올리기
    for (const id of plan.upload) {
      const c = byId(id);
      if (!c) continue;
      const stamp = c.updatedAt;
      const content = utf8b64(JSON.stringify(await serializeCard(c)));
      try {
        const res = await gh("PUT", `${base}/contents/cards/${id}.json`, { message: "update card", content, ...(c.remoteSha ? { sha: c.remoteSha } : {}), branch });
        c.remoteSha = res.content.sha;
        if (c.updatedAt === stamp) c.dirty = false; // 올리는 사이 또 고쳤으면 dirty 유지
        if (byId(id) === c) await dbPutRaw(c); // 그 사이 지웠으면 되살리지 않는다
      } catch (e) { if (!conflict(e)) throw e; }
    }
    // 삭제 올리기
    for (const t of plan.deleteRemote) {
      try { await gh("DELETE", `${base}/contents/cards/${t.id}.json`, { message: "delete card", sha: t.sha, branch }); } catch (e) {
        if (e.status !== 404) { if (conflict(e)) continue; throw e; }
      }
      tombs = tombs.filter((x) => x.id !== t.id);
    }
    tombs = tombs.filter((x) => !plan.dropTombs.includes(x.id));
    await saveTombs();
    // 판 크기 올리기
    if (board.dirty || !board.remoteSha) {
      const stamp = board.updatedAt;
      const content = utf8b64(JSON.stringify({ width: board.width, height: board.height, defColor: board.defColor ?? null, defCollapsed: !!board.defCollapsed, groups: board.groups, updatedAt: board.updatedAt || 0 }));
      try {
        const res = await gh("PUT", `${base}/contents/board.json`, { message: "update board", content, ...(board.remoteSha ? { sha: board.remoteSha } : {}), branch });
        board.remoteSha = res.content.sha;
        if (board.updatedAt === stamp) board.dirty = false;
        await putBoardRaw();
      } catch (e) { if (!conflict(e)) throw e; }
    }
    if (received) refresh();
    sync.last = Date.now();
    setSyncState("idle");
    if (manual) announce(SYNC_TEXT.idle);
  } catch (e) {
    if (!sync.stop) { setSyncState("fail"); notify(syncErrMsg(e), true); }
  } finally {
    sync.running = false;
    if (!loadError) pruneGroups();
    if (sync.again) { sync.again = false; if (!sync.stop) syncSoon(); }
  }
}
// ponytail: UUID가 아닌 id(예전 가져오기 파일)는 경로에 넣지 않으려고 동기화에서 뺀다
const syncCards = () => cards.filter((c) => UUID_RE.test(c.id));
function syncErrMsg(e) {
  if (e && e.status === 401) return SYNC_MSG.token + " (동기화 설정에서 다시 연결)";
  if (e && (e.status === 403 || e.status === 404)) return SYNC_MSG.repo;
  return e && e.status ? SYNC_MSG.fail : SYNC_MSG.net;
}
function syncSoon() { // 로컬 변경 후 3초 디바운스
  if (!syncOn()) return;
  if (sync.running) { sync.again = true; return; }
  clearTimeout(sync.timer);
  sync.timer = setTimeout(syncNow, 3000);
}
// 눈에는 안 보이게 aria-live 영역에만 알린다(성공은 버튼 글자만)
function announce(msg) {
  if (!toast.classList.contains("show")) toast.textContent = msg;
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && syncOn() && Date.now() - sync.last >= 30000) syncNow();
});

/* ---------- 동기화 설정 창 ---------- */
const syncDlg = $("sync-dlg");
function setSyncState(s) {
  sync.state = s;
  const b = $("btn-sync");
  b.dataset.state = s;
  $("sync-label").textContent = SYNC_TEXT[s];
  b.querySelector("use").setAttribute("href", s === "fail" ? "#i-alert" : "#i-sync");
  if (syncDlg.open) renderSyncDlg();
}
const fmtTime = (t) => new Date(t).toLocaleString("ko-KR");
function renderSyncDlg() {
  const on = syncOn();
  $("s-form").hidden = on;
  $("s-conn").hidden = !on;
  $("s-connect").hidden = on;
  $("s-sync").hidden = $("s-off").hidden = !on;
  $("s-sync").disabled = sync.state === "busy";
  $("s-conn-repo").textContent = syncRepo();
  $("s-status").textContent = `${SYNC_TEXT[sync.state]}${sync.last ? " · 마지막 동기화 " + fmtTime(sync.last) : ""}`;
}
function setFieldErr(id, msg) {
  const inp = $(id), er = $(id + "-err");
  er.textContent = msg || "";
  if (msg) inp.setAttribute("aria-invalid", "true"); else inp.removeAttribute("aria-invalid");
}
function openSyncDlg() {
  setFieldErr("s-repo", "");
  setFieldErr("s-token", "");
  $("s-repo").value = syncRepo();
  renderSyncDlg();
  syncDlg.showModal();
  (syncOn() ? $("s-sync") : $("s-repo")).focus();
}
async function connect() {
  const repo = $("s-repo").value.trim(), token = $("s-token").value.trim();
  setFieldErr("s-repo", "");
  setFieldErr("s-token", "");
  if (!REPO_RE.test(repo)) return setFieldErr("s-repo", SYNC_MSG.badRepo);
  if (!token) return setFieldErr("s-token", SYNC_MSG.noToken);
  $("s-connect").disabled = true;
  try {
    const info = await gh("GET", `/repos/${repo}`, null, token);
    if (info.private !== true) return setFieldErr("s-repo", SYNC_MSG.pub);
    localStorage.setItem("cb-sync-token", token);
    localStorage.setItem("cb-sync-repo", repo);
    sync.branch = typeof info.default_branch === "string" ? info.default_branch : null;
    $("s-token").value = "";
    renderSyncDlg();
    syncNow(true);
  } catch (e) {
    if (e.status === 401) setFieldErr("s-token", SYNC_MSG.token);
    else if (e.status === 403 || e.status === 404) setFieldErr("s-repo", SYNC_MSG.repo);
    else setFieldErr("s-token", e.status ? SYNC_MSG.fail : SYNC_MSG.net);
  } finally { $("s-connect").disabled = false; }
}
async function disconnect() {
  const r = await ask("연결 해제", "이 브라우저의 카드와 GitHub의 카드는 그대로 남습니다. 이 브라우저의 토큰과 저장소 설정만 지웁니다.", [CANCEL, { label: "연결 해제", value: "ok", danger: true }]);
  if (r !== "ok") return;
  sync.stop = true; // 돌고 있던 회차는 토큰이 없어 곧 멈춘다. 그 뒤에 초기화해야 낡은 sha가 되살아나지 않는다
  localStorage.removeItem("cb-sync-token");
  localStorage.removeItem("cb-sync-repo");
  clearTimeout(sync.timer);
  while (sync.running) await new Promise((r) => setTimeout(r, 100));
  sync.stop = false;
  sync.branch = null;
  sync.last = 0;
  tombs = [];
  cards.forEach((c) => { c.remoteSha = null; });
  board.remoteSha = null;
  try {
    await run("readwrite", (cs, m) => { cards.forEach((c) => cs.put(c)); m.put(board, "board"); m.put(tombs, "tombstones"); });
  } catch (err) { notify(saveErrMsg(err), true); }
  setSyncState("off");
}
$("btn-sync").addEventListener("click", openSyncDlg);
$("s-connect").addEventListener("click", connect);
$("s-sync").addEventListener("click", () => syncNow(true));
$("s-off").addEventListener("click", disconnect);
$("s-close").addEventListener("click", () => syncDlg.close());
$("s-show").addEventListener("click", () => {
  const t = $("s-token"), show = t.type === "password";
  t.type = show ? "text" : "password";
  $("s-show").textContent = show ? "숨기기" : "보이기";
});
$("s-repo").addEventListener("change", () => {
  const v = $("s-repo").value.trim();
  setFieldErr("s-repo", v && !REPO_RE.test(v) ? SYNC_MSG.badRepo : "");
});
syncDlg.addEventListener("close", () => { // 토큰을 입력칸에 남기지 않는다
  $("s-token").value = "";
  $("s-token").type = "password";
  $("s-show").textContent = "보이기";
});

/* ---------- 기본값 설정 창 ---------- */
const defDlg = $("defaults-dlg");
function renderDefaults() {
  $("d-color").replaceChildren(swatches("radio", board.defColor, (k) => {
    board.defColor = k;
    saveBoard(true); // 누르는 즉시 저장, 동기화 대상
    renderDefaults();
    $("d-color").querySelector('[aria-checked="true"]').focus();
  }));
  $("d-collapsed").checked = !!board.defCollapsed;
}
$("btn-defaults").addEventListener("click", () => { renderDefaults(); defDlg.showModal(); });
$("d-collapsed").addEventListener("change", (e) => { board.defCollapsed = e.target.checked; saveBoard(true); });
$("d-close").addEventListener("click", () => defDlg.close());

/* ---------- 색 직접 고르기 창 ---------- */
// 팔레트·전체 색 고르기(네이티브)·색 코드 입력이 같은 값(kVal)을 보여 준다. 다른 창 위에서도 열린다(dialog 중첩)
const colorDlg = $("color-dlg"), kHex = $("k-hex"), kNative = $("k-native"), kPrev = $("k-preview");
let kVal = null; // 팔레트 키 또는 #RRGGBB, 입력이 잘못됐으면 null
function kSync(fromText) {
  const hex = L.colorHex(kVal);
  $("k-ok").disabled = !hex;
  $("k-pal").querySelectorAll(".swatch").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.color === kVal)));
  if (hex) {
    if (!fromText) kHex.value = hex;
    kNative.value = hex.toLowerCase();
    kPrev.style.background = hex;
    kPrev.style.color = L.textOn(hex);
  }
  $("k-err").textContent = hex ? "" : "색 코드는 #5B5BD6처럼 # 뒤에 숫자·영문 6자리로 입력하세요";
  if (hex) kHex.removeAttribute("aria-invalid"); else kHex.setAttribute("aria-invalid", "true");
}
// -> 고른 색(팔레트 키 또는 #RRGGBB), 취소는 null
function askColor(cur) {
  return new Promise((res) => {
    kVal = L.cleanColor(cur) || "#5B5BD6";
    $("k-pal").replaceChildren(swatches("radio", null, (k) => { kVal = k; kSync(); }, true));
    kSync();
    colorDlg.returnValue = "cancel";
    colorDlg.addEventListener("close", () => res(colorDlg.returnValue === "ok" ? kVal : null), { once: true });
    colorDlg.showModal();
    kHex.select();
  });
}
kHex.addEventListener("input", () => { const t = kHex.value.trim(); kVal = L.cleanColor(t.startsWith("#") ? t : "#" + t); kSync(true); });
kNative.addEventListener("input", () => { kVal = kNative.value.toUpperCase(); kSync(); });
$("k-ok").addEventListener("click", () => colorDlg.close("ok"));
$("k-cancel").addEventListener("click", () => colorDlg.close("cancel"));
colorDlg.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing && e.target.matches("input") && !$("k-ok").disabled) { e.preventDefault(); colorDlg.close("ok"); }
});

/* ---------- 시작 ---------- */
async function init() {
  loadError = false;
  try {
    db = db || await openDb();
    const [m, tb] = await metaGet();
    board = { ...DEFAULTS, ...(m || {}) };
    board.groups = L.cleanGroups(board.groups);
    if (!m) board.sidebarOpen = innerWidth >= 1024; // 좁은 화면은 목록을 접고 시작
    tombs = Array.isArray(tb) ? tb : [];
    cards = await dbAll();
    cards.forEach((c) => { // 동기화 도입 전 카드 보정
      if (!num(c.updatedAt)) c.updatedAt = c.createdAt;
      c.remoteSha = c.remoteSha || null;
      c.dirty = !!c.dirty;
      c.group = L.cleanGroup(c.group);
    });
    renumberZ();
  } catch {
    loadError = true;
    cards = [];
  }
  $("sort").value = board.sort;
  setSidebar(board.sidebarOpen);
  setView(board.view);
  applyBoard();
  renderAllCards();
  refresh();
}
// 사용법 띠: 닫으면 기억하고, 도구 줄의 "사용법"으로 다시 연다
function setHints(on) {
  $("hints").hidden = !on;
  $("btn-help").setAttribute("aria-pressed", on);
  localStorage.setItem("cb-hints", on ? "1" : "0");
}
$("hints-close").addEventListener("click", () => setHints(false));
$("btn-help").addEventListener("click", () => setHints($("hints").hidden));
setHints(localStorage.getItem("cb-hints") !== "0");
$("retry").addEventListener("click", init);
init().then(() => {
  setSyncState(syncOn() ? "idle" : "off");
  if (!loadError) syncNow();
});
