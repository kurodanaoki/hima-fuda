// Googleの代わりをする、テスト用の小さな部品。src/Code.gs を手元のNode.jsで動かすために使う。
// 本物と完全に同じではないので、公開後に本物のGoogle上でも必ず試すこと。
const fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const src = f => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');

function fakeGoogle(url = 'https://example.test/exec') {
  const state = { now: Date.parse('2027-01-04T10:00:00+09:00'), props: {}, sheets: {}, mails: [], quota: 100, locked: false, mailError: false, triggers: [], alerts: [], ui: true, fetched: [] };
  class FakeDate extends Date { constructor(...a) { a.length ? super(...a) : super(state.now); } static now() { return state.now; } }

  // シート。セルの値を2次元の配列で持つ
  function makeSheet() {
    const cells = [];
    const strip = v => String(v).replace(/^'/, ''); // 先頭の ' は「文字として扱う」印で、値には入らない
    return {
      cells,
      getMaxRows: () => 1000, insertRowsAfter() {}, getLastRow: () => cells.length,
      deleteRow(r) { cells.splice(r - 1, 1); },
      getDataRange: () => ({ getValues: () => cells.map(r => [...r]) }),
      getRange: (r, c) => ({
        setNumberFormat() {},
        setValues(rows) { rows.forEach((row, i) => { cells[r - 1 + i] = cells[r - 1 + i] || []; row.forEach((v, j) => { cells[r - 1 + i][c - 1 + j] = strip(v); }); }); },
        setValue(v) { cells[r - 1][c - 1] = strip(v); },
      }),
    };
  }
  const env = {
    console: { error() {} }, Date: FakeDate,
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      formatDate: (d, zone, form) => new Date(d.getTime() + 9 * 3600000).toISOString().slice(form === 'HH:mm' ? 11 : 0, 16), // このアプリで使う形だけ対応
    },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => state.props[k] ?? null, getProperties: () => ({ ...state.props }),
      setProperty: (k, v) => { state.props[k] = String(v); }, deleteProperty: k => { delete state.props[k]; },
    }) },
    LockService: { getScriptLock: () => ({
      waitLock() { if (state.locked) throw new Error('二重のロック'); state.locked = true; }, releaseLock() { state.locked = false; },
    }) },
    SpreadsheetApp: { flush() {},
      getUi() { if (!state.ui) throw new Error('画面がない'); return { alert: t => { state.alerts.push(t); } }; }, getActiveSpreadsheet: () => ({
      getSheetByName: n => state.sheets[n] || null, insertSheet: n => (state.sheets[n] = makeSheet()),
    }) },
    ScriptApp: {
      getService: () => ({ getUrl: () => url }),
      getProjectTriggers: () => state.triggers.map(n => ({ getHandlerFunction: () => n })),
      deleteTrigger: t => { state.triggers.splice(state.triggers.indexOf(t.getHandlerFunction()), 1); },
      newTrigger: n => { const t = { timeBased: () => t, everyDays: () => t, atHour: () => t, inTimezone: () => t, create: () => { state.triggers.push(n); } }; return t; },
    },
    UrlFetchApp: { fetch(u, o) { state.fetched.push({ url: u, body: JSON.parse(o.payload) }); if (state.fetchError) throw new Error('通信できない'); return { getResponseCode: () => 204 }; } },
    MailApp: {
      getRemainingDailyQuota: () => state.quota,
      sendEmail(m) { if (state.locked) throw new Error('ロック中の送信'); if (state.mailError) throw new Error('送信失敗'); state.quota--; state.mails.push(m); },
    },
    HtmlService: { createTemplateFromFile: name => {
      const t = { evaluate: () => {
        const page = { html: src(name + '.html').replace('<?!= boot ?>', () => t.boot)
          .replace(/<\?!= HtmlService\.createHtmlOutputFromFile\('(\w+)'\)\.getContent\(\) \?>/, (_, n) => src(n + '.html')), setTitle: () => page, addMetaTag: () => page };
        return page;
      } };
      return t;
    } },
  };
  vm.createContext(env);
  vm.runInContext(src('Code.gs'), env);
  // ブラウザから呼ぶときと同じ条件にする：「_」で終わる関数は呼べず、値はJSONにして受け渡す
  function call(name, ...args) {
    if (name.endsWith('_') || typeof env[name] !== 'function') throw new Error('呼べない関数: ' + name);
    const result = env[name](...JSON.parse(JSON.stringify(args)));
    return result === undefined ? null : JSON.parse(JSON.stringify(result));
  }
  return { state, call, page: parameter => env.doGet({ parameter }).html, env };
}
module.exports = { fakeGoogle };
