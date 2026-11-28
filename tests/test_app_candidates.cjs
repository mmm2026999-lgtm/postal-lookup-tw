const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('app.js', 'utf8');
const db = JSON.parse(fs.readFileSync('data/parsed/search-index.json', 'utf8'));

class Element {
  constructor(id = '') { this.id = id; this.children = []; this.handlers = {}; this.attributes = {}; this.value = ''; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return (this._text || '') + this.children.map(child => child.textContent).join(''); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this._text = ''; this.children = [...items]; }
  addEventListener(name, handler) { this.handlers[name] = handler; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  focus() { this.focused = true; }
  setPointerCapture() {}
}

async function boot(userAgent = 'Node test') {
  const elements = new Map();
  const element = id => elements.get(id) || (elements.set(id, new Element(id)), elements.get(id));
  let recognizerStarts = 0;
  let recognizerStops = 0;
  const synthesisTexts = [];
  let lastRecognition = null;
  const windowHandlers = {};
  class Recognition {
    constructor() { lastRecognition = this; }
    start() { recognizerStarts++; }
    stop() { recognizerStops++; this.onend?.(); }
  }
  const window = {
    PointerEvent: class PointerEvent {},
    SpeechRecognition: Recognition,
    webkitSpeechRecognition: Recognition,
    speechSynthesis: { cancel() {}, speak(utterance) { synthesisTexts.push(utterance.text); } },
    addEventListener(name, handler) { windowHandlers[name] = handler; },
  };
  const context = {
    document: { getElementById: element, createElement: () => new Element() },
    window,
    navigator: { userAgent, serviceWorker: { register: async () => {} } },
    fetch: async () => ({ ok: true, json: async () => db }),
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    console,
  };
  vm.runInNewContext(app, context);
  await new Promise(resolve => setImmediate(resolve));
  return { elements, element, recognizerStarts: () => recognizerStarts, recognizerStops: () => recognizerStops,
    synthesisTexts, recognition: () => lastRecognition, windowEvent: (name, event) => windowHandlers[name]?.(event) };
}

function submit(app, value) {
  app.element('query').value = value;
  app.element('search-form').handlers.submit({ preventDefault() {} });
}

(async () => {
  const validTitles = new Set(db.postalCodes.map(([, county, area]) => `${county}${area}`));
  const app = await boot();

  submit(app, '礁溪里');
  const villageResults = app.element('results').children;
  assert.ok(villageResults.length > 0, 'a matched village name should resolve through the postcode table');
  assert.ok(villageResults.every(button => validTitles.has(button._text)), 'only postcode table areas may appear as candidates');
  assert.ok(villageResults.every(button => button.children[0].textContent.includes('郵遞區號來源表')));

  submit(app, '文化一路');
  const roadResults = app.element('results').children;
  assert.ok(roadResults.length > 0, 'a recognized road should resolve to postcode-table areas through its district');
  assert.ok(roadResults.every(button => validTitles.has(button._text)), 'road lookup must still emit only postcode-table areas');

  submit(app, '基隆市月眉路');
  const keelongRoad = app.element('results').children;
  assert.equal(keelongRoad.length, 1, 'county context should disambiguate Keelung Yue-mei Road');
  assert.equal(keelongRoad[0]._text, '基隆市信義區');
  assert.match(keelongRoad[0].children[0].textContent, /月眉路.*基隆市信義區/);

  submit(app, '262');
  const reverse = app.element('results').children;
  const expected = db.postalCodes.filter(([code]) => code === '262').map(([, county, area]) => `${county}${area}`);
  assert.deepEqual(reverse.map(button => button._text), expected, 'three-digit reverse lookup must use the same source table');

  submit(app, '260');
  assert.equal(app.element('zip').textContent, '260');
  assert.equal(app.element('state').textContent, '快捷區');
  assert.match(app.element('summary').textContent, /260 宜蘭縣宜蘭市：全區開辦/);
  assert.equal(app.element('details').textContent, '', 'a single rule should not repeat a workbook source label below the result');

  submit(app, '265');
  assert.match(app.element('summary').textContent, /265 宜蘭縣羅東鎮：全區開辦/);

  submit(app, '974');
  assert.equal(app.element('state').textContent, '待補充');
  assert.match(app.element('summary').textContent, /974 花蓮縣壽豐：快捷表內無此區資料/);

  submit(app, '999');
  assert.equal(app.element('summary').textContent, '查無資料');
  assert.equal(app.element('details').textContent, '');

  const rulesCodes = new Set(db.expressRules.map(rule => rule.postalCode));
  const unlistedPostal = db.postalCodes.find(([code]) => !rulesCodes.has(code))[0];
  submit(app, unlistedPostal);
  assert.equal(app.element('state').textContent, '待補充', 'a missing shortcut row must not be inferred as closed');

  const iosChrome = await boot('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/130.0 Mobile/15E148 Safari/604.1');
  iosChrome.element('voice').handlers.click();
  assert.equal(iosChrome.recognizerStarts(), 0, 'iPhone Chrome should not claim to start an unsupported microphone session');
  assert.match(iosChrome.element('summary').textContent, /鍵盤上的聽寫麥克風/);

  const directVoice = await boot();
  const voiceButton = directVoice.element('voice');
  voiceButton.handlers.click();
  assert.equal(directVoice.recognizerStarts(), 1, 'tapping the voice button should start recognition');
  assert.equal(directVoice.recognition().continuous, false, 'recognition should finish the utterance and search automatically');
  directVoice.recognition().onstart();
  const heard = { isFinal: true, 0: { transcript: '基隆市月眉路' } };
  directVoice.recognition().onresult({ resultIndex: 0, results: [heard] });
  voiceButton.handlers.click();
  assert.equal(directVoice.recognizerStops(), 1, 'tapping the active voice button again should stop recognition');
  assert.equal(directVoice.element('query').value, '基隆市月眉路', 'the voice session should submit one fresh transcript');
  assert.equal(directVoice.synthesisTexts.length, 0, 'recognition should not speak prompts or candidate names');
  directVoice.element('results').children[0].handlers.click();
  assert.deepEqual(directVoice.synthesisTexts, ['2、0、1'], 'selecting a result should speak only its three-digit postal code');

  const quickStop = await boot();
  quickStop.element('voice').handlers.click();
  quickStop.element('voice').handlers.click();
  assert.equal(quickStop.recognizerStops(), 0, 'stop before recognition starts should wait for onstart');
  quickStop.recognition().onstart();
  assert.equal(quickStop.recognizerStops(), 1, 'a pending stop should run as soon as recognition starts');

  const fuzzyRegions = await boot();
  for (const phrase of ['花蓮縣秀安', '花蓮秀安', '秀安', '花蓮縣秀安鄉附近', '花蓮縣秀林鄉', '花蓮縣秀']) {
    submit(fuzzyRegions, phrase);
    const result972 = fuzzyRegions.element('results').children.find(button => button._text === '花蓮縣秀林');
    assert.ok(result972, `regional phrase ${phrase} should suggest postal code 972`);
    assert.match(result972.children[0].textContent, /972/);
  }

  const townshipSearch = await boot();
  const regionCases = [
    ['冬山', '宜蘭縣冬山', '269'],
    ['埔鹽', '彰化縣埔鹽', '516'],
    ['埔鹽鄉', '彰化縣埔鹽', '516'],
    ['彰化縣埔鹽鄉', '彰化縣埔鹽', '516'],
    ['南港', '臺北市南港區', '115'],
    ['南港區', '臺北市南港區', '115'],
    ['沙鹿', '臺中市沙鹿區', '433'],
    ['沙鹿區', '臺中市沙鹿區', '433'],
    ['臺南中西', '臺南市中西區', '700'],
    ['臺南市中西', '臺南市中西區', '700'],
    ['臺南中西區', '臺南市中西區', '700'],
    ['臺南市中西區', '臺南市中西區', '700'],
    ['台南中西', '臺南市中西區', '700'],
    ['台南市中西區', '臺南市中西區', '700'],
    ['花蓮縣吉安', '花蓮縣吉安', '973'],
    ['花蓮縣吉安區', '花蓮縣吉安', '973'],
    ['花蓮縣吉安城', '花蓮縣吉安', '973'],
    ['花蓮縣吉安市', '花蓮縣吉安', '973'],
    ['吉安任何尾字都能搜尋', '花蓮縣吉安', '973'],
    ['花蓮吉安鄉', '花蓮縣吉安', '973'],
    ['花蓮吉安鎮', '花蓮縣吉安', '973'],
  ];
  for (const [phrase, title, code] of regionCases) {
    submit(townshipSearch, phrase);
    const candidate = townshipSearch.element('results').children.find(button => button._text === title);
    assert.ok(candidate, `${phrase} should suggest ${title}`);
    assert.match(candidate.children[0].textContent, new RegExp(code));
  }

  submit(townshipSearch, '花蓮縣秀林鄉');
  townshipSearch.element('results').children.find(button => button._text === '花蓮縣秀林').handlers.click();
  submit(townshipSearch, '冬山');
  const dongshanAfterCountyContext = townshipSearch.element('results').children.find(button => button._text === '宜蘭縣冬山');
  assert.ok(dongshanAfterCountyContext, 'a new standalone township search should not be hidden by a prior county selection');

  const ambiguousRoad = await boot();
  submit(ambiguousRoad, '基隆市月眉路');
  ambiguousRoad.element('results').children[0].handlers.click();
  submit(ambiguousRoad, '光明路');
  const brightRoadResults = ambiguousRoad.element('results').children;
  assert.equal(brightRoadResults.length, 61, 'same-named roads should include every mapped postal candidate across counties');
  assert.ok(brightRoadResults.some(button => button._text.startsWith('新竹縣竹東')));
  assert.ok(brightRoadResults.some(button => button._text === '臺北市北投區'));
  assert.match(ambiguousRoad.element('summary').textContent, /找到 61 筆/);

  process.stdout.write('tap-to-start voice, approximate regional search, three-digit TTS, candidate, and voice fallback checks passed\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
