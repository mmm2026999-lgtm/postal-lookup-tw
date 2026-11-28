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
}

async function boot(userAgent = 'Node test') {
  const elements = new Map();
  const element = id => elements.get(id) || (elements.set(id, new Element(id)), elements.get(id));
  let recognizerStarts = 0;
  let synthesisSpeaks = 0;
  class Recognition { start() { recognizerStarts++; } stop() {} }
  const window = {
    SpeechRecognition: Recognition,
    webkitSpeechRecognition: Recognition,
    speechSynthesis: { cancel() {}, speak() { synthesisSpeaks++; } },
    addEventListener() {},
  };
  const context = {
    document: { getElementById: element, createElement: () => new Element() },
    window,
    navigator: { userAgent, serviceWorker: { register: async () => {} } },
    fetch: async () => ({ ok: true, json: async () => db }),
    SpeechSynthesisUtterance: class {},
    console,
  };
  vm.runInNewContext(app, context);
  await new Promise(resolve => setImmediate(resolve));
  return { elements, element, recognizerStarts: () => recognizerStarts, synthesisSpeaks: () => synthesisSpeaks };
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

  const iosChrome = await boot('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) CriOS/130.0 Mobile/15E148 Safari/604.1');
  iosChrome.element('voice').handlers.click();
  assert.equal(iosChrome.recognizerStarts(), 0, 'iPhone Chrome should not claim to start an unsupported microphone session');
  assert.match(iosChrome.element('summary').textContent, /鍵盤上的聽寫麥克風/);

  const directVoice = await boot();
  directVoice.element('voice').handlers.click();
  assert.equal(directVoice.recognizerStarts(), 1, 'voice button should start recognition immediately');
  assert.equal(directVoice.synthesisSpeaks(), 0, 'voice button should not speak a prompt before listening');

  process.stdout.write('4 candidate and voice fallback checks passed\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
