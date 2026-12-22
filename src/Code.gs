/**
 * ひま札（サーバー側）
 *
 * データはスクリプトの「プロパティ」（名前と値を組で保存できる小さな置き場所）に入れる。
 *   g:グループid          … グループ名と、最後に使われた時刻
 *   s:グループid:合鍵     … 1人分の札と、それに「行く」と返事した人。1人1枚なので、出し直すと上書きされて履歴が残らない
 * 名前が「_」で終わる関数は、ブラウザから直接呼び出せない（Apps Scriptの仕様）。
 */

const HOUR = 60 * 60 * 1000;
const HOURS_ALLOWED = [1, 2, 3, 6];
const GROUP_KEEP = 60 * 24 * HOUR; // 60日間だれも札を出さなかったグループは消す
const MAX_GROUPS = 200;            // 保存容量（全体で500KB）を使い切らないための上限
const MAX_MEMBERS = 30;            // 1グループで同時に出せる札の上限

// 問い合わせ先のURL（Googleフォームなど）。空のままなら、画面にリンクは出ない
const CONTACT_URL = '';

/* ---------- 画面の入口 ---------- */

// URLの末尾に ?g=グループid が付いていればグループの画面、なければ作成画面を出す
function doGet(e) {
  const template = HtmlService.createTemplateFromFile('index');
  const boot = { groupId: e.parameter.g || '', url: ScriptApp.getService().getUrl(), contact: CONTACT_URL };
  // 「<」を置き換えるのは、URLに書かれた文字がHTMLタグとして動くのを防ぐため
  template.boot = JSON.stringify(boot).replace(/</g, '\\u003c');
  return template.evaluate()
    .setTitle('ひま札')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/* ---------- ブラウザから呼ばれる機能 ---------- */

function createGroup(name) {
  const groupName = text_(name, 'グループ名', 20);
  return withLock_(function () {
    const all = purge_();
    const count = Object.keys(all).filter(function (key) { return key.indexOf('g:') === 0; }).length;
    if (count >= MAX_GROUPS) throw new Error('グループの数が上限に達しています。');
    const id = Utilities.getUuid(); // 推測できない文字列なので、URLを知る人だけが入れる
    write_('g:' + id, { name: groupName, usedAt: Date.now() });
    return id;
  });
}

// グループの画面に出す情報。他の人の合鍵は絶対に返さない
function getGroup(groupId, token) {
  checkId_(groupId);
  checkId_(token);
  let all = readAll_();
  if (hasExpired_(all)) all = withLock_(purge_);
  const group = all['g:' + groupId];
  if (!group) throw new Error('このグループは見つかりませんでした。URLを確認してください。');

  const prefix = 's:' + groupId + ':';
  const statuses = Object.keys(all)
    .filter(function (key) { return key.indexOf(prefix) === 0; })
    .map(function (key) {
      const s = all[key];
      const going = s.going || [];
      return {
        id: s.id, name: s.name, area: s.area, note: s.note, until: s.until, mine: key === prefix + token,
        going: going.map(function (p) { return p.name; }),
        joined: going.some(function (p) { return p.token === token; }),
      };
    })
    .sort(function (a, b) { return b.until - a.until; });
  return { name: group.name, statuses: statuses };
}

// 札を出す。消える時刻はサーバーの時計で決める
function putStatus(input) {
  checkId_(input.groupId);
  checkId_(input.token);
  const name = text_(input.name, '名前', 10);
  const area = text_(input.area, '場所', 12);
  const note = String(input.note || '').trim().slice(0, 20);
  const hours = Number(input.hours);
  if (HOURS_ALLOWED.indexOf(hours) < 0) throw new Error('時間を選んでください。');

  withLock_(function () {
    const all = purge_();
    const group = all['g:' + input.groupId];
    if (!group) throw new Error('このグループは見つかりませんでした。');
    const prefix = 's:' + input.groupId + ':';
    const key = prefix + input.token;
    const count = Object.keys(all).filter(function (k) { return k.indexOf(prefix) === 0; }).length;
    if (!all[key] && count >= MAX_MEMBERS) throw new Error('札が上限の' + MAX_MEMBERS + '枚に達しています。');

    // 時間を延ばしただけなら返事を残す。場所か、したいことが変わったら、行くかどうかを決め直してもらう
    const old = all[key];
    const same = old && old.area === area && old.note === note;
    write_(key, {
      id: same ? old.id : Utilities.getUuid(), // 返事の宛先。合鍵は本人以外に渡せないので、別の番号を使う
      name: name, area: area, note: note, until: Date.now() + hours * HOUR,
      going: same ? old.going || [] : [],
    });
    write_('g:' + input.groupId, { name: group.name, usedAt: Date.now() });
  });
  return getGroup(input.groupId, input.token);
}

// 札を下げる。合鍵が一致する自分の札だけが消える
function removeStatus(groupId, token) {
  checkId_(groupId);
  checkId_(token);
  withLock_(function () {
    PropertiesService.getScriptProperties().deleteProperty('s:' + groupId + ':' + token);
  });
  return getGroup(groupId, token);
}

// ほかの人の札に「行く」と返事する。もう一度呼ぶと取り消す（going が false のとき）
function answer(input) {
  checkId_(input.groupId);
  checkId_(input.token);
  checkId_(input.statusId);
  const name = input.going ? text_(input.name, '名前', 10) : '';
  withLock_(function () {
    const all = purge_();
    const prefix = 's:' + input.groupId + ':';
    const key = Object.keys(all).find(function (k) { return k.indexOf(prefix) === 0 && all[k].id === input.statusId; });
    if (!key) throw new Error('この札はもう下げられたか、内容が変わりました。');
    if (key === prefix + input.token) throw new Error('自分の札には返事できません。');
    const status = all[key];
    // 同じ人の返事を消してから足すので、2回押しても1人分のまま
    status.going = (status.going || []).filter(function (p) { return p.token !== input.token; });
    if (input.going) {
      if (status.going.length >= MAX_MEMBERS) throw new Error('返事が上限の' + MAX_MEMBERS + '人に達しています。');
      status.going.push({ token: input.token, name: name });
    }
    write_(key, status);
  });
  return getGroup(input.groupId, input.token);
}

/* ---------- 内部で使う部品 ---------- */

function readAll_() {
  const raw = PropertiesService.getScriptProperties().getProperties();
  const all = {};
  Object.keys(raw).forEach(function (key) {
    if (/^[gs]:/.test(key)) all[key] = JSON.parse(raw[key]);
  });
  return all;
}

function write_(key, value) {
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(value));
}

function isExpired_(key, value) {
  if (key.indexOf('s:') === 0) return value.until <= Date.now();
  return value.usedAt + GROUP_KEEP <= Date.now();
}

function hasExpired_(all) {
  return Object.keys(all).some(function (key) { return isExpired_(key, all[key]); });
}

// 時間切れのデータを保存場所からも消し、残ったものを返す。withLock_ の中で呼ぶ
function purge_() {
  const all = readAll_();
  Object.keys(all).forEach(function (key) {
    if (!isExpired_(key, all[key])) return;
    PropertiesService.getScriptProperties().deleteProperty(key);
    delete all[key];
  });
  return all;
}

// 同時に2人が操作しても順番に処理する
function withLock_(work) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000); // 先に処理中の人がいれば、最大10秒待つ
  try {
    return work();
  } finally {
    lock.releaseLock();
  }
}

function text_(value, label, max) {
  const text = String(value || '').trim();
  if (!text) throw new Error(label + 'を入力してください。');
  if (text.length > max) throw new Error(label + 'は' + max + '文字以内にしてください。');
  return text;
}

function checkId_(id) {
  if (!/^[0-9a-f-]{36}$/.test(String(id))) throw new Error('URLが正しくありません。');
}
