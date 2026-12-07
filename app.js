"use strict";
// 화면·이벤트·IndexedDB. 순수 계산은 lib.js(Lib)에 있다.
const L = globalThis.Lib;

const HEAD = 32, MAX_W = 480, MAX_H = 360;
const MM_W = 180, MM_H = 140;
const NS = "http://www.w3.org/2000/svg";
const DEFAULTS = { width: 4000, height: 3000, zoom: 1, sort: "created", view: "board", sidebarOpen: true };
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

let db = null, cards = [], board = { ...DEFAULTS }, loadError = false;
let query = "", selectMode = false;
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
const dbPut = (card) => run("readwrite", (c) => c.put(card));
const dbDelete = (ids) => run("readwrite", (c) => ids.forEach((id) => c.delete(id)));
const metaGet = () => run("readonly", (c, m, set) => { const r = m.get("board"); r.onsuccess = () => set(r.result); });
const saveErrMsg = (err) => (err && err.name === "QuotaExceededError" ? MSG.quota : MSG.saveFail);
const persist = (card) => dbPut(card).catch((e) => notify(saveErrMsg(e), true));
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
const saveBoard = () => (db ? run("readwrite", (c, m) => m.put(board, "board")) : Promise.resolve()).catch((e) => notify(saveErrMsg(e), true));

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
        k.startsWith("on") || k === "srcdoc" || k === "srcset" || k === "background" || k === "poster" ||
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

/* ---------- 카드 요소 ---------- */
function buildCard(c) {
  const e = el("div", "card");
  e.dataset.id = c.id;
  e.dataset.kind = c.kind;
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
  head.append(cb, icon(c.kind), el("span", "kind", L.KIND_LABEL[c.kind]), nameBox, more);
  const body = el("div", "card-body");
  fillBody(body, c);
  e.append(head, body);
  place(c, e);
  return e;
}
function place(c, e = els.get(c.id)) {
  if (!e) return;
  e.style.left = c.x + "px"; e.style.top = c.y + "px";
  e.style.width = c.w + "px"; e.style.height = c.h + "px";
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
function emptyInfo() {
  if (loadError) return { msg: MSG.loadFail, retry: true };
  if (!cards.length) return { msg: MSG.empty };
  if (!cards.some((c) => L.matchCard(c, query))) return { msg: MSG.noResult };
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
  main.append(icon(c.kind), el("span", "chip", L.KIND_LABEL[c.kind]), el("span", "item-name", c.name),
    el("span", "item-snip", c.text.trim() ? c.text.trim().slice(0, 80) : "(이미지)"));
  main.addEventListener("click", () => activate(c));
  const view = el("button", "btn small", "카드 보기");
  view.type = "button";
  view.setAttribute("aria-label", `카드 보기: ${c.name}`);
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
function refresh() {
  $("list").replaceChildren(...L.sortCards(cards.filter((c) => L.matchCard(c, query)), board.sort).map(buildItem));
  const info = emptyInfo();
  for (const [box, p] of [[$("list-empty"), $("list-empty")], [$("board-empty"), $("board-empty").querySelector("p")]]) {
    box.hidden = !info;
    if (info) { p.textContent = info.msg; box.dataset.state = info.msg === MSG.empty ? "empty" : "other"; }
  }
  $("retry").hidden = !(info && info.retry);
  els.forEach((e, id) => e.classList.toggle("dim", !L.matchCard(byId(id), query)));
  updateSelectUI();
  drawMinimap();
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
  const shown = cards.filter((c) => L.matchCard(c, query));
  const all = shown.length > 0 && shown.every((c) => selected.has(c.id));
  const searching = query.trim().length >= 2;
  $("btn-select-all").textContent = all ? "선택 해제" : `${searching ? "검색된" : "전체"} ${shown.length}개 선택`;
  $("btn-select-all").disabled = !shown.length;
  $("btn-delete-sel").textContent = `선택 삭제 (${selected.size})`;
  $("btn-delete-sel").disabled = !selected.size;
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
  persist(card);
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
    ...L.clampCard({ x: pt.x, y: pt.y, ...size }, board.width, board.height), createdAt: now, copiedAt: null,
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
function dirAt(e, r) {
  const t = 8, x = e.clientX - r.left, y = e.clientY - r.top;
  return (y < t ? "n" : y > r.height - t ? "s" : "") + (x < t ? "w" : x > r.width - t ? "e" : "");
}
viewport.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  if (e.target === viewport && (e.offsetX > viewport.clientWidth || e.offsetY > viewport.clientHeight)) return; // 스크롤바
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
  const dir = dirAt(e, ce.getBoundingClientRect());
  g = {
    mode: dir ? "resize" : "move", dir, c, ce, sx: e.clientX, sy: e.clientY,
    o: { x: c.x, y: c.y, w: c.w, h: c.h }, moved: false,
    click: selectMode || !!e.target.closest(".card-body"),
  };
  ce.style.zIndex = ++zTop;
  ce.setPointerCapture(e.pointerId);
});
viewport.addEventListener("pointermove", (e) => {
  lastPoint = toBoard(e);
  if (!g) {
    const ce = e.target.closest && e.target.closest(".card");
    if (ce && !e.target.closest("button,input")) ce.style.setProperty("--cur", CURSORS[dirAt(e, ce.getBoundingClientRect())] || "");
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
    g.ce.classList.add("dragging");
  }
  const z = board.zoom, c = g.c, o = g.o, W = board.width, H = board.height;
  if (g.mode === "move") {
    c.x = clamp(o.x + dx / z, 0, W - c.w);
    c.y = clamp(o.y + dy / z, 0, H - c.h);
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
});
function endPointer(e) {
  if (!g) return;
  const gg = g;
  g = null;
  if (gg.mode === "pan") return viewport.classList.remove("panning");
  gg.ce.classList.remove("dragging");
  if (gg.moved) persist(gg.c);
  else if (gg.mode === "move" && gg.click && e.type === "pointerup") activate(gg.c);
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
  const ce = e.target.closest(".card");
  if (!ce) return;
  e.preventDefault();
  openMenu(menuFor(byId(ce.dataset.id)), e.clientX, e.clientY, ce);
});

/* ---------- 키보드 (카드에 초점) ---------- */
boardEl.addEventListener("keydown", (e) => {
  const ce = e.target;
  if (!ce.classList || !ce.classList.contains("card")) return;
  const c = byId(ce.dataset.id);
  const k = e.key;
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
      c.h = clamp(c.h + dy, L.MIN_H, board.height - c.y);
    } else {
      c.x = clamp(c.x + dx, 0, board.width - c.w);
      c.y = clamp(c.y + dy, 0, board.height - c.h);
    }
    place(c);
    drawMinimap();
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
function menuFor(c) {
  const items = [
    { label: "내용 보기", run: () => openViewer(c) },
    { label: "복사", run: () => copyCard(c) },
    { label: "이름 변경", run: () => { showCard(c); startRename(c); } },
    { label: "표지 변경", run: () => { coverTarget = c; $("file-cover").click(); } },
  ];
  if (c.cover) items.push({ label: "표지 제거", run: () => { const before = { cover: c.cover }; c.cover = null; renderCard(c); refresh(); commit(c, before); } });
  items.push({ label: "삭제", danger: true, run: () => deleteWithConfirm([c]) });
  return items;
}
function openMenu(items, x, y, ret) {
  closeMenu(false);
  menu.replaceChildren();
  for (const it of items) {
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
  const items = [...menu.children];
  const i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown") items[(i + 1) % items.length].focus();
  else if (e.key === "ArrowUp") items[(i - 1 + items.length) % items.length].focus();
  else if (e.key === "Home") items[0].focus();
  else if (e.key === "End") items[items.length - 1].focus();
  else if (e.key === "Escape") { e.stopPropagation(); closeMenu(true); }
  else if (e.key === "Tab") closeMenu(false);
  else return;
  e.preventDefault();
});
document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !menu.contains(e.target)) closeMenu(false); }, true);
window.addEventListener("resize", () => closeMenu(false));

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
    cards.forEach((c) => { // 줄어든 판 안으로 카드 당기기
      const next = L.clampCard(c, board.width, board.height);
      if (next.x !== c.x || next.y !== c.y || next.w !== c.w || next.h !== c.h) {
        Object.assign(c, next);
        place(c);
        persist(c);
      }
    });
    applyBoard();
    saveBoard();
    drawMinimap();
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
  mm.prepend(...cards.map((c) => {
    const d = el("div", "mm-card");
    d.dataset.kind = c.kind;
    d.style.cssText = `left:${c.x * mmScale}px;top:${c.y * mmScale}px;width:${c.w * mmScale}px;height:${c.h * mmScale}px`;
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
  setView("board");
  const z = board.zoom;
  viewport.scrollLeft = (c.x + c.w / 2) * z - viewport.clientWidth / 2;
  viewport.scrollTop = (c.y + c.h / 2) * z - viewport.clientHeight / 2;
  const e = els.get(c.id);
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
  const shown = cards.filter((c) => L.matchCard(c, query));
  const all = shown.every((c) => selected.has(c.id));
  shown.forEach((c) => (all ? selected.delete(c.id) : selected.add(c.id)));
  updateSelectUI();
});
$("btn-delete-sel").addEventListener("click", () => deleteWithConfirm(cards.filter((c) => selected.has(c.id))));
$("btn-clear").addEventListener("click", async () => {
  const r = await ask("모두 비우기", `카드 ${cards.length}개를 모두 삭제합니다. 되돌릴 수 없습니다. 먼저 내보내기로 백업할 수 있습니다.`, [
    { label: "먼저 내보내기", run: exportAll },
    CANCEL,
    { label: "삭제", value: "ok", danger: true },
  ]);
  if (r !== "ok") return;
  try { await run("readwrite", (c) => c.clear()); } catch (err) { return notify(saveErrMsg(err), true); }
  cards = [];
  selected.clear();
  renderAllCards();
  refresh();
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
// ponytail: 이미지를 base64로 JSON 하나에 담음, 수백 MB가 되면 느려지므로 그때 zip으로
async function exportAll() {
  const out = {
    app: "clipboard-board", version: 1, board: { ...board },
    cards: await Promise.all(cards.map(async (c) => ({ ...c, image: await blobToData(c.image), cover: await blobToData(c.cover) }))),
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
  }
  const have = new Set(cards.map((c) => c.id));
  if (mode === "merge") incoming.forEach((c) => { if (have.has(c.id)) c.id = crypto.randomUUID(); });
  incoming.forEach((c) => Object.assign(c, L.clampCard(c, nb.width, nb.height)));
  try {
    await run("readwrite", (cs, m) => {
      if (mode === "replace") cs.clear();
      incoming.forEach((c) => cs.put(c));
      m.put(nb, "board");
    });
  } catch (err) { return notify(saveErrMsg(err), true); }
  board = nb;
  cards = mode === "replace" ? incoming : cards.concat(incoming);
  selected.clear();
  applyBoard();
  renderAllCards();
  refresh();
  notify(`카드 ${incoming.length}개를 가져왔습니다`);
}
$("btn-export").addEventListener("click", exportAll);
$("btn-import").addEventListener("click", () => $("file-import").click());
$("file-import").addEventListener("change", (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (f) importFile(f);
});

/* ---------- 시작 ---------- */
async function init() {
  loadError = false;
  try {
    db = db || await openDb();
    const m = await metaGet();
    board = { ...DEFAULTS, ...(m || {}) };
    if (!m) board.sidebarOpen = innerWidth >= 1024; // 좁은 화면은 목록을 접고 시작
    cards = await dbAll();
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
init();
