// node test.js
const assert = require("assert");
const L = require("./lib.js");

const mk = (name, text, createdAt, copiedAt) => ({ name, text, createdAt, copiedAt });

// 검색: 2자 미만이면 전부 통과, 2자부터 이름·내용(대소문자 무시)
const c1 = mk("견적서", "합계 1000", 1, null);
assert.strictEqual(L.matchCard(c1, ""), true);
assert.strictEqual(L.matchCard(c1, "가"), true);
assert.strictEqual(L.matchCard(c1, " 가 "), true);
assert.strictEqual(L.matchCard(c1, "견적"), true);
assert.strictEqual(L.matchCard(c1, "합계"), true);
assert.strictEqual(L.matchCard(c1, "없는말"), false);
assert.strictEqual(L.matchCard(mk("A", "Hello World", 1), "hello"), true);

// 정렬 3종 + 원본 유지
const a = mk("다", "", 1, 30), b = mk("가", "", 3, null), c = mk("나", "", 2, 10);
const src = [a, b, c];
assert.deepStrictEqual(L.sortCards(src, "created").map((x) => x.name), ["가", "나", "다"]);
assert.deepStrictEqual(L.sortCards(src, "copied").map((x) => x.name), ["다", "나", "가"]);
assert.deepStrictEqual(L.sortCards(src, "name").map((x) => x.name), ["가", "나", "다"]);
assert.deepStrictEqual(src.map((x) => x.name), ["다", "가", "나"]);

// 판 축소 시 카드 당기기
assert.deepStrictEqual(L.clampCard({ x: 900, y: 700, w: 200, h: 100 }, 1000, 800), { x: 800, y: 700, w: 200, h: 100 });
assert.deepStrictEqual(L.clampCard({ x: -5, y: 10, w: 200, h: 100 }, 1000, 800), { x: 0, y: 10, w: 200, h: 100 });
assert.deepStrictEqual(L.clampCard({ x: 10, y: 10, w: 2000, h: 100 }, 1000, 800), { x: 0, y: 10, w: 1000, h: 100 });
assert.strictEqual(L.clampCards([{ id: 1, x: 900, y: 0, w: 200, h: 100 }], 1000, 800)[0].x, 800);

// 행렬 -> TSV
assert.strictEqual(L.matrixToTsv([["a", "b"], ["c\nd", "e\tf"]]), "a\tb\nc d\te f");
assert.strictEqual(L.matrixToTsv([]), "");
assert.strictEqual(L.matrixToTsv([[1, null]]), "1\tnull");

// 종류 판정
assert.strictEqual(L.kindOf({ html: "<table><tr><td>1</td></tr></table>", text: "1" }), "table");
assert.strictEqual(L.kindOf({ html: "<b>x</b>", text: "x" }), "rich");
assert.strictEqual(L.kindOf({ html: null, text: "", image: {} }), "image");
assert.strictEqual(L.kindOf({ html: null, text: "글", image: null }), "text");

// 자동 이름
assert.strictEqual(L.autoName("table", new Date(2026, 11, 7, 14, 30)), "표 12-07 14:30");

console.log("ok");
