(() => {
  const $ = (id) => document.getElementById(id);
  const form = $('search-form'), input = $('query'), list = $('results');
  let db = null, recognition = null, listening = false, speechOn = true, contextCounty = '';
  const normal = (s) => String(s || '').normalize('NFKC').replace(/[臺台]/g, '台').replace(/[\s　,，.。/、\-]/g, '').toLowerCase();
  const announce = (s) => { if (!speechOn || !('speechSynthesis' in window)) return; window.speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(s); u.lang = 'zh-TW'; window.speechSynthesis.speak(u); };
  function status(kind, text) { const card = $('result'); card.className = `result-card state-${kind}`; $('state').textContent = text; }
  function tidyZip(q) {
    const map = {'零':'0','〇':'0','洞':'0','一':'1','壹':'1','二':'2','兩':'2','兩':'2','三':'3','四':'4','五':'5','六':'6','七':'7','八':'8','九':'9'};
    let source = String(q || '').trim().replace(/^(?:中華郵政)?(?:三碼)?郵遞區號[：:]?/,'').replace(/\s/g,'');
    if (!/^[0-9零〇洞一二兩三四五六七八九壹貳參肆伍陸柒捌玖]{3}$/.test(source)) return null;
    source = [...source].map(c => map[c] ?? ({'壹':'1','貳':'2','參':'3','肆':'4','伍':'5','陸':'6','柒':'7','捌':'8','玖':'9'}[c] ?? c)).join('');
    return /^\d{3}$/.test(source) ? source : null;
  }
  function getCandidates(q) {
    if (!db || !q) return [];
    const n = normal(q), out = [];
    for (const [name,districtCode,villageCode] of db.villages) {
      const v = normal(name);
      if (v.includes(n) || n.includes(v)) { const region=(db.regions||[]).find(x=>x[1]===districtCode)?.[0]||''; const county=db.counties.find(c=>region.includes(c))||''; const postalCode=db.villagePostalCodes?.[districtCode]||''; out.push({title:name,county,postalCode,subtitle:`村里候選 · ${postalCode?`郵遞區號 ${postalCode} · `:''}行政區代碼 ${districtCode} · 村里代碼 ${villageCode}`,key:`v:${villageCode}`}); }
    }
    const countyHint = db.counties.find(c => n.includes(normal(c))) || contextCounty;
    for (const [postalCode,county,areaName,rawAreaName] of db.postalCodes) {
      const v=normal(areaName);
      if ((v.includes(n)||n.includes(v))&&(!countyHint||county===countyHint)) out.push({title:`${county}${areaName}`,county,postalCode,subtitle:`三碼郵遞區號來源表 · ${postalCode} · 原列名稱：${rawAreaName}`,key:`p:${county}:${areaName}`});
    }
    for (const [name,county,roadClass] of db.roads) {
      const v = normal(name); if ((v.includes(n) || n.includes(v)) && (!countyHint || county===countyHint)) out.push({title:name,county,subtitle:`道路候選 · ${county} · ${roadClass}`,key:`r:${county}:${name}`});
    }
    for (const [name,code] of db.regions) {
      const v = normal(name.replace('臺灣省',''));
      if (v && (v.includes(n) || n.includes(v))) {const county=db.counties.find(c=>name.includes(c))||'';const postalCode=db.villagePostalCodes?.[code]||'';out.push({title:name,county,postalCode,subtitle:`行政區代碼名稱候選 · ${postalCode?`郵遞區號 ${postalCode} · `:''}${code} · 含歷史名稱`,key:postalCode?`p:${postalCode}`:`a:${code}`});}
    }
    const unique = new Map(); for (const x of out) if (!unique.has(x.key)) unique.set(x.key,x);
    return [...unique.values()].slice(0,24);
  }
  function pick(item) {
    input.value = item.title;
    if (item.county) contextCounty = item.county;
    $('summary').textContent = item.postalCode?`${item.title}：郵遞區號 ${item.postalCode} 來自 103.12.25 前三碼表；快捷區仍需依官方規則人工確認。`:`${item.title}：找到名稱候選；郵遞區號尚未能由現有資料連結，請人工確認。`;
    $('zip').textContent = item.postalCode || '— — —'; list.replaceChildren(); $('details').textContent = item.subtitle;
    status('review','人工確認'); announce(item.postalCode?`${item.title}，郵遞區號 ${[...item.postalCode].join('、')}，快捷區待人工確認`:`${item.title}，仍需人工確認`);
  }
  function search(q = input.value.trim()) {
    input.value = q;
    $('details').textContent = '';
    if (!q) { status('pending','待補充'); $('zip').textContent='— — —'; $('summary').textContent='輸入地名以搜尋離線候選；郵遞區號與快捷區規則尚未取得。'; list.replaceChildren(); return; }
    const zip = tidyZip(q);
    if (zip) {
      const matches=db?.postalCodes.filter(x=>x[0]===zip)||[];
      $('zip').textContent=zip; status('review','人工確認'); list.replaceChildren();
      if(matches.length){$('summary').textContent=`${zip} 對應來源表中的 ${matches.length} 筆地區。表格版本為 103.12.25；快捷區仍須按官方規則人工確認。`;for(const [postalCode,county,areaName,rawAreaName] of matches){const item={title:`${county}${areaName}`,county,postalCode,subtitle:`郵遞區號來源表 · ${postalCode} · 原列名稱：${rawAreaName}`,key:`p:${county}:${areaName}`};const b=document.createElement('button');b.className='candidate';b.type='button';b.textContent=item.title;const small=document.createElement('small');small.textContent=item.subtitle;b.append(small);b.addEventListener('click',()=>pick(item));list.append(b);}announce(`郵遞區號 ${[...zip].join('、')}，來源表對應${matches.map(x=>x[1]+x[2]).join('、')}，快捷區待確認`);}
      else{$('summary').textContent=`來源表中沒有 ${zip} 這筆記錄；這不代表郵遞區號無效，請人工確認。`; $('details').textContent='來源表版本：103.12.25';announce(`來源表沒有郵遞區號 ${[...zip].join('、')} 的記錄，請人工確認`);}return;
    }
    $('zip').textContent='— — —';
    const matches = getCandidates(q); list.replaceChildren();
    if (matches.length) {
      status('review','人工確認'); $('summary').textContent=`找到 ${matches.length} 筆名稱候選。選取候選可保留上下文；每筆地址的郵遞區號與快捷判定仍待核實。`;
      for (const item of matches) { const b=document.createElement('button'); b.className='candidate'; b.type='button'; b.textContent=item.title; const small=document.createElement('small'); small.textContent=item.subtitle; b.append(small); b.addEventListener('click',()=>pick(item)); list.append(b); }
      announce(`找到 ${matches.length} 個候選，請點選正確名稱`);
    } else { status('pending','待補充'); $('summary').textContent='離線索引沒有找到相符名稱。可補充縣市、村里或路名，或改用文字候選。'; announce('沒有找到相符名稱，請補充縣市、村里或路名'); }
  }
  form.addEventListener('submit',e=>{e.preventDefault();search();});
  $('reset').addEventListener('click',()=>{stop();contextCounty='';input.value='';list.replaceChildren();$('details').textContent='';$('zip').textContent='— — —';$('summary').textContent='輸入地名以搜尋離線候選；郵遞區號與快捷區規則尚未取得。';status('pending','待補充');input.focus();});
  $('next').addEventListener('click',()=>{contextCounty='';input.value='';list.replaceChildren();$('details').textContent='';$('zip').textContent='— — —';$('summary').textContent='請輸入下一筆地址、地名或三碼郵遞區號。';status('pending','待補充');input.focus();});
  $('speak-toggle').addEventListener('click',()=>{speechOn=!speechOn;$('speak-toggle').textContent=speechOn?'關閉播報':'開啟播報';$('speak-toggle').setAttribute('aria-pressed',String(speechOn));if(!speechOn&&'speechSynthesis'in window)window.speechSynthesis.cancel();});
  function stop(){if(recognition)recognition.stop();if('speechSynthesis'in window)window.speechSynthesis.cancel();listening=false;$('voice').setAttribute('aria-pressed','false');$('voice').textContent='🎙️ 開始語音';}
  $('stop').addEventListener('click',stop);
  $('voice').addEventListener('click',()=>{
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!SR){input.focus();$('summary').textContent='此瀏覽器不支援語音辨識，請使用文字輸入或手機鍵盤語音。';status('pending','待補充');return;}
    if(listening){stop();return;}
    recognition=new SR();recognition.lang='zh-TW';recognition.continuous=false;recognition.interimResults=false;
    recognition.onresult=e=>{const said=e.results?.[0]?.[0]?.transcript||'';input.value=said;search(said);};
    recognition.onerror=()=>{$('summary').textContent='語音未能辨識；已保留目前的文字內容，請再試或直接輸入。';status('pending','待補充');stop();};
    recognition.onend=()=>stop();
    const capture=()=>{if(!listening)return;$('voice').textContent='🎙️ 收音中…';$('summary').textContent='請說出地址、地名或三碼郵遞區號。';status('pending','待補充');recognition.start();};
    listening=true;$('voice').setAttribute('aria-pressed','true');$('voice').textContent='🔊 播報提問…';
    if(speechOn&&'speechSynthesis'in window){const prompt=new SpeechSynthesisUtterance('請說出地址、地名或三碼郵遞區號');prompt.lang='zh-TW';prompt.onend=capture;window.speechSynthesis.cancel();window.speechSynthesis.speak(prompt);}else capture();
  });
  fetch('data/parsed/search-index.json').then(r=>{if(!r.ok)throw Error('索引尚未建立');return r.json();}).then(d=>{db=d;$('offline').textContent='離線資料已載入';const box=$('official-links');box.replaceChildren();for(const s of d.officialExpressSources||[]){const a=document.createElement('a');a.href=s.url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=s.city;box.append(a);} }).catch(()=>{$('offline').textContent='資料待建立';$('summary').textContent='尚未產生搜尋索引。請先依 README 執行資料更新腳本。';});
  window.addEventListener('online',()=>{$('offline').textContent='已連線';});window.addEventListener('offline',()=>{$('offline').textContent='離線可用';});
  if('serviceWorker'in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}));
})();
