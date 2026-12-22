// サーバー側（src/Code.gs）の自動テスト。実行: node tests/check.js
const assert = require('assert'), { randomUUID } = require('crypto');
const { fakeGoogle } = require('./fake-google');
const g = fakeGoogle();
const HOUR = 3600000;
const fails = (work, text) => assert.throws(work, e => e.message.includes(text), text);
const [me, friend, other] = [randomUUID(), randomUUID(), randomUUID()];
const groupId = g.call('createGroup', 'ゼミのみんな');
const put = (token, more) => g.call('putStatus', { groupId, token, name: 'なおき', area: '梅田', note: 'ごはん', hours: 2, ...more });
const answer = (token, statusId, going = true, name = 'ゆう', word = '') => g.call('answer', { groupId, token, statusId, going, name, word });

const names = group => group.statuses[0].going.map(p => p.name);

// 札を出すと、友達にも見える。合鍵はだれにも返さない
let card = put(me).statuses[0];
assert(card.mine && card.going.length === 0);
const seen = g.call('getGroup', groupId, friend);
assert.equal(seen.statuses[0].mine, false);
assert(!JSON.stringify([card, seen]).includes(me), '合鍵がもれている');

// 「行く」：2回押しても1人分。返事した人の合鍵ももれない。取り消せる
answer(friend, card.id);
const twice = answer(friend, card.id);
assert.deepEqual(names(twice), ['ゆう']);
assert.equal(twice.statuses[0].joined, true);
const mine = g.call('getGroup', groupId, me);
assert.equal(mine.statuses[0].joined, false);
assert(!JSON.stringify(mine).includes(friend), '返事した人の合鍵がもれている');
answer(other, card.id, true, 'りん');
assert.deepEqual(names(answer(friend, card.id, false)), ['りん']);
fails(() => answer(me, card.id), '自分の札');
fails(() => answer(friend, card.id, true, ''), '名前');
fails(() => answer(friend, randomUUID()), 'もう下げられた');
fails(() => g.call('answer', { groupId: g.call('createGroup', '別'), token: friend, statusId: card.id, going: true, name: 'ゆう' }), 'もう下げられた');

// 時間を延ばすだけなら返事は残り、行き先が変わると消える
assert.deepEqual(names(put(me, { hours: 3 })), ['りん']);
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

// 予告、定員、ひとこと
{
  const start = g.state.now + 3 * HOUR;
  const s = put(me, { from: start, max: 1 }).statuses[0];
  assert.deepEqual([s.from, s.until, s.max], [start, start + 2 * HOUR, 1]);
  const r = g.call('answer', { groupId, token: friend, statusId: s.id, going: true, name: 'ゆう', word: '30分後に\n着く' });
  assert.deepEqual(r.statuses[0].going, [{ name: 'ゆう', word: '30分後に 着く' }]);
  fails(() => answer(other, s.id), '1人そろいました');
  answer(friend, s.id, false); assert.deepEqual(names(answer(other, s.id)), ['ゆう']);
  assert.equal(put(me, { from: start, max: 3 }).statuses[0].going.length, 1, '定員だけ変えたら返事は残る');
  assert.equal(put(me, { from: start + HOUR }).statuses[0].going.length, 0, '時間を変えたら決め直し');
  fails(() => put(me, { from: g.state.now + 25 * HOUR }), '24時間'); fails(() => put(me, { from: 'x' }), '24時間'); fails(() => put(me, { max: -1 }), '人数');
  assert.equal(put(me, { from: g.state.now - HOUR }).statuses[0].from, 0, '過去の時刻は今すぐにする');
}

// Discordへのお知らせ：Discord以外には送れない。URLは画面に返さない。連投しない。失敗しても札は出る
{
  const hook = 'https://discord.com/api/webhooks/123456789012345678/' + 'aB-_'.repeat(17);
  for (const bad of ['https://example.com/api/webhooks/123456789/' + 'a'.repeat(30), 'http://discord.com/api/webhooks/123456789/' + 'a'.repeat(30), hook + '/../../x', 'https://discord.com.example.com/api/webhooks/123456789/' + 'a'.repeat(30)]) fails(() => g.call('setNotify', groupId, me, bad), 'ウェブフック');
  const on = g.call('setNotify', groupId, me, hook);
  assert.equal(on.notify, true); assert(!JSON.stringify(on).includes('webhooks'));
  assert.equal(g.state.fetched.length, 1);
  g.call('removeStatus', groupId, me); put(me, { note: '@everyone' });
  assert.equal(g.state.fetched.length, 2); assert.deepEqual(g.state.fetched[1].body.allowed_mentions, { parse: [] }); assert(g.state.fetched[1].body.content.includes('梅田'));
  put(me, { area: '京都' }); assert.equal(g.state.fetched.length, 2, '5分以内は送らない');
  g.state.now += 6 * 60000; put(me, { area: '奈良' }); assert.equal(g.state.fetched.length, 3);
  g.state.fetchError = true; assert.equal(put(friend, { area: '堺' }).statuses.length, 2); g.state.fetchError = false;
  assert.equal(g.call('setNotify', groupId, me, '').notify, false);
  g.state.fetchError = true; fails(() => g.call('setNotify', groupId, me, hook), '送れませんでした'); assert.equal(g.call('getGroup', groupId, me).notify, false); g.state.fetchError = false;
  g.call('removeStatus', groupId, friend); g.call('removeStatus', groupId, me);
}

// 始まった予告を「今すぐ」で延ばしても、返事は残る。下げて出し直しても、続けては知らせない。間違ったURLで設定が消えない
{
  const h = fakeGoogle(), id = h.call('createGroup', 'A'), hook = 'https://discord.com/api/webhooks/123456789012345678/' + 'a'.repeat(60);
  const card = (x = {}) => h.call('putStatus', { groupId: id, token: me, name: 'け', area: '梅田', note: '', hours: 2, ...x }).statuses[0];
  h.call('setNotify', id, me, hook);
  const c = card({ from: h.state.now + 600000 }), told = h.state.fetched.length;
  h.call('answer', { groupId: id, token: friend, statusId: c.id, name: 'ゆ', going: true });
  h.state.now += 900000;
  assert.equal(card({ from: 0, hours: 3 }).going.length, 1); assert.equal(h.state.fetched.length, told);
  for (let i = 0; i < 5; i++) { h.call('removeStatus', id, me); card(); }
  assert.equal(h.state.fetched.length, told + 1);
  h.state.fetchError = true; fails(() => h.call('setNotify', id, me, hook + 'b'), '送れませんでした'); h.state.fetchError = false;
  assert.equal(h.call('getGroup', id, me).notify, true); assert(!JSON.stringify(h.call('getGroup', id, friend)).includes(me));
  for (let i = 0; i < 19; i++) h.call('createGroup', 'z' + i);
  fails(() => h.call('createGroup', 'z'), '集中');
  h.state.now += 4 * 24 * HOUR; h.call('createGroup', 'B');
  assert.equal(Object.keys(h.state.props).filter(k => k.startsWith('g:')).length, 2, '使われていないグループは3日で消え、使ったグループは残る');
}

// 上限と入力の検査
for (let i = 0; i < 30; i++) put(randomUUID());
fails(() => put(me), '上限');
fails(() => put(me, { hours: 99 }), '時間');
fails(() => put(me, { groupId: 'x' }), 'URL');
fails(() => put(me, { name: 'あ'.repeat(11) }), '10文字');
// 返事が最大まで増えても、1件の保存上限（9KB）に収まる
const target = g.call('getGroup', groupId, me).statuses[0].id;
for (let i = 0; i < 30; i++) answer(randomUUID(), target, true, 'あいうえおかきくけこ', 'あいうえおかきくけこさし');
fails(() => answer(me, target), '30人');
assert(Math.max(...Object.values(g.state.props).map(v => Buffer.byteLength(v))) < 9000);

g.state.now += 61 * 24 * HOUR;
fails(() => g.call('getGroup', groupId, me), '見つかりません');
for (const name of ['readAll_', 'write_', 'purge_', 'tell_']) fails(() => g.call(name), '呼べない関数');
assert(!g.page({ g: '</script><script>alert(1)</script>' }).includes('<script>alert(1)'));
console.log('OK 札、行くの返事、予告、定員、Discordへのお知らせ、時間切れ、上限、合鍵の秘密');
