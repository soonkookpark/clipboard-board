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

// 그룹: 이름 정리, 가나다순 묶기(그룹 없음은 맨 뒤), 카드 순서 유지
assert.strictEqual(L.cleanGroup("  견적  "), "견적");
assert.strictEqual(L.cleanGroup("   "), null);
assert.strictEqual(L.cleanGroup(5), null);
assert.strictEqual(L.cleanGroup("가".repeat(40)).length, 30);
const gs = L.groupCards([{ n: 1, group: "나" }, { n: 2, group: null }, { n: 3, group: "가" }, { n: 4, group: "나" }, { n: 5 }]);
assert.deepStrictEqual(gs.map((x) => x.name), ["가", "나", null]);
assert.deepStrictEqual(gs[1].cards.map((x) => x.n), [1, 4]);
assert.deepStrictEqual(gs[2].cards.map((x) => x.n), [2, 5]);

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

// 카드 색 검증
assert.strictEqual(L.validColor("mint"), true);
assert.strictEqual(L.validColor("red"), false);
assert.strictEqual(L.validColor("__proto__"), false);
assert.strictEqual(L.validColor(null), false);
assert.strictEqual(L.validColor(3), false);
assert.ok(Object.values(L.COLORS).every((c) => /^#[0-9A-F]{6}$/.test(c.hex) && c.label));

// 자동 이름
assert.strictEqual(L.autoName("table", new Date(2026, 11, 7, 14, 30)), "표 12-07 14:30");

// 동기화 계획
const U = "11111111-1111-4111-8111-111111111111", V = "22222222-2222-4222-8222-222222222222";
const lc = (id, o) => Object.assign({ id, remoteSha: "a", dirty: false, updatedAt: 10 }, o);
const ids = (l) => l.map((x) => x.id || x);
// 새 원격 카드: 받는다
let p = L.planSync([{ id: U, sha: "s1" }], [], [], { [U]: 5 });
assert.deepStrictEqual([ids(p.download), ids(p.take), ids(p.upload)], [[U], [U], []]);
// 같은 sha면 받지 않는다
p = L.planSync([{ id: U, sha: "a" }], [lc(U)], [], {});
assert.deepStrictEqual([p.download, p.upload, p.deleteLocal], [[], [], []]);
// 로컬 새 카드(원격에 없음, remoteSha 없음): 올린다
p = L.planSync([], [lc(U, { remoteSha: null, dirty: true })], [], {});
assert.deepStrictEqual([ids(p.upload), p.deleteLocal], [[U], []]);
// 로컬만 고침(sha 같음): 올린다
p = L.planSync([{ id: U, sha: "a" }], [lc(U, { dirty: true })], [], {});
assert.deepStrictEqual(ids(p.upload), [U]);
// 양쪽 수정 충돌: 로컬이 새것이면 유지+올리기, 원격이 새것이면 받기
p = L.planSync([{ id: U, sha: "b" }], [lc(U, { dirty: true, updatedAt: 20 })], [], { [U]: 15 });
assert.deepStrictEqual([ids(p.keep), ids(p.take), ids(p.upload)], [[U], [], [U]]);
p = L.planSync([{ id: U, sha: "b" }], [lc(U, { dirty: true, updatedAt: 20 })], [], { [U]: 25 });
assert.deepStrictEqual([ids(p.keep), ids(p.take), ids(p.upload)], [[], [U], []]);
// 로컬이 깨끗하면 원격 변경은 무조건 받는다(로컬 updatedAt이 더 커도)
p = L.planSync([{ id: U, sha: "b" }], [lc(U, { updatedAt: 99 })], [], { [U]: 15 });
assert.deepStrictEqual([ids(p.take), p.upload], [[U], []]);
// 아직 받아 보기 전(remoteUpdated 없음)에는 download만, 올리지 않는다
p = L.planSync([{ id: U, sha: "b" }], [lc(U, { dirty: true })], [], {});
assert.deepStrictEqual([ids(p.download), p.take, p.keep, p.upload], [[U], [], [], []]);
// 원격 삭제: 로컬이 깨끗하면 지우고, dirty면 sha를 비우고 다시 올린다
p = L.planSync([], [lc(U)], [], {});
assert.deepStrictEqual([p.deleteLocal, p.upload], [[U], []]);
p = L.planSync([], [lc(U, { dirty: true })], [], {});
assert.deepStrictEqual([p.deleteLocal, p.resetSha, p.upload], [[], [U], [U]]);
// 로컬 삭제(삭제 목록): 원격에 있으면 그 sha로 지우고, 받지 않는다
p = L.planSync([{ id: U, sha: "z" }], [], [{ id: U, sha: "a" }], {});
assert.deepStrictEqual([p.download, p.deleteRemote, p.dropTombs], [[], [{ id: U, sha: "z" }], []]);
// 삭제 목록인데 원격에 이미 없으면 목록에서만 뺀다
p = L.planSync([], [], [{ id: V, sha: "a" }], {});
assert.deepStrictEqual([p.deleteRemote, p.dropTombs], [[], [V]]);

console.log("ok");
