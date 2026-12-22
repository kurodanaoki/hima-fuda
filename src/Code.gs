/**
 * ひま札（サーバー側）
 *
 * データはスクリプトの「プロパティ」（名前と値を組で保存できる小さな置き場所）に入れる。
 *   g:グループid          … グループ名、最後に使われた時刻、お知らせ先（Discord）のURL
 *   s:グループid:合鍵     … 1人分の札と、それに「行く」と返事した人。1人1枚なので、出し直すと上書きされて履歴が残らない
 * 名前が「_」で終わる関数は、ブラウザから直接呼び出せない（Apps Scriptの仕様）。
 */

const HOUR = 60 * 60 * 1000;
const HOURS_ALLOWED = [1, 2, 3, 6];
const GROUP_KEEP = 60 * 24 * HOUR; // 60日間だれも札を出さなかったグループは消す
const UNUSED_KEEP = 3 * 24 * HOUR; // 一度も札が出ていないグループは、3日で消す。いたずらで大量に作られても、すぐ空くように
const MAX_AHEAD = 24 * HOUR;       // 予告できるのは24時間先まで
const MAX_GROUPS = 200;            // 保存容量（全体で500KB）を使い切らないための上限
const MAX_NEW_GROUPS = 20;         // 1時間に作れるグループの数
const MAX_MEMBERS = 30;            // 1グループで同時に出せる札の上限

// 問い合わせ先のURL（Googleフォームなど）。空のままなら、画面にリンクは出ない
const CONTACT_URL = '';

/* ---------- 画面の入口 ---------- */

// URLの末尾に ?g=グループid が付いていればグループの画面、なければ作成画面を出す
function doGet(e) { // 権限の許可のために編集画面から動かしたときは、e がない
  const template = HtmlService.createTemplateFromFile('index');
  const boot = { groupId: (e && e.parameter.g) || '', url: ScriptApp.getService().getUrl(), contact: CONTACT_URL };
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
    const recent = Object.keys(all).filter(function (key) { return key.indexOf('g:') === 0 && all[key].madeAt > Date.now() - HOUR; }).length;
    if (recent >= MAX_NEW_GROUPS) throw new Error('グループの作成が集中しています。1時間ほど後に、もう一度試してください。');
    const id = Utilities.getUuid(); // 推測できない文字列なので、URLを知る人だけが入れる
    write_('g:' + id, { name: groupName, madeAt: Date.now(), usedAt: Date.now(), used: false });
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
        id: s.id, name: s.name, area: s.area, note: s.note, from: s.from || 0, until: s.until, max: s.max || 0, mine: key === prefix + token,
        going: going.map(function (p) { return { name: p.name, word: p.word || '' }; }),
        joined: going.some(function (p) { return p.token === token; }),
      };
    })
    .sort(function (a, b) { return b.until - a.until; });
  return { name: group.name, notify: Boolean(group.hook), statuses: statuses }; // お知らせ先のURLは返さない
}

// 札を出す。消える時刻はサーバーの時計で決める
function putStatus(input) {
  checkId_(input.groupId);
  checkId_(input.token);
  const name = text_(input.name, '名前', 10);
  const area = text_(input.area, '場所', 12);
  const note = clean_(input.note).slice(0, 20);
  const hours = Number(input.hours);
  if (HOURS_ALLOWED.indexOf(hours) < 0) throw new Error('時間を選んでください。');
  const max = Number(input.max || 0); // 何人まで来てよいか。0は制限なし
  if (!Number.isInteger(max) || max < 0 || max > MAX_MEMBERS) throw new Error('人数は0〜' + MAX_MEMBERS + 'にしてください。');
  const start = Number(input.from || 0); // 始まりの時刻。0か過去なら「今すぐ」
  if (!Number.isFinite(start) || start > Date.now() + MAX_AHEAD) throw new Error('始まりの時刻は、24時間以内にしてください。');
  const from = Math.max(start, Date.now());

  const news = withLock_(function () {
    const all = purge_();
    const group = all['g:' + input.groupId];
    if (!group) throw new Error('このグループは見つかりませんでした。');
    const prefix = 's:' + input.groupId + ':';
    const key = prefix + input.token;
    const count = Object.keys(all).filter(function (k) { return k.indexOf(prefix) === 0; }).length;
    if (!all[key] && count >= MAX_MEMBERS) throw new Error('札が上限の' + MAX_MEMBERS + '枚に達しています。');

    // 時間を延ばしただけなら返事を残す。場所か、したいことが変わったら、行くかどうかを決め直してもらう
    const old = all[key];
    const ahead = function (t) { return t > Date.now() ? t : 0; }; // 始まった予告は「今すぐ」と同じに扱う
    const same = old && old.area === area && old.note === note && ahead(start) === ahead(old.from || 0);
    write_(key, {
      id: same ? old.id : Utilities.getUuid(), // 返事の宛先。合鍵は本人以外に渡せないので、別の番号を使う
      name: name, area: area, note: note, from: start > Date.now() ? from : 0, until: from + hours * HOUR, max: max,
      going: same ? old.going || [] : [],
    });
    group.usedAt = Date.now();
    group.used = true;
    // 新しい札のときだけ知らせる。1人につき5分に1回、グループ全体で1時間に10回まで。
    // 札を下げて出し直しても数え直しにならないよう、知らせた記録はグループの側に残す
    group.told = (group.told || []).filter(function (t) { return t.at > Date.now() - HOUR; });
    const again = group.told.some(function (t) { return t.token === input.token && t.at > Date.now() - 5 * 60000; });
    const tell = !same && group.hook && !again && group.told.length < 10;
    if (tell) group.told.push({ token: input.token, at: Date.now() });
    write_('g:' + input.groupId, group);
    if (!tell) return null;
    const saved = readAll_()[key];
    return { hook: group.hook, text: name + 'がひま札を出しました：' + area + (note ? '・' + note : '') + '（' + when_(saved) + '）\n' + ScriptApp.getService().getUrl() + '?g=' + input.groupId };
  });
  if (news) tell_(news.hook, news.text); // 通信は時間がかかるので、順番待ちの外で行う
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
  const word = clean_(input.word).slice(0, 12); // 「30分後に着く」などのひとこと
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
      if (status.max && status.going.length >= status.max) throw new Error('この札は、もう' + status.max + '人そろいました。');
      status.going.push({ token: input.token, name: name, word: word });
    }
    write_(key, status);
  });
  return getGroup(input.groupId, input.token);
}

// 札が出たことを、Discordのチャンネルに知らせる設定。空のURLを渡すと止まる
function setNotify(groupId, token, url) {
  checkId_(groupId);
  checkId_(token);
  const hook = String(url || '').trim();
  // 送り先はDiscordだけに限る。どこへでも送れると、このアプリが攻撃の踏み台に使われてしまう
  if (hook && !/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d{5,25}\/[\w-]{20,100}$/.test(hook)) {
    throw new Error('DiscordのウェブフックのURLを貼り付けてください。');
  }
  const found = readAll_()['g:' + groupId];
  if (!found) throw new Error('このグループは見つかりませんでした。');
  // 先に試し送りをする。間違ったURLを貼っても、今までの設定は残る
  if (hook && !tell_(hook, '「' + found.name + '」に札が出たら、ここに知らせます。')) throw new Error('Discordに送れませんでした。URLを確認してください。');
  withLock_(function () {
    const group = purge_()['g:' + groupId];
    if (!group) throw new Error('このグループは見つかりませんでした。');
    if (hook) group.hook = hook; else delete group.hook;
    write_('g:' + groupId, group);
  });
  return getGroup(groupId, token);
}

/* ---------- 内部で使う部品 ---------- */

// Discordへ送る。失敗しても札は出せるように、エラーは外に出さず false を返す
function tell_(hook, text) {
  try {
    const response = UrlFetchApp.fetch(hook, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }), // 「@everyone」と書かれても全員に通知しない
    });
    return response.getResponseCode() < 300;
  } catch (e) {
    console.error('Discordに送れませんでした'); // URLは秘密なので、記録に残さない
    return false;
  }
}

function when_(status) {
  const hm = function (t) { return Utilities.formatDate(new Date(t), 'Asia/Tokyo', 'HH:mm'); };
  return (status.from ? hm(status.from) + 'から' : '') + hm(status.until) + 'まで';
}

// 改行などを空白に変える。1行の項目に使う
function clean_(value) { return String(value || '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim(); }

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
  return value.usedAt + (value.used ? GROUP_KEEP : UNUSED_KEEP) <= Date.now();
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
  const text = clean_(value);
  if (!text) throw new Error(label + 'を入力してください。');
  if (text.length > max) throw new Error(label + 'は' + max + '文字以内にしてください。');
  return text;
}

function checkId_(id) {
  if (!/^[0-9a-f-]{36}$/.test(String(id))) throw new Error('URLが正しくありません。');
}
