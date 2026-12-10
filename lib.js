// DOM 없는 순수 계산. 브라우저에서는 globalThis.Lib, node에서는 module.exports로 쓴다.
(function () {
  const MIN_W = 120, MIN_H = 80;
  const KIND_LABEL = { text: "글", rich: "서식 글", table: "표", image: "이미지" };

  // 카드 색 팔레트는 여기 한 곳. null = 종류별 자동색
  const COLORS = {
    butter: { label: "버터", hex: "#FFF4D6" }, mint: { label: "민트", hex: "#DDF3E4" }, sky: { label: "하늘", hex: "#DCEBFB" },
    pink: { label: "분홍", hex: "#FBE0EA" }, lavender: { label: "라벤더", hex: "#E6E0FA" }, peach: { label: "살구", hex: "#FFE3D1" },
    gray: { label: "회색", hex: "#ECEAF0" },
  };
  const isKey = (k) => typeof k === "string" && Object.prototype.hasOwnProperty.call(COLORS, k);
  // 색 값은 팔레트 키 또는 #RRGGBB
  const validColor = (k) => isKey(k) || (typeof k === "string" && /^#[0-9a-f]{6}$/i.test(k));
  // 저장용으로 정리: 팔레트 키는 그대로, #abc/#aabbcc는 대문자 #RRGGBB, 그 밖은 null
  function cleanColor(v) {
    if (isKey(v)) return v;
    const m = typeof v === "string" && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
    if (!m) return null;
    return "#" + (m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1]).toUpperCase();
  }
  const colorHex = (k) => (isKey(k) ? COLORS[k].hex : validColor(k) ? k.toUpperCase() : null);
  // 그 색 바탕에서 대비가 큰 글자색(어두운 글자 또는 흰 글자)
  const INK = "#2B2A3A", WHITE = "#FFFFFF";
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  function textOn(k) {
    const hex = colorHex(k);
    if (!hex) return INK;
    const l = lum(hex);
    return (l + 0.05) / (lum(INK) + 0.05) >= 1.05 / (l + 0.05) ? INK : WHITE;
  }

  // 검색 일치: 2자 미만이면 전부 통과, 이름+내용(대소문자 무시)
  function matchCard(card, query) {
    const q = (query || "").trim().toLowerCase();
    if (q.length < 2) return true;
    return (card.name || "").toLowerCase().includes(q) || (card.text || "").toLowerCase().includes(q);
  }

  // 정렬 3종: created(최신 등록순) / copied(최신 복사순) / name(가나다순). 원본은 건드리지 않는다.
  function sortCards(cards, sort) {
    const list = cards.slice();
    if (sort === "name") return list.sort((a, b) => a.name.localeCompare(b.name, "ko"));
    if (sort === "copied") {
      return list.sort((a, b) => (b.copiedAt || 0) - (a.copiedAt || 0) || b.createdAt - a.createdAt);
    }
    return list.sort((a, b) => b.createdAt - a.createdAt);
  }

  // 카드를 판 안쪽으로 당긴다. 판보다 크면 판 크기에 맞게 줄인다.
  function clampCard(c, W, H) {
    const w = Math.min(c.w, W), h = Math.min(c.h, H);
    return {
      x: Math.min(Math.max(c.x, 0), W - w),
      y: Math.min(Math.max(c.y, 0), H - h),
      w, h,
    };
  }
  function clampCards(cards, W, H) {
    return cards.map((c) => Object.assign({}, c, clampCard(c, W, H)));
  }

  // 그룹 이름 정리: 문자열이 아니거나 비면 null, 앞뒤 공백 제거, 30자까지
  const cleanGroup = (v) => (typeof v === "string" ? v.trim().slice(0, 30).trim() || null : null);

  // 그룹별 부가 정보 { [이름]: { color, closed } } 정리. 이름이 잘못됐거나 객체가 아닌 항목은 버리고 200개까지. 키 충돌이 없게 프로토타입 없는 객체로 돌려준다
  function cleanGroups(v) {
    const out = Object.create(null);
    if (!v || typeof v !== "object" || Array.isArray(v)) return out;
    let n = 0;
    for (const k of Object.keys(v)) {
      const e = v[k];
      if (n >= 200) break;
      if (cleanGroup(k) !== k || !e || typeof e !== "object") continue;
      out[k] = { color: cleanColor(e.color), closed: e.closed === true };
      n++;
    }
    return out;
  }

  // 점이 들어가는 그룹 이름. boxes: [{ name, x, y, w, h }], 겹치면 면적이 가장 작은 것, 없으면 null
  function dropGroup(p, boxes) {
    let best = null, area = Infinity;
    for (const b of boxes) {
      if (p.x < b.x || p.x > b.x + b.w || p.y < b.y || p.y > b.y + b.h) continue;
      if (b.w * b.h < area) { best = b.name; area = b.w * b.h; }
    }
    return best;
  }

  // 카드들의 group 값에서 그룹을 만든다: [{ name, cards }], 이름 가나다순, 그룹 없음(name null)은 맨 뒤. 카드 순서는 유지
  function groupCards(cards) {
    const map = new Map();
    for (const c of cards) {
      const name = c.group || null;
      if (!map.has(name)) map.set(name, []);
      map.get(name).push(c);
    }
    const out = [...map].map(([name, list]) => ({ name, cards: list }));
    return out.sort((a, b) => (a.name === null) - (b.name === null) || (a.name === null ? 0 : a.name.localeCompare(b.name, "ko")));
  }

  // 행렬 -> 탭·줄바꿈 구분 글자 (칸 안의 탭·줄바꿈은 공백으로)
  // ponytail: 칸 안 줄바꿈을 따옴표로 감싸지 않고 공백으로 바꿈, 엑셀식 인용이 필요하면 여기서 처리
  function matrixToTsv(rows) {
    return rows
      .map((r) => r.map((cell) => String(cell).replace(/[\t\r\n\s]+/g, " ").trim()).join("\t"))
      .join("\n");
  }

  // 종류 판정: 표가 있는 HTML = 표, 그 밖의 HTML = 서식 글, 글자 없는 이미지 = 이미지, 나머지 = 글
  function kindOf({ html, text, image }) {
    if (html) return /<table[\s>]/i.test(html) ? "table" : "rich";
    if (image && !(text || "").trim()) return "image";
    return "text";
  }

  // 새 카드 이름: "표 12-07 14:30"
  function autoName(kind, d) {
    const p = (n) => String(n).padStart(2, "0");
    return `${KIND_LABEL[kind]} ${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  // 동기화 판단. 로컬 카드가 "바뀐 것"이면(dirty이거나 한 번도 못 맞춘 것) updatedAt이 큰 쪽이 이긴다(같으면 원격).
  const changed = (c) => !!c.dirty || !c.remoteSha;
  const localWins = (c, remoteUpdated) => changed(c) && (c.updatedAt || 0) > remoteUpdated;

  // remote: [{id, sha}], locals: [{id, remoteSha, dirty, updatedAt}], tombs: [{id, sha}],
  // remoteUpdated: 받아 본 원격 카드의 { id: updatedAt }(없으면 아직 못 받아 본 것: download만 쓴다)
  // -> download(받아야 할 것) / take(원격으로 바꿈) / keep(로컬 유지, sha만 갱신) / deleteLocal / resetSha /
  //    upload(올릴 로컬 id) / deleteRemote({id, sha}) / dropTombs(원격에 이미 없는 삭제 목록 id)
  function planSync(remote, locals, tombs, remoteUpdated) {
    const ru = remoteUpdated || {};
    const rsha = new Map(remote.map((r) => [r.id, r.sha]));
    const tomb = new Set(tombs.map((t) => t.id));
    const lmap = new Map(locals.map((c) => [c.id, c]));
    const p = { download: [], take: [], keep: [], deleteLocal: [], resetSha: [], upload: [], deleteRemote: [], dropTombs: [] };
    for (const r of remote) {
      const c = lmap.get(r.id);
      if (tomb.has(r.id) || (c && c.remoteSha === r.sha)) continue;
      p.download.push(r);
      if (ru[r.id] === undefined) continue;
      (c && localWins(c, ru[r.id]) ? p.keep : p.take).push(r);
    }
    const take = new Set(p.take.map((r) => r.id)), keep = new Set(p.keep.map((r) => r.id));
    for (const c of locals) {
      const rs = rsha.get(c.id);
      if (rs === undefined && c.remoteSha) { // 원격에서 지워진 카드: 깨끗하면 로컬도 지우고, 고친 게 있으면 다시 올린다
        if (!c.dirty) { p.deleteLocal.push(c.id); continue; }
        p.resetSha.push(c.id);
      }
      if (changed(c) || p.resetSha.includes(c.id)) {
        if (!take.has(c.id) && (rs === undefined || rs === c.remoteSha || keep.has(c.id))) p.upload.push(c.id);
      }
    }
    for (const t of tombs) {
      const s = rsha.get(t.id);
      if (s) p.deleteRemote.push({ id: t.id, sha: s }); else p.dropTombs.push(t.id);
    }
    return p;
  }

  // 앞뒤 순서(z) 계산. items: [{id, z}]. 정렬은 z, 같으면 입력 순서
  const byZ = (items) => items.map((c, i) => [c, i]).sort((a, b) => (a[0].z || 0) - (b[0].z || 0) || a[1] - b[1]).map((x) => x[0]);
  // ids를 맨 위로 올릴 때 올릴 순서(z 오름차순 id들). 이미 최상위 연속 블록이면 null
  function topBlock(items, ids) {
    const sorted = byZ(items), sub = sorted.filter((c) => ids.has(c.id)).map((c) => c.id);
    return sub.length && sorted.slice(-sub.length).every((c) => ids.has(c.id)) ? null : sub;
  }
  // ids를 상대 순서 유지한 채 전체 맨 뒤로: 새 z(1..N)를 Map(id -> z)로
  function backZ(items, ids) {
    const s = byZ(items);
    return new Map([...s.filter((c) => ids.has(c.id)), ...s.filter((c) => !ids.has(c.id))].map((c, i) => [c.id, i + 1]));
  }
  // 한 묶음(그룹) 안에서 id만 맨 뒤로: 묶음이 쓰던 z 값들을 그대로 다시 나눠 묶음의 위치는 유지. Map(id -> z)
  function sendFirstZ(items, id) {
    const s = byZ(items), zs = s.map((c) => c.z || 0);
    return new Map([...s.filter((c) => c.id === id), ...s.filter((c) => c.id !== id)].map((c, i) => [c.id, zs[i]]));
  }

  globalThis.Lib = { topBlock, backZ, sendFirstZ, MIN_W, MIN_H, KIND_LABEL, COLORS, validColor, cleanColor, colorHex, textOn, cleanGroups, dropGroup, matchCard, sortCards, cleanGroup, groupCards, clampCard, clampCards, matrixToTsv, kindOf, autoName, localWins, planSync };
  if (typeof module !== "undefined") module.exports = globalThis.Lib;
})();
