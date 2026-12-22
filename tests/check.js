// サーバー側（src/Code.gs）の自動テスト。実行: node tests/check.js
const assert = require('assert'), { randomUUID } = require('crypto');
const { fakeGoogle } = require('./fake-google');
const g = fakeGoogle();
const HOUR = 3600000;
const fails = (work, text) => assert.throws(work, e => e.message.includes(text), text);
const [me, friend, other] = [randomUUID(), randomUUID(), randomUUID()];
const groupId = g.call('createGroup', 'ゼミのみんな');
const put = (token, more) => g.call('putStatus', { groupId, token, name: 'なおき', area: '梅田', note: 'ごはん', hours: 2, ...more });
const answer = (token, statusId, going = true, name = 'ゆう') => g.call('answer', { groupId, token, statusId, going, name });

// 札を出すと、友達にも見える。合鍵はだれにも返さない
let card = put(me).statuses[0];
assert(card.mine && card.going.length === 0);
const seen = g.call('getGroup', groupId, friend);
assert.equal(seen.statuses[0].mine, false);
assert(!JSON.stringify([card, seen]).includes(me), '合鍵がもれている');

// 「行く」：2回押しても1人分。返事した人の合鍵ももれない。取り消せる
answer(friend, card.id);
const twice = answer(friend, card.id);
assert.deepEqual(twice.statuses[0].going, ['ゆう']);
assert.equal(twice.statuses[0].joined, true);
const mine = g.call('getGroup', groupId, me);
assert.equal(mine.statuses[0].joined, false);
assert(!JSON.stringify(mine).includes(friend), '返事した人の合鍵がもれている');
answer(other, card.id, true, 'りん');
assert.deepEqual(answer(friend, card.id, false).statuses[0].going, ['りん']);
fails(() => answer(me, card.id), '自分の札');
fails(() => answer(friend, card.id, true, ''), '名前');
fails(() => answer(friend, randomUUID()), 'もう下げられた');
fails(() => g.call('answer', { groupId: g.call('createGroup', '別'), token: friend, statusId: card.id, going: true, name: 'ゆう' }), 'もう下げられた');

// 時間を延ばすだけなら返事は残り、行き先が変わると消える
assert.deepEqual(put(me, { hours: 3 }).statuses[0].going, ['りん']);
const moved = put(me, { area: '京都' }).statuses;
assert.equal(moved.length, 1, '1人1枚');
assert.deepEqual(moved[0].going, []);
fails(() => answer(friend, card.id), '内容が変わりました');

// 時間切れの札は、保存データからも消える
g.state.now += 2 * HOUR + 1;
assert.equal(g.call('getGroup', groupId, friend).statuses.length, 0);
assert(!Object.keys(g.state.props).some(k => k.startsWith('s:')));

// 札を下げられるのは本人だけ
card = put(me).statuses[0];
assert.equal(g.call('removeStatus', groupId, friend).statuses.length, 1);
assert.equal(g.call('removeStatus', groupId, me).statuses.length, 0);

// 上限と入力の検査
for (let i = 0; i < 30; i++) put(randomUUID());
fails(() => put(me), '上限');
fails(() => put(me, { hours: 99 }), '時間');
fails(() => put(me, { groupId: 'x' }), 'URL');
fails(() => put(me, { name: 'あ'.repeat(11) }), '10文字');
// 返事が最大まで増えても、1件の保存上限（9KB）に収まる
const target = g.call('getGroup', groupId, me).statuses[0].id;
for (let i = 0; i < 30; i++) answer(randomUUID(), target, true, 'あいうえおかきくけこ');
fails(() => answer(me, target), '30人');
assert(Math.max(...Object.values(g.state.props).map(v => Buffer.byteLength(v))) < 9000);

g.state.now += 61 * 24 * HOUR;
fails(() => g.call('getGroup', groupId, me), '見つかりません');
for (const name of ['readAll_', 'write_', 'purge_']) fails(() => g.call(name), '呼べない関数');
assert(!g.page({ g: '</script><script>alert(1)</script>' }).includes('<script>alert(1)'));
console.log('OK 札、行くの返事、時間切れ、上限、合鍵の秘密');
