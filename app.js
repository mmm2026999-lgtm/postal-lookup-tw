(() => {
  const $ = (id) => document.getElementById(id);
  const form = $('search-form'), input = $('query'), list = $('results');
  let db = null, recognition = null, listening = false, speechOn = true, contextCounty = '', lastSearchQuery = '', lastSearchContextCounty = '';
  let voiceTextParts = [], finalizeVoice = false, lastVoiceResultCount = 0, stopRequested = false, recognitionStarted = false;
  const normal = (s) => String(s || '').normalize('NFKC').replace(/[臺台]/g, '台').replace(/[\s　,，.。/、\-]/g, '').toLowerCase();
  function nearNameInText(text, name) {
    if (text.includes(name)) return true;
    if (text.length === 1) return name.includes(text);
    if (name.length < 2) return false;
    for (let size = Math.max(2, name.length - 1); size <= name.length + 1; size++) {
      for (let start = 0; start + size <= text.length; start++) {
        const part = text.slice(start, start + size);
        if (Math.abs(part.length - name.length) > 1) continue;
        let i = 0, j = 0, edits = 0;
        while (i < part.length && j < name.length) {
          if (part[i] === name[j]) { i++; j++; continue; }
          if (++edits > 1) break;
          if (part.length > name.length) i++;
          else if (part.length < name.length) j++;
          else { i++; j++; }
        }
        edits += (part.length - i) + (name.length - j);
        if (edits <= 1) return true;
      }
    }
    return false;
  }
  const announce = (postalCode) => { if (!speechOn || !/^\d{3}$/.test(String(postalCode || '')) || !('speechSynthesis' in window)) return; window.speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance([...postalCode].join('、')); u.lang = 'zh-TW'; window.speechSynthesis.speak(u); };
  function status(kind, text) {
    const card = $('result'), partial = kind === 'fast' && String(text).includes('部分開辦');
    card.className = `result-card state-${kind}${partial ? ' state-partial' : ''}`;
    $('state').textContent = text;
    const nextStep=$('address-next-step');if(nextStep)nextStep.hidden=!partial;
  }
  function appendMatchedRoads(parent, entries) {
    if(!entries?.length)return;
    const section=document.createElement('span');section.className='matched-roads';
    const heading=document.createElement('span');heading.className='matched-roads-heading';heading.textContent=`匹配道路（${entries.length} 條）`;
    section.append(heading);
    for(const entry of entries){const row=document.createElement('span');row.className='matched-road-entry';row.textContent=`・${entry}`;section.append(row);}
    parent.append(section);
  }
  function splitRuleClauses(text) {
    const parts=[];let start=0,depth=0;
    for(let i=0;i<text.length;i++){
      const ch=text[i];
      if('（('.includes(ch))depth++;
      else if('）)'.includes(ch))depth=Math.max(0,depth-1);
      else if(!depth&&'、，,'.includes(ch)){const part=text.slice(start,i).trim();if(part)parts.push(part);start=i+1;}
    }
    const tail=text.slice(start).trim();if(tail)parts.push(tail);
    return parts;
  }
  function evaluateRuleSearch(query, matches, kind) {
    if(!matches.length)return {inference:kind==='exclude'?'快捷區':'非快捷區'};
    const qualified=matches.some(row=>row.dataset.ruleType==='qualified');
    const review=matches.some(row=>row.dataset.ruleType==='review');
    const term=kind==='exclude'?'非快捷區':'快捷區';
    const suffix=`』。${qualified?'命中項目附有門牌或巷弄條件時，須一併符合。':''}${review?'部分原文片段仍需人工核對。':''}`;
    return {before:`找到 ${matches.length} 個${kind==='exclude'?'包含關鍵字的':'相符'}項目。如完全命中為『`,term,after:suffix};
  }
  function renderStructuredRuleList(parent, text, kind) {
    const clauses=splitRuleClauses(String(text||'').trim().replace(/[。；;]+$/,''));
    const plain=[],qualified=[],review=[];
    let active=null;
    let activeLocalityBase='';
    const continuation=/^(?:[一二三四五六七八九十]+(?:路|街|段|巷|弄)|[1-9](?:路|街|段|巷|弄))$/;
    const conditionStart=(value)=>{
      const patterns=[/(?:單|雙)\s*(?:全|\d+(?:[-~～至]\d+)?\s*(?:號)?\s*(?:以上|以下)?)/, /\d+\s*[-~～至]\s*\d+\s*(?:號|巷|弄)\s*(?:全)?/];
      const positions=patterns.map(re=>{const m=re.exec(value);return m?{index:m.index,text:m[0]}:null;}).filter(Boolean).sort((a,b)=>a.index-b.index);
      return positions[0]||null;
    };
    for(const clause of clauses){
      const piece=clause.trim();
      if(continuation.test(piece)&&active?.kind==='plain'){active.item.name+=`、${piece}`;continue;}
      if(/^(?:單|雙)\s*(?:全|\d)/.test(piece)&&active?.kind==='qualified'){active.item.condition+=`、${piece}`;continue;}
      if(/^\d+巷(?:\d+弄)?(?:全)?$/.test(piece)){
        if(active?.kind==='qualified'&&/巷/.test(active.item.condition)){
          active.item.condition+=`、${piece}`;continue;
        }
        if(active?.kind==='qualified'){
          const base=active.item.name.replace(/\d+巷.*$/,'');
          if(base!==active.item.name&&/(?:路|街|道)$/.test(base)){
            const suffix=piece.match(/^(\d+巷(?:\d+弄)?)(全)?$/);
            const item={name:`${base}${suffix[1]}`,condition:suffix[2]||'全'};qualified.push(item);active={kind:'qualified',item};continue;
          }
        }
        if(active?.kind==='plain'&&/\d+巷$/.test(active.item.name)){
          active.item.name+=`、${piece}`;continue;
        }
      }
      if(/^\d+號(?:及|、|,|，).+/.test(piece)&&active?.kind==='qualified'){
        active.item.condition+=`、${piece}`;continue;
      }
      if(/^\d+(?:巷|號|弄|段)/.test(piece)&&active?.kind==='qualified'){
        active.item.condition+=`、${piece}`;continue;
      }
      const locality=piece.match(/^(.*?)\s*[（(](\d+鄰)/);
      if(locality&&(locality[1].trim()||activeLocalityBase)){
        const base=locality[1].trim()||activeLocalityBase;
        const splitAt=conditionStart(piece);
        let condition=splitAt?piece.slice(splitAt.index):piece.slice(locality[0].length);
        condition=condition.replace(/^[（(]/,'').replace(/[）)]$/,'').trim();
        const item={name:`${base}（${locality[2]}）`,condition};qualified.push(item);active={kind:'qualified',item};activeLocalityBase=base;continue;
      }
      const split=conditionStart(piece);
      if(split&&split.index>0){
        const rawName=piece.slice(0,split.index);
        const wrapped= /[（(]\s*$/.test(rawName);
        const name=rawName.replace(/[（(]\s*$/,'').trim();
        let condition=piece.slice(split.index).replace(/^[（(]/,'').trim();
        if(wrapped)condition=condition.replace(/[）)]$/,'');
        if(name){const item={name,condition};qualified.push(item);active={kind:'qualified',item};activeLocalityBase='';continue;}
      }
      if(split&&split.index===0&&active?.kind==='qualified'){active.item.condition+=`、${piece}`;activeLocalityBase='';continue;}
      if(/^(?:\d+|[一二三四五六七八九十]+)(?:段|巷|弄)|^(?:單|雙)\s*(?:全|\d)|^全(?:號|巷|弄|段|\s|\d)/.test(piece)){review.push(piece);active=null;}
      else {const item={name:piece};plain.push(item);active={kind:'plain',item};activeLocalityBase='';}
    }
    const search=document.createElement('div');search.className='rule-keyword-search';
    const label=document.createElement('label');label.textContent='在本筆規則中找關鍵字';
    const field=document.createElement('input');field.type='search';field.placeholder='輸入路名、巷弄或門牌';field.setAttribute('aria-label','在本筆快捷規則中搜尋關鍵字');
    const feedback=document.createElement('p');feedback.className='rule-keyword-feedback';feedback.setAttribute('aria-live','polite');feedback.textContent='輸入關鍵字即可篩選下方規則。';
    search.append(label,field,feedback);parent.append(search);
    const rows=[];
    const section=(title,className)=>{const el=document.createElement('section');el.className=`rule-list-section ${className}`;const h=document.createElement('h3');h.textContent=title;el.append(h);parent.append(el);return el;};
    const setMeta=(row,type,name,condition='')=>{row.dataset=row.dataset||{};row.dataset.ruleType=type;row.dataset.ruleName=name;row.dataset.ruleCondition=condition;rows.push(row);};
    if(plain.length){const list=section(kind==='exclude'?'未附門牌條件的除外項目':'未附門牌條件的開辦項目','rule-list-plain');const grid=document.createElement('div');grid.className='rule-plain-grid';for(const item of plain){const row=document.createElement('div');row.className='rule-plain-item';row.textContent=item.name;setMeta(row,'plain',item.name);grid.append(row);}list.append(grid);}
    if(qualified.length){const list=section(kind==='exclude'?'附門牌條件的除外項目':'附門牌條件的開辦項目','rule-list-qualified');for(const item of qualified){const row=document.createElement('div');row.className='rule-qualified-item';const name=document.createElement('span');name.className='rule-qualified-name';name.textContent=item.name;const condition=document.createElement('span');condition.className='rule-qualified-condition';condition.textContent=item.condition.replace(/((?:單|雙)\s*\d+\s*號)上(?=$|[、，,])/g,'$1以上');row.append(name,condition);setMeta(row,'qualified',item.name,item.condition);list.append(row);}}
    if(review.length){const list=section('需人工核對的原文片段','rule-list-review');for(const item of review){const row=document.createElement('div');row.className='rule-review-item';row.textContent=item;setMeta(row,'review',item);list.append(row);}}
    field.addEventListener('input',()=>{
      const q=normal(field.value);
      const matched=[];
      for(const row of rows){const haystack=normal(`${row.dataset.ruleName||''}${row.dataset.ruleCondition||''}`);const hit=!q||haystack.includes(q)||q.includes(normal(row.dataset.ruleName||''));row.hidden=!hit;if(hit&&q)matched.push(row);}
      for(const group of parent.querySelectorAll('.rule-list-section'))group.hidden=q&&!group.querySelector('[data-rule-type]:not([hidden])');
      if(!q){feedback.textContent='輸入關鍵字即可篩選下方規則。';return;}
      const count=matched.length;
      const result=evaluateRuleSearch(field.value,matched,kind);
      if(result&&typeof result==='object'){
        const emphasized=document.createElement('strong');emphasized.textContent=result.inference||result.term;
        const before=result.inference?'清單中沒有找到這個關鍵字；推定為『':result.before;
        const after=result.inference?'』。(僅供參考)':result.after;
        feedback.replaceChildren(document.createTextNode(before),emphasized,document.createTextNode(after));
      }else feedback.textContent=result;
    });
    const original=document.createElement('details');original.className='rule-original';const summary=document.createElement('summary');summary.textContent='查看原始文字';const raw=document.createElement('div');raw.className='rule-original-text';raw.textContent=text;original.append(summary,raw);parent.append(original);
  }
  function appendRuleSource(parent, text, categoryOverride = '') {
    if(/^全區開辦[。]?$/.test(String(text||'').trim()))return;
    const source=document.createElement('details');source.className='rule-source';
    const original=String(text||'').trim();
    const heading=document.createElement('summary');
    const category=original.match(/^((?:部分未開辦（除外地區）|主要開辦區域|開辦地區)\s*[:：])/);
    const lienchiangFullOpen=categoryOverride==='全區開辦'&&original.startsWith('全區開辦');
    const categoryText=category?category[0].trim():lienchiangFullOpen?'全區開辦':'';
    const bodyText=category?original.slice(category[0].length).trim():lienchiangFullOpen?original.slice('全區開辦'.length).trim():original;
    heading.textContent=categoryText||'快捷區說明';
    const body=document.createElement('div');body.className='rule-source-text';
    if(category){const kind=category[0].startsWith('部分未開辦')?'exclude':'open';renderStructuredRuleList(body,bodyText,kind);}
    else body.textContent=bodyText;
    source.append(heading,body);parent.append(source);
  }
  function tidyZip(q) {
    const map = {'零':'0','〇':'0','洞':'0','一':'1','壹':'1','二':'2','兩':'2','兩':'2','三':'3','四':'4','五':'5','六':'6','七':'7','八':'8','九':'9'};
    let source = String(q || '').trim().replace(/^(?:中華郵政)?(?:三碼)?郵遞區號[：:]?/,'').replace(/\s/g,'');
    if (!/^[0-9零〇洞一二兩三四五六七八九壹貳參肆伍陸柒捌玖]{3}$/.test(source)) return null;
    source = [...source].map(c => map[c] ?? ({'壹':'1','貳':'2','參':'3','肆':'4','伍':'5','陸':'6','柒':'7','捌':'8','玖':'9'}[c] ?? c)).join('');
    return /^\d{3}$/.test(source) ? source : null;
  }
  function getCandidates(q) {
    if (!db || !q) return [];
    const n = normal(q), counties = db.counties || [];
    const fullCounty = counties.find(c => n.includes(normal(c)));
    const shortCounty = !fullCounty && counties.find(c => {
      const short = normal(c).replace(/[縣市]$/, '');
      return short.length >= 2 && n.startsWith(short) && n.length >= short.length;
    });
    const explicitCounty = fullCounty || shortCounty;
    const countyHint = fullCounty || shortCounty || contextCounty;
    let term = fullCounty ? n.replace(normal(fullCounty), '')
      : shortCounty ? n.slice(normal(shortCounty).replace(/[縣市]$/, '').length) : n;
    term = term.replace(/^台灣省/, '');
    // In the three-digit source table, several county seats are listed under
    // the county name itself (e.g. 彰化縣 / 彰化). A spoken query such as
    // 「彰化市」 is mistaken for a county prefix, leaving only 「市」. Restore
    // the matching county-seat area when that exact row exists in the source.
    if (shortCounty && term === normal('市')) {
      const countySeat = normal(shortCounty).replace(/[縣市]$/, '');
      if ((db.postalCodes || []).some(([, county, area]) => county === shortCounty && normal(area).replace(/(市|區|鎮|鄉)$/, '') === countySeat)) {
        term = countySeat;
      }
    }
    const out = new Map();
    const addPostalCode = (postalCode, ignorePriorCounty = false, matchLabel = '郵遞區號表候選') => {
      for (const [code,county,areaName] of db.postalCodes) {
        if (code !== postalCode || (countyHint && !ignorePriorCounty && county !== countyHint)) continue;
        const item={title:`${county}${areaName}`,county,postalCode:code,matchLabel,isAreaMatch:['地名相符','行政區尾字已正規化','地址含地名','村里名稱對照','行政區名稱對照'].includes(matchLabel),key:`p:${county}:${areaName}`};
        const existing=out.get(item.key);
        if(existing?.matchedRoadEntries)item.matchedRoadEntries=existing.matchedRoadEntries;
        if(existing?.isAreaMatch)item.isAreaMatch=true;
        out.set(item.key,item);
      }
    };
    const countyOnlyNames=fullCounty&&n===normal(fullCounty)?[fullCounty]:!fullCounty?counties.filter(c=>normal(c).replace(/[縣市]$/,'')===n):[];
    if(countyOnlyNames.length){
      for(const [code,county] of db.postalCodes)if(countyOnlyNames.includes(county))addPostalCode(code,true,'縣市地區清單');
      return [...out.values()].sort((a,b)=>a.county.localeCompare(b.county,'zh-Hant')||a.title.localeCompare(b.title,'zh-Hant'));
    }
    const localAreaKey = value => normal(value).replace(/(市|區|鎮|鄉)$/, '');
    const areaMatches = (db.postalCodes || []).filter(([, county, areaName]) => {
      if (explicitCounty && county !== explicitCounty) return false;
      const area = normal(areaName);
      return term.includes(area) || localAreaKey(term) === localAreaKey(area);
    });
    for (const [code, , areaName] of areaMatches) {
      const area=normal(areaName);
      const label=term===area?'地名相符':localAreaKey(term)===localAreaKey(area)?'行政區尾字已正規化':'地址含地名';
      addPostalCode(code, !explicitCounty, label);
    }
    const matchedVillages = (areaMatches.length ? [] : (db.villages || [])).filter(([name]) => {
      const alias=normal(name);
      return alias.length >= 2 && (term.includes(alias) || alias.includes(term));
    });
    const exactRoads = (db.roadDirectory || []).filter(([name, county]) => {
      const road = normal(name);
      // Only a county written in this query narrows same-name roads. A county
      // selected for a previous result must not hide other road candidates.
      return road.length >= 2 && (!explicitCounty || county === explicitCounty) && term.includes(road);
    });
    const exactRoadKeys=new Set(exactRoads.map(([name,county,district])=>`${normal(name)}|${county}|${district}`));
    const partialRoads = term.length >= 2 ? (db.roadDirectory || []).filter(([name, county,district]) => {
        const road=normal(name);
        return road.length > term.length && (!explicitCounty || county === explicitCounty) && road.includes(term) && !exactRoadKeys.has(`${road}|${county}|${district}`);
      }) : [];
    let matchedRoads=[...exactRoads.map(row=>[...row,'exact']),...partialRoads.map(row=>[...row,'partial'])];
    if (!matchedRoads.length && term.length >= 3) {
      matchedRoads = (db.roadDirectory || []).filter(([name, county]) => {
        const road = normal(name);
        return road.length >= 3 && (!explicitCounty || county === explicitCounty) && nearNameInText(term, road);
      }).map(row=>[...row,'approximate']);
    }
    const longestRoad = Math.max(0, ...matchedRoads.map(([name]) => normal(name).length));
    const useRoadMatch = matchedRoads.length > 0;
    if (matchedVillages.length) {
      for (const [,districtCode] of matchedVillages) addPostalCode(db.villagePostalCodes?.[districtCode], !explicitCounty, '村里名稱對照');
    }
    if (useRoadMatch) {
        const bestRoads = matchedRoads.filter(row=>row[3]!=='approximate'||normal(row[0]).length===longestRoad);
        const areaKey = value => normal(value).replace(/(市|區|鎮|鄉)$/, '');
        for (const [roadName, county, district, matchMode] of bestRoads) {
          const localDistrict = district.startsWith(county) ? district.slice(county.length) : district;
          let areaRows = (db.postalCodes || []).filter(([, c, area]) => c === county && areaKey(area) === areaKey(localDistrict));
          // 嘉義市與新竹市部分行政區在指定的三碼來源表中只有市級代碼；
          // 僅在該縣市表內恰有一筆同名市級列時沿用該列，不拆分或推算。
          if (!areaRows.length) {
            const cityRows = (db.postalCodes || []).filter(([, c, area]) => c === county && normal(area) === normal(county));
            if (cityRows.length === 1) areaRows = cityRows;
          }
          for (const [code, c, areaName] of areaRows) {
            const countyLevelFallback = !areaRows.some(([, candidateCounty, candidateArea]) => candidateCounty === county && areaKey(candidateArea) === areaKey(localDistrict));
            const key=`p:${c}:${areaName}`,existing=out.get(key);
            const matchedRoadEntries=existing?.matchedRoadEntries||[];
            const roadEntry=`${roadName}（${district}）`;
            if(!matchedRoadEntries.includes(roadEntry))matchedRoadEntries.push(roadEntry);
            const item={title:`${c}${areaName}`,county:c,postalCode:code,matchedRoadEntries,isAreaMatch:existing?.isAreaMatch||false,matchLabel:countyLevelFallback?'縣市級代碼候選，請確認':matchMode==='approximate'?'近似路名':matchMode==='partial'?'路名片段相符':'路名相符',
              key};
            out.set(key,item);
          }
        }
    }
    // A township/area name is a useful query by itself. Do not let a county
    // selected for a previous address hide a new standalone region search.
    {
      const legacyCounties=['臺北縣','桃園縣','新竹縣','臺中縣','臺南縣','高雄縣'];
      for (const [name,code] of db.regions || []) {
        let alias=normal(name).replace(/^台灣省/, '');
        for (const county of [...counties,...legacyCounties]) alias=alias.replace(normal(county), '');
        if (alias.length < 2 || !term.includes(alias)) continue;
        addPostalCode(db.villagePostalCodes?.[code], !explicitCounty, '行政區名稱對照');
      }
    }
    if (!areaMatches.length && !matchedVillages.length && (term.length >= 2 || (term.length === 1 && countyHint))) {
      for (const [code, county, areaName] of db.postalCodes) {
        const name = normal(areaName);
        if ((!explicitCounty || county === explicitCounty) && nearNameInText(term, name)) addPostalCode(code, !explicitCounty, '近似地名');
      }
    }
    return [...out.values()].sort((a,b)=>a.county.localeCompare(b.county,'zh-Hant')||a.title.localeCompare(b.title,'zh-Hant'));
  }
  function pick(item, speak=true) {
    input.value = item.title;
    if (item.county) contextCounty = item.county;
    $('zip').textContent = item.postalCode || '— — —'; list.replaceChildren();
    showExpressRule(item.postalCode, item.county);
    appendMatchedRoads($('details'),item.matchedRoadEntries);
    $('save-current').hidden=false;
    const back=document.createElement('button');back.type='button';back.className='secondary return-results';back.textContent='返回搜尋結果';
    back.addEventListener('click',()=>{contextCounty=lastSearchContextCounty;input.value=lastSearchQuery;search(lastSearchQuery);});
    $('details').prepend(back);
    if(speak)announce(item.postalCode);
  }
  function saveCandidate(item){const query=lastSearchQuery,county=contextCounty;pick(item,false);saveCurrentResult();contextCounty=county;input.value=query;search(query);contextCounty=county;}
  const SAVED_KEY='postal-lookup-saved-results-v1';
  let savedItems=[];
  function readSaved(){try{const value=JSON.parse(sessionStorage.getItem(SAVED_KEY)||'[]');return Array.isArray(value)?value.filter(x=>x&&/^\d{3}$/.test(x.postalCode)&&typeof x.title==='string'&&typeof x.detailHtml==='string'):[];}catch{return[];}}
  function persistSaved(){try{sessionStorage.setItem(SAVED_KEY,JSON.stringify(savedItems));}catch{$('saved-feedback').textContent='暫存空間不足，請刪除部分項目。';}}
  function renderSaved(){
    const section=$('saved-results'),container=$('saved-list');container.replaceChildren();
    $('saved-trigger').hidden=!savedItems.length;$('saved-count').textContent=String(savedItems.length);$('saved-trigger-count').textContent=String(savedItems.length);
    section.hidden=!savedItems.length||!section.classList.contains('is-open');$('saved-backdrop').hidden=section.hidden;
    savedItems.forEach((item,index)=>{
      const article=document.createElement('article');article.className='saved-item';
      const toggle=document.createElement('button');toggle.type='button';toggle.className='saved-item-toggle';toggle.setAttribute('aria-expanded',String(item.expanded));
      const title=document.createElement('span');title.className='saved-item-title';title.textContent=`${item.postalCode} ${item.title}`;
      const badge=document.createElement('span');badge.className=`saved-state ${item.stateClass||'state-review'}`;badge.textContent=item.state;
      toggle.append(title,badge);const remove=document.createElement('button');remove.type='button';remove.className='saved-remove';remove.setAttribute('aria-label',`移除 ${item.postalCode} ${item.title}`);remove.textContent='移除';
      const handle=document.createElement('button');handle.type='button';handle.className='saved-drag';handle.setAttribute('aria-label',`拖曳排序 ${item.postalCode} ${item.title}`);handle.title='拖曳排序';handle.innerHTML='<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="8" cy="5" r="1.5"/><circle cx="16" cy="5" r="1.5"/><circle cx="8" cy="12" r="1.5"/><circle cx="16" cy="12" r="1.5"/><circle cx="8" cy="19" r="1.5"/><circle cx="16" cy="19" r="1.5"/></svg>';
      article.addEventListener('pointerdown',event=>beginSavedDrag(event,article,index));
      const row=document.createElement('div');row.className='saved-item-row';row.append(handle,toggle,remove);
      const detail=document.createElement('div');detail.className='saved-detail';detail.hidden=!item.expanded;detail.innerHTML=item.detailHtml;
      detail.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
      attachSavedKeywordSearch(detail);
      toggle.addEventListener('click',()=>{item.expanded=!item.expanded;persistSaved();renderSaved();});
      remove.addEventListener('click',()=>{savedItems.splice(index,1);persistSaved();renderSaved();});
      article.append(row,detail);container.append(article);
    });
  }
  function attachSavedKeywordSearch(root){for(const search of root.querySelectorAll('.rule-keyword-search')){const field=search.querySelector('input'),feedback=search.querySelector('.rule-keyword-feedback'),parent=search.parentElement;if(!field||!feedback)continue;const rows=[...parent.querySelectorAll('[data-rule-type]')];field.addEventListener('input',()=>{const q=normal(field.value),matched=[];for(const row of rows){const name=row.getAttribute('data-rule-name')||'',condition=row.getAttribute('data-rule-condition')||'',haystack=normal(name+condition),hit=!q||haystack.includes(q)||q.includes(normal(name));row.hidden=!hit;if(hit&&q)matched.push(row);}for(const group of parent.querySelectorAll('.rule-list-section'))group.hidden=!!q&&!group.querySelector('[data-rule-type]:not([hidden])');if(!q){feedback.textContent='輸入關鍵字即可篩選下方規則。';return;}const summary=search.closest('.rule-source')?.querySelector(':scope > summary')?.textContent||'';const kind=summary.startsWith('部分未開辦')?'exclude':'open';const result=evaluateRuleSearch(field.value,matched,kind);if(result&&typeof result==='object'){if(result.inference){const strong=document.createElement('strong');strong.textContent=result.inference;feedback.replaceChildren(document.createTextNode('清單中沒有找到這個關鍵字；推定為『'),strong,document.createTextNode('』。(僅供參考)'));}else{const strong=document.createElement('strong');strong.textContent=result.term;feedback.replaceChildren(document.createTextNode(result.before),strong,document.createTextNode(result.after));}}else feedback.textContent=result;});}}
  function saveCurrentResult(){
    const postalCode=$('zip').textContent.trim();if(!/^\d{3}$/.test(postalCode))return;
    const title=$('area-title').textContent.trim().replaceAll(postalCode,'').replace(/\s+/g,' ').trim();if(!title)return;
    const duplicate=savedItems.some(item=>item.postalCode===postalCode&&item.title===title);
    if(duplicate){$('saved-feedback').textContent='這筆結果已在暫存清單中。';return;}
    const state=$('state').textContent.trim();const detail=$('result').cloneNode(true);detail.querySelector('.return-results')?.remove();detail.querySelector('.save-current-control')?.remove();detail.querySelectorAll('[id]').forEach(el=>el.removeAttribute('id'));
    savedItems.push({postalCode,title,state,stateClass:[...$('result').classList].filter(name=>name.startsWith('state-')).join(' '),detailHtml:detail.innerHTML,expanded:false});persistSaved();renderSaved();$('saved-feedback').textContent='已加入暫存結果。';
  }
  $('save-current').addEventListener('click',saveCurrentResult);
  $('clear-saved').addEventListener('click',()=>{closeSaved(false);savedItems=[];persistSaved();renderSaved();input.focus();});
  $('copy-saved').addEventListener('click',async()=>{if(!savedItems.length)return;const text=savedItems.map(x=>`${x.postalCode} ${x.title}｜${x.state}`).join('\n');try{await navigator.clipboard.writeText(text);$('saved-feedback').textContent='已複製全部暫存結果。';}catch{$('saved-feedback').textContent='無法存取剪貼簿，請確認瀏覽器權限。';}});
  savedItems=readSaved();renderSaved();
  let savedDrag=null;
  function beginSavedDrag(event,article,index){if(event.button!==undefined&&event.button!==0||event.target.closest('.saved-remove'))return;savedDrag={article,index,item:savedItems[index],startX:event.clientX,startY:event.clientY,dragging:false};window.addEventListener('pointermove',moveSavedDrag);window.addEventListener('pointerup',endSavedDrag,{once:true});window.addEventListener('pointercancel',endSavedDrag,{once:true});}
  function moveSavedDrag(event){if(!savedDrag)return;if(!savedDrag.dragging){if(Math.hypot(event.clientX-savedDrag.startX,event.clientY-savedDrag.startY)<5)return;savedDrag.dragging=true;savedDrag.article.classList.add('is-dragging');}event.preventDefault();const target=document.elementFromPoint(event.clientX,event.clientY)?.closest('.saved-item');if(!target||target===savedDrag.article)return;const listEl=$('saved-list'),from=savedItems.indexOf(savedDrag.item),to=[...listEl.children].indexOf(target);if(from<0||to<0)return;const box=target.getBoundingClientRect(),insertAfter=event.clientY>box.top+box.height/2;const next=to+(insertAfter?1:0)-(from<to?1:0);if(next===from)return;const before=new Map([...listEl.children].map(el=>[el,el.getBoundingClientRect().top]));const moved=savedItems.splice(from,1)[0];savedItems.splice(Math.max(0,Math.min(savedItems.length,next)),0,moved);listEl.insertBefore(savedDrag.article,insertAfter?target.nextSibling:target);for(const el of listEl.children){if(el===savedDrag.article)continue;const delta=before.get(el)-el.getBoundingClientRect().top;if(!delta)continue;el.style.transition='none';el.style.transform=`translateY(${delta}px)`;requestAnimationFrame(()=>{el.style.transition='transform 220ms cubic-bezier(.2,.8,.2,1)';el.style.transform='';});}}
  function endSavedDrag(){if(!savedDrag)return;const dragged=savedDrag.dragging;savedDrag.article.classList.remove('is-dragging');savedDrag=null;window.removeEventListener('pointermove',moveSavedDrag);if(dragged){persistSaved();renderSaved();}}
  function openSaved(){const panel=$('saved-results');panel.classList.add('is-open');panel.hidden=false;$('saved-backdrop').hidden=false;document.body.classList.add('saved-open');$('close-saved').focus();}
  function closeSaved(restoreFocus=true){const panel=$('saved-results');panel.classList.remove('is-open');panel.hidden=true;$('saved-backdrop').hidden=true;document.body.classList.remove('saved-open');if(restoreFocus&&!$('saved-trigger').hidden)$('saved-trigger').focus();else if(restoreFocus)input.focus();}
  $('saved-trigger').addEventListener('click',openSaved);$('close-saved').addEventListener('click',closeSaved);$('saved-backdrop').addEventListener('click',closeSaved);
  document.addEventListener?.('keydown',e=>{if(e.key==='Escape'&&$('saved-results').classList.contains('is-open'))closeSaved();});
  function showExpressRule(postalCode, county = '') {
    const records=(db?.expressRules||[]).filter(r=>r.postalCode===postalCode&&(!county||r.county===county||(county==='連江縣'&&r.county==='連江縣馬祖'&&['209','210','211'].includes(postalCode))));
    $('details').replaceChildren();
    $('rule-info').replaceChildren();
    $('source-count').textContent='';
    $('summary').hidden=false;
    const postalRows=(db?.postalCodes||[]).filter(row=>row[0]===postalCode&&(!county||row[1]===county));
    const areaTitle=$('area-title');
    const lienchiangLabels=records.filter(r=>r.county==='連江縣馬祖').map(r=>`${postalCode} ${r.areaLabel}`);
    areaTitle.textContent=(lienchiangLabels.length?lienchiangLabels:postalRows.map(row=>`${postalCode} ${row[1]}${row[2]}`)).join('、');
    areaTitle.hidden=!postalRows.length;
    if(!records.length){
      if(postalRows.length){
        status('no-fast','非快捷區');
        $('source-count').textContent='快捷表未列';
        $('summary').textContent='快捷區資料表內無此區資料。';
      } else {
        status('pending','待補充');
        $('summary').textContent='查無資料';
      }
      return;
    }
    if(records.length>1){
      status('review','人工確認');
      $('summary').textContent=`郵遞區號 ${postalCode} 對應多筆快捷區資料列，請逐項確認。`;
    } else {
      const rule=records[0];
      const officialText=String(rule.officialRuleText||'').trim();
      const lienchiangFullOpen=rule.county==='連江縣馬祖'&&['209','210','211'].includes(rule.postalCode)&&officialText.startsWith('全區開辦');
      const fullOpen=((officialText==='全區開辦'||officialText==='全區開辦。')&&rule.status==='fast')||lienchiangFullOpen;
      const hasExceptions=/除外|主要開辦區域|部分未開辦|開辦地區/.test(officialText);
      if(rule.status==='no_fast'){
        status('no-fast','非快捷區');
        $('summary').textContent='此郵遞區號在快捷資料中標示為未開辦。';
      } else if(fullOpen){
        status('fast','全區開辦快捷');
        $('summary').hidden=lienchiangFullOpen;
        $('summary').textContent=lienchiangFullOpen?'':'此地區為全區開辦。';
      } else if(hasExceptions||rule.status==='fast'){
        status('fast','部分開辦快捷');
        $('summary').hidden=true;$('summary').textContent='';
      } else {
        status('pending','待補充');
        $('summary').textContent='請查看下方提供的快捷區資料原文。';
      }
    }
    if(records.length>1)for(const rule of records){
      const block=document.createElement('section');block.className='rule-record';
      const heading=document.createElement('div');heading.className='rule-area';heading.textContent=`${rule.postalCode} ${rule.areaLabel}`;
      const specialLienchiang=['209','210','211'].includes(rule.postalCode)&&rule.county==='連江縣馬祖';
      block.append(heading);appendRuleSource(block,rule.officialRuleText,specialLienchiang?'全區開辦':'');$('rule-info').append(block);
    } else {
      const rule=records[0];
      const specialLienchiang=['209','210','211'].includes(rule.postalCode)&&rule.county==='連江縣馬祖';
      if(specialLienchiang){
        const note=String(rule.officialRuleText||'').trim().replace(/^全區開辦\s*/, '');
        const line=document.createElement('p');line.className='lienchiang-note';line.textContent=note;$('rule-info').append(line);
      } else {
        appendRuleSource($('rule-info'),rule.officialRuleText);
      }
    }
  }
  function search(q = input.value.trim()) {
    $('save-current').hidden=true;
    input.value = q;
    $('source-count').textContent='';
    $('summary').hidden=false;
    $('area-title').hidden=true;$('area-title').textContent='';
    $('rule-info').replaceChildren();
    if(q){lastSearchQuery=q;lastSearchContextCounty=contextCounty;}
    $('details').textContent = '';
    if (!q) { status('pending','待補充'); $('zip').textContent='— — —'; $('summary').textContent='輸入地名搜尋郵遞區號表中的地區；道路、村里與行政區資料僅供辨識比對。'; list.replaceChildren(); return; }
    const mode=$('search-mode').value;
    const zip = tidyZip(q);
    if(zip&&mode!=='all'&&mode!=='zip'){$('zip').textContent='— — —';list.replaceChildren();status('pending','待補充');$('summary').textContent=`目前選擇「${mode==='road'?'路名':'地區鄉鎮'}」，請輸入文字；查三碼請切換成「郵遞區號」或「全部」。`;return;}
    if (zip) {
      const matches=db?.postalCodes.filter(x=>x[0]===zip)||[];
      $('zip').textContent=zip; status('review','人工確認'); list.replaceChildren();
      if(matches.length){$('summary').textContent=`${zip} 對應來源表中的 ${matches.length} 筆地區。表格版本為 103.12.25。`;for(const [postalCode,county,areaName] of matches){const item={title:`${county}${areaName}`,county,postalCode,key:`p:${county}:${areaName}`};const b=document.createElement('button');b.className='candidate';b.type='button';const title=document.createElement('span');title.className='candidate-title';const code=document.createElement('span');code.className='zip-prefix';code.textContent=postalCode;const name=document.createElement('span');name.textContent=item.title;title.append(code,name);b.append(title);b.addEventListener('click',()=>pick(item));const row=document.createElement('div');row.className='candidate-row';const save=document.createElement('button');save.type='button';save.className='candidate-save';save.setAttribute('aria-label',`加入暫存：${postalCode} ${item.title}`);save.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';save.addEventListener('click',()=>saveCandidate(item));row.append(b,save);list.append(row);}showExpressRule(zip, matches.length===1?matches[0][1]:'');announce(zip);}
      else{$('summary').textContent='查無資料'; $('details').replaceChildren();}return;
    }
    $('zip').textContent='— — —';
    let matches = getCandidates(q); list.replaceChildren();
    if(mode==='road')matches=matches.filter(item=>item.matchedRoadEntries?.length);
    if(mode==='area')matches=matches.filter(item=>item.isAreaMatch||!item.matchedRoadEntries?.length);
    if(mode==='zip'){ $('summary').textContent='請輸入三碼郵遞區號查詢。'; status('pending','待補充'); return; }
    if (matches.length) {
      const countyGroups=new Map();
      for(const item of matches){if(!countyGroups.has(item.county))countyGroups.set(item.county,[]);countyGroups.get(item.county).push(item);}
      const grouped=matches.length>12&&countyGroups.size>1;
      status('review','人工確認'); $('summary').textContent=grouped
        ? `找到 ${matches.length} 筆候選，分布於 ${countyGroups.size} 個縣市。展開縣市查看各區域與三碼。`
        : `找到 ${matches.length} 筆郵遞區號表地區。選取地區後會顯示三碼與快捷區資料。`;
      const appendCandidate=(parent,item)=>{const row=document.createElement('div');row.className='candidate-row';const b=document.createElement('button');b.className='candidate';b.type='button';const title=document.createElement('span');title.className='candidate-title';const code=document.createElement('span');code.className='zip-prefix';code.textContent=item.postalCode;const name=document.createElement('span');name.textContent=item.title;title.append(code,name);const badge=document.createElement('span');badge.className='match-badge';badge.textContent=item.matchLabel||'郵遞區號表候選';b.append(title,badge);appendMatchedRoads(b,item.matchedRoadEntries);b.addEventListener('click',()=>pick(item));const save=document.createElement('button');save.type='button';save.className='candidate-save';save.setAttribute('aria-label',`加入暫存：${item.postalCode} ${item.title}`);save.title='加入暫存';save.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';save.addEventListener('click',()=>saveCandidate(item));row.append(b,save);parent.append(row);};
      if(grouped){
        for(const [county,items] of countyGroups){const group=document.createElement('details');group.className='candidate-group';const heading=document.createElement('summary');heading.textContent=`${county}（${items.length} 筆）`;group.append(heading);for(const item of items)appendCandidate(group,item);list.append(group);}
      } else for (const item of matches) appendCandidate(list,item);
    } else { status('pending','待補充'); $('summary').textContent='沒有找到郵遞區號表中的相符地區。道路、村里與行政區名稱只作辨識比對，不列為候選；請補充表中的地區名稱或輸入三碼。'; }
  }
  form.addEventListener('submit',e=>{e.preventDefault();search();});
  $('search-mode').addEventListener('change',()=>{if(input.value.trim())search();});
  $('reset').addEventListener('click',()=>{stop(false);contextCounty='';input.value='';list.replaceChildren();$('details').textContent='';$('zip').textContent='— — —';$('summary').textContent='輸入地名搜尋郵遞區號表中的地區；道路、村里與行政區資料僅供辨識比對。';status('pending','待補充');$('save-current').hidden=true;input.focus();});
  const backTop=$('back-top');
  const updateBackTop=()=>{backTop.hidden=window.scrollY<240;};
  window.addEventListener('scroll',updateBackTop,{passive:true});updateBackTop();
  backTop.addEventListener('click',()=>window.scrollTo({top:0,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'}));
  $('speak-toggle').addEventListener('click',()=>{speechOn=!speechOn;const label=speechOn?'關閉播報':'開啟播報';$('speak-toggle').setAttribute('aria-label',label);$('speak-toggle').setAttribute('title',label);$('speak-label').textContent=label;$('speak-toggle').setAttribute('aria-pressed',String(speechOn));if(!speechOn&&'speechSynthesis'in window)window.speechSynthesis.cancel();});
  $('confirm-address').addEventListener('click',()=>{const source=$('rule-info').querySelector?.('.rule-source');if(source)source.open=true;const field=$('rule-info').querySelector?.('.rule-keyword-search input');if(source)source.scrollIntoView?.({behavior:'smooth',block:'start'});if(field)field.focus();});
  function updateVoiceButton(active){$('voice').setAttribute('aria-pressed',String(active));$('voice-label').textContent=active?'停止':'語音';$('voice').setAttribute('aria-label',active?'停止語音辨識':'開始語音辨識');}
  function finishVoice(){
    const said=voiceTextParts.join('').trim(), shouldSearch=finalizeVoice;
    voiceTextParts=[];lastVoiceResultCount=0;finalizeVoice=false;stopRequested=false;listening=false;recognitionStarted=false;recognition=null;updateVoiceButton(false);
    if(shouldSearch&&said){input.value=said;search(said);}
    else if(shouldSearch){$('summary').textContent='沒有辨識到語音內容，請再點開始語音，或使用鍵盤聽寫。';status('pending','待補充');}
  }
  function stop(finalize=true){
    if(!recognition||!listening){if(!listening)updateVoiceButton(false);return;}
    finalizeVoice=finalize;
    if(stopRequested)return;
    stopRequested=true;
    if(!recognitionStarted)return;
    try{recognition.stop();}catch{finishVoice();}
  }
  const voiceButton=$('voice');
  function startVoice(){
    if(listening)return;
    const iosChrome=/CriOS\//i.test(navigator.userAgent)&&/iPhone|iPad|iPod/i.test(navigator.userAgent);
    if(iosChrome){input.focus();$('summary').textContent='iPhone 版 Chrome 無法從此頁啟動語音收音。請用 iPhone 鍵盤上的聽寫麥克風輸入；或改用 Safari 並確認 Siri 已啟用。也可直接打字。';status('pending','待補充');return;}
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!SR){input.focus();$('summary').textContent='此瀏覽器不支援語音辨識，請使用文字輸入或手機鍵盤語音。';status('pending','待補充');return;}
    // On mobile Safari, a previous postal-code announcement can keep the audio
    // session busy and prevent the next recognition session from hearing input.
    if('speechSynthesis'in window)window.speechSynthesis.cancel();
    voiceTextParts=[];lastVoiceResultCount=0;finalizeVoice=true;stopRequested=false;recognitionStarted=false;listening=true;updateVoiceButton(true);
    recognition=new SR();recognition.lang='zh-TW';recognition.continuous=false;recognition.interimResults=false;
    recognition.onstart=()=>{recognitionStarted=true;$('summary').textContent='已開始收音，請說出地址、地名或三碼郵遞區號。';if(stopRequested){try{recognition.stop();}catch{finishVoice();}}};
    recognition.onresult=e=>{const start=Number.isInteger(e.resultIndex)?e.resultIndex:lastVoiceResultCount;for(let i=start;i<(e.results?.length||0);i++){const result=e.results[i];if(result?.isFinal){const part=(result[0]?.transcript||'').trim();if(part)voiceTextParts.push(part);}}lastVoiceResultCount=e.results?.length||lastVoiceResultCount;};
    recognition.onerror=e=>{const messages={'not-allowed':'麥克風或語音辨識權限未開啟。請檢查瀏覽器網站權限，或改用手機鍵盤聽寫。','service-not-allowed':'此瀏覽器或裝置未提供語音辨識服務。請改用 Safari（需啟用 Siri）、手機鍵盤聽寫或文字輸入。','audio-capture':'找不到可用的麥克風，請檢查裝置麥克風設定。','no-speech':'沒有收到語音，請確認麥克風未靜音後再試。','network':'語音辨識服務連線失敗；請檢查網路，或使用手機鍵盤聽寫。','language-not-supported':'語音服務不支援繁體中文辨識，請使用手機鍵盤聽寫。','language-unavailable':'此裝置目前無法使用繁體中文語音辨識，請使用手機鍵盤聽寫。'};$('summary').textContent=e.error==='aborted'?'語音辨識已停止。':(messages[e.error]||`語音辨識未能啟動（${e.error||'未知原因'}）。請使用手機鍵盤聽寫或直接輸入。`);status('pending','待補充');finalizeVoice=false;voiceTextParts=[];};
    recognition.onend=finishVoice;
    try{recognition.start();$('summary').textContent='正在啟動語音收音…';status('pending','待補充');}
    catch(e){const message=e?.name==='NotAllowedError'?'麥克風權限未開啟，請檢查瀏覽器網站權限。':`語音收音未能啟動（${e?.name||'未知原因'}）。請使用手機鍵盤聽寫或直接輸入。`;$('summary').textContent=message;status('pending','待補充');finalizeVoice=false;finishVoice();}
  }
  voiceButton.addEventListener('click',()=>{if(listening)stop(true);else startVoice();});
  voiceButton.addEventListener('contextmenu',e=>e.preventDefault());
  const netStatus=(label,state)=>{$('offline').className=`net-status is-${state}`;$('offline-label').textContent=label;};
  fetch('data/parsed/search-index.json').then(r=>{if(!r.ok)throw Error('索引尚未建立');return r.json();}).then(d=>{db=d;netStatus('離線就緒','ready');$('data-updated').textContent=d.lastDataUpdate||'未提供';}).catch(()=>{netStatus('資料待建立','error');$('summary').textContent='尚未產生搜尋索引。請先依 README 執行資料更新腳本。';});
  window.addEventListener('online',()=>netStatus('已連線','ready'));window.addEventListener('offline',()=>netStatus('離線可用','offline'));
  if('serviceWorker'in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('./sw.js').catch(()=>{}));
})();
