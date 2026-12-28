// Säsongerna på detaljsidan: poster och backdrop för var och en. Här sparas valen direkt
const smallUrl = c => c.thumb || c.url.replace('/t/p/original/','/t/p/w300/').replace('/fanart/','/preview/');
const posterThumb=b=>/\/t\/p\/[^/]+\//.test(b.url)?b.url.replace(/\/t\/p\/[^/]+\//,'/t/p/w500/'):(b.url.includes('/fanart/')?b.url:smallUrl(b));
// Sök och byt säsongsaffisch – sorterat efter hur väl stilen går igen i övriga säsonger
async function togglePosters(row,se,btn,rerender,seriesId){
  if(row._popen){ row._popen.remove(); row._popen=null; btn.textContent='Byt poster'; row._changed(false); return; }
  const box=el('div','scands posters'); box.append(el('div','empty','Söker affischer och jämför stilen mellan säsongerna… (första gången per serie kan ta en stund)')); row.append(box); row._popen=box; btn.textContent='Stäng'; row._changed(true);
  let c; try{ c=await api('api/season/'+se.id+'/posters'); }catch(e){ box.innerHTML=''; box.append(el('div','empty','Fel: '+e.message)); return; }
  box.innerHTML='';
  if(!c.length){ box.append(el('div','empty','Inga affischer hittades för säsongen')); return; }
  const hasSet=c.some(x=>x.set!=null);
  const hd=el('div','shd'); hd.append(el('span',null,hasSet?'Sorterat efter hur väl stilen går igen i övriga säsonger':'Affischer'), el('span','tag',String(c.length))); box.append(hd);
  const mk=b=>{ const card=el('div','card'); const img=el('img'); img.loading='lazy'; img.src=posterThumb(b); img.alt='';
    const meta=el('div','meta'); meta.append(el('span','b',`${b.set!=null?'stil '+Math.round(b.set*100)+'% · ':''}${b.provider}${b.lang?' · '+b.lang:''}${b.votes&&b.provider==='Fanart'?' · ♥ '+b.votes:''}`));
    card.append(img,meta);
    card.onclick=async()=>{ box.style.opacity=.5;
      try{ await api('api/season/'+se.id+'/poster',{method:'POST',body:JSON.stringify({url:b.url})}); toast(se.name+': affisch sparad'); rerender(); }
      catch(e){ toast('Fel: '+e.message); box.style.opacity=1; } };
    if(hasSet&&seriesId&&b.seasons>1){
      const all=el('button','allbtn','Alla säsonger'); all.title='Använd den här affischen här och den mest lika affischen i varje annan säsong';
      all.onclick=async ev=>{ ev.stopPropagation(); box.style.opacity=.5;
        try{ const r=await api('api/item/'+seriesId+'/posterset/apply',{method:'POST',body:JSON.stringify({url:b.url})}); toast(`Bytte affisch på ${r.applied} säsonger`); rerender(); }
        catch(e){ toast('Fel: '+e.message); box.style.opacity=1; } };
      card.append(all);
    }
    return card; };
  const limit=18;
  c.slice(0,limit).forEach(b=>box.append(mk(b)));
  if(c.length>limit){ const more=el('button','more','Visa alla '+c.length);
    more.onclick=()=>{ c.slice(limit).forEach(b=>box.insertBefore(mk(b),more)); more.remove(); }; box.append(more); }
}
let pzoom=null;
function closeZoom(){ if(pzoom){ pzoom.el.remove(); pzoom.src.classList.remove('open'); pzoom=null; } }
/** En stor bild i en liten mörk panel bredvid raden. Ett klick till, Escape eller att rulla stänger den */
function zoom(src, se, wide) {
  const same = pzoom && pzoom.src === src; closeZoom(); if (same) return;
  const box = el('div', 'pzoom' + (wide ? ' wide' : '')), img = el('img'); img.alt = '';
  img.src = wide ? `img/${se.id}/0?w=1280&tag=${se.tag}` : `poster/${se.id}?h=1000&tag=${se.poster}`;
  box.append(img, el('div', 'pzcap', se.name + (wide ? ' · backdrop' : ''))); box.onclick = ev => { ev.stopPropagation(); closeZoom(); };
  document.body.append(box); src.classList.add('open'); pzoom = { el: box, src };
  const place = () => {
    const r = src.getBoundingClientRect(), bw = box.offsetWidth, bh = box.offsetHeight;
    let left = r.right + 14; if (left + bw > innerWidth - 10) left = Math.max(10, Math.min(r.left - bw - 14, innerWidth - bw - 10));
    box.style.left = Math.max(10, left) + 'px'; box.style.top = Math.max(10, Math.min(Math.max(10, r.top + r.height / 2 - bh / 2), innerHeight - bh - 10)) + 'px';
  };
  place(); img.onload = place;
}
document.addEventListener('click',()=>closeZoom());
document.addEventListener('keydown',e=>{ if(e.key==='Escape') closeZoom(); });
addEventListener('scroll',()=>closeZoom(),{passive:true,capture:true});
/** loaded får listan varje gång den hämtats. expand(true) ger listan hela bredden, där knapparna finns */
function seasonSection(it, loaded, expand){
  let last=null;      // säsongen man höll på med, den ligger kvar i fönstret när listan ritas om
  const sec=el('section','section');
  const head=el('div','row'); head.append(el('h2',null,'Säsonger'));
  const fill=el('button',null,'Fyll saknade'); fill.title='Ge varje säsong utan backdrop den bästa träffen (textlösa först)';
  const clr=el('button',null,'Rensa alla'); clr.title='Ta bort backdrops från alla säsonger i serien';
  fill.classList.add('push'); head.append(fill,clr,button('Minimera',()=>expand(false),{cls:'fewer back'})); sec.append(head);
  const body=el('div'); { const e0=el('div','empty'); e0.innerHTML='Hämtar säsonger'+DOTS; body.append(e0); } const holder=el('div','slist'); holder.append(body,button('Expandera',()=>expand(true),{cls:'showall',label:'Expandera säsongerna'})); sec.append(holder);
  const render=async()=>{
    let list; try{ list=await api('api/item/'+it.id+'/seasons'); }catch(e){ body.innerHTML=''; body.append(el('div','empty','Fel: '+e.message)); return; }
    if(!sec.isConnected) return;
    const y=last?.row.getBoundingClientRect().top; body.innerHTML=''; loaded(list);
    if(!list.length){ body.append(el('div','empty','Inga säsonger')); return; }
    const SPEC=x=>!/^(season|säsong|series|serie|staffel|saison|temporada|sæson|sesong)\s*\d+$/i.test(String(x.name||'').trim());
    list=[...list.filter(x=>!SPEC(x)),...list.filter(SPEC)]; let gapDone=false;
    for(const se of list){
      if(!gapDone&&SPEC(se)&&list.some(x=>!SPEC(x))){ gapDone=true; body.append(el('div','sgap')); }
      const row=el('div','srow'); if(last?.id===se.id) last.row=row;
      row._changed=on=>{ const y=row.getBoundingClientRect().top; last={id:se.id,row}; hold(row,y); if(on) toTop(row); };
      const fr=el('div','sframe');
      if(se.backdrops){ const img=el('img'); img.src=`img/${se.id}/0?w=200&tag=${se.tag}`; fr.append(img); fr.classList.add('zoomable'); fr.onclick=ev=>{ ev.stopPropagation(); zoom(fr,se,true); }; } else fr.textContent='Ingen backdrop';
      const name=el('div',null,se.name); name.append(el('div','info', se.backdrops?`${se.backdrops} backdrop${se.backdrops>1?'s':''}`:''));
      const pick=el('button',null,'Byt backdrop');
      const pv=el('div','sposter'); if(se.poster){ const pi=el('img'); pi.src=`poster/${se.id}?h=180&tag=${se.poster}`; pi.alt=''; pv.append(pi); } else pv.textContent='–';
      if(se.poster) { pv.classList.add('zoomable'); pv.onclick=ev=>{ ev.stopPropagation(); zoom(pv,se); }; }
      const pbtn=el('button',null,'Byt poster'); pbtn.title='Sök och byt säsongsaffisch';
      row.append(pv,fr,name,pbtn,pick); body.append(row);
      pbtn.onclick=()=>togglePosters(row,se,pbtn,render,it.id);
      pick.onclick=async()=>{
        if(row._open){ row._open.remove(); row._open=null; pick.textContent='Byt backdrop'; row._changed(false); return; }
        const box=el('div','scands'); box.append(el('div','empty','Söker och jämför med säsongsaffischen… (första gången per serie kan ta en halv minut)')); row.append(box); row._open=box; pick.textContent='Stäng'; row._changed(true);
        let c; try{ c=await api('api/season/'+se.id+'/candidates'); }catch(e){ box.innerHTML=''; box.append(el('div','empty','Fel: '+e.message)); return; }
        box.innerHTML='';
        if(!c.length){ box.append(el('div','empty','Inga backdrops hittades för säsongen')); return; }
        const mk=b=>{
          const card=el('div','card'); const img=el('img'); img.loading='lazy'; img.src=smallUrl(b); img.alt='';
          const badges=el('div','badges'); badges.append(el('span','b '+(b.lang?'lang':'tl'), b.lang?('text: '+b.lang):'textlös'));
          const meta=el('div','meta'); meta.append(el('span','b',`${b.match?'✓ '+b.match+' · ':''}${b.label&&b.group!=='fanart'?b.label+' · ':(b.group==='fanart'&&b.label!=='Alla säsonger'?b.label+' · ':'')}${b.provider}${b.votes&&b.provider==='Fanart'?' · ♥ '+b.votes:''}${b.dups?' · +'+b.dups+' lika':''}`));
          if(b.match) card.classList.add('preview'); else if(b.group==='season') card.classList.add('first');
          card.append(img,badges,meta);
          const pick=async move=>{ box.style.opacity=.5;
            try{ await api('api/season/'+se.id+'/backdrop',{method:'POST',body:JSON.stringify({url:b.url,move})}); toast(se.name+(move?': backdrop flyttad hit':': backdrop sparad')); render(); }
            catch(e){ toast('Fel: '+e.message); box.style.opacity=1; } };
          if(b.widest) badges.append(el('span','b wide','Mest av bilden'));
          if(b.usedBy){ card.classList.add('used'); badges.append(el('span','b used','Används: '+b.usedBy.map(x=>x.name).join(', '))); }
          card.onclick=()=>{
            if(!b.usedBy) return pick(false);
            if(card.querySelector('.ask')) return;
            const ask=el('div','ask'); ask.append(el('div',null,`Används redan för ${b.usedBy.map(x=>x.name).join(', ')}. Byta till ${se.name}?`));
            const mv=el('button','primary','Flytta hit'), both=el('button',null,'Använd på båda'), no=el('button',null,'Avbryt');
            mv.onclick=ev=>{ ev.stopPropagation(); pick(true); };
            both.onclick=ev=>{ ev.stopPropagation(); pick(false); };
            no.onclick=ev=>{ ev.stopPropagation(); ask.remove(); };
            ask.append(mv,both,no); card.append(ask);
          };
          return card;
        };
        const refCard=()=>{ const card=el('div','card ref'); const img=el('img'); img.src=`poster/${se.id}?h=400&tag=${se.poster}`; img.alt='';
          const meta=el('div','meta'); meta.append(el('span','b','Säsongsaffisch')); card.append(img,meta); return card; };
        if(se.poster&&!c.some(x=>x.match)){ const hd=el('div','shd'); hd.append(el('span',null,'Säsongsaffisch – inga backdrops matchade')); box.append(hd, refCard()); }
        const SECTIONS=[
          ['Samma bild som säsongsaffischen', x=>x.match, 999],
          ['Märkt för '+se.name, x=>!x.match&&x.group==='season', 999],
          ['Fanart · alla säsonger', x=>!x.match&&x.group==='fanart'&&x.label==='Alla säsonger', 8],
          ['Fanart · märkta för andra säsonger', x=>!x.match&&x.group==='fanart'&&x.label!=='Alla säsonger', 4],
          ['TMDB och övriga', x=>!x.match&&x.group==='series', 4],
          ['Avsnittsbilder', x=>x.group==='still', 4],
        ];
        for(const [title,test,limit] of SECTIONS){
          const list=c.filter(test); if(!list.length) continue;
          const hd=el('div','shd'); hd.append(el('span',null,title), el('span','tag',String(list.length))); box.append(hd);
          if(title==='Samma bild som säsongsaffischen'&&se.poster) box.append(refCard());
          list.slice(0,limit).forEach(b=>box.append(mk(b)));
          if(list.length>limit){
            const more=el('button','more','Visa alla '+list.length); const anchor=more;
            more.onclick=()=>{ list.slice(limit).forEach(b=>box.insertBefore(mk(b),anchor)); anchor.remove(); };
            box.append(more);
          }
        }
      };
    }
    if(last?.row.isConnected) hold(last.row,Math.max(74,Math.min(y,innerHeight/2)));
  };
  fill.onclick=async()=>{ fill.disabled=true; fill.textContent='Fyller…';
    try{ const r=await api('api/item/'+it.id+'/seasons/fill',{method:'POST'}); toast(`${r.filled} säsonger fick backdrop${r.none?`, ${r.none} utan träffar`:''}`); render(); }
    catch(e){ toast('Fel: '+e.message); }
    fill.disabled=false; fill.textContent='Fyll saknade'; };
  // Två klick: första klicket ber om bekräftelse i 4 sekunder
  clr.onclick=async()=>{
    if(!clr._armed){ clr._armed=true; clr.textContent='Säker? Klicka igen'; clr.classList.add('danger');
      clr._t=setTimeout(()=>{ clr._armed=false; clr.textContent='Rensa alla'; clr.classList.remove('danger'); },4000); return; }
    clearTimeout(clr._t); clr._armed=false; clr.disabled=true; clr.textContent='Rensar…';
    try{ const r=await api('api/item/'+it.id+'/seasons/clear',{method:'POST'}); toast(`Rensade ${r.cleared} säsong${r.cleared===1?'':'er'}`); render(); }
    catch(e){ toast('Fel: '+e.message); }
    clr.disabled=false; clr.textContent='Rensa alla'; clr.classList.remove('danger'); };
  render();
  return sec;
}

