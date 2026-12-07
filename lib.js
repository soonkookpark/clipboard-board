// DOM 없는 순수 계산. 브라우저에서는 globalThis.Lib, node에서는 module.exports로 쓴다.
(function () {
  const MIN_W = 120, MIN_H = 80;
  const KIND_LABEL = { text: "글", rich: "서식 글", table: "표", image: "이미지" };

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

  globalThis.Lib = { MIN_W, MIN_H, KIND_LABEL, matchCard, sortCards, clampCard, clampCards, matrixToTsv, kindOf, autoName };
  if (typeof module !== "undefined") module.exports = globalThis.Lib;
})();
